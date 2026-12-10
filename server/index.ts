import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import express from 'express'
import type { OpenProject } from '../shared/projects.js'
import { createApp, isDashboardJson, parseInitialAnalysis, registerInitialAnalysis } from './app.js'
import { AnalysisDatabase } from './database.js'
import { CodexAppServerCollector } from './codexAppServerCollector.js'
import { createCodexUsageReader, Phase2AutoRunner } from './phase2AutoRunner.js'
import { RealtimeHub } from './realtimeHub.js'
import { WebSplunkSession } from './webSplunkSession.js'
import { chooseProjectFolder, lockProjectDatabase, projectDatabaseName, validProjectName, validateProjectDatabase } from './projectFolders.js'

const API_HOST = '127.0.0.1'
const requestedPort = Number(process.env.API_PORT ?? 3001)
const API_PORT = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65_535 ? requestedPort : 3001
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const projectDataDirectory = path.join(projectRoot, 'data')
const defaultDatabasePath = path.join(projectDataDirectory, projectDatabaseName)
const databasePath = path.resolve(process.env.DASHBOARD_DB_PATH ?? defaultDatabasePath)
const requestedMaxBytes = Number(process.env.DASHBOARD_DB_MAX_BYTES ?? 100 * 1024 * 1024)
const databaseOptions = { maxBytes: Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0 ? requestedMaxBytes : undefined }
const database = new AnalysisDatabase(databasePath, databaseOptions)
const liveEvents = new RealtimeHub()
const collectorEnabled = process.env.CODEX_COLLECTOR_ENABLED !== 'false'
const webSplunkSession = collectorEnabled ? new WebSplunkSession() : undefined
const appServerUrl = process.env.CODEX_APP_SERVER_URL ?? 'ws://127.0.0.1:4501'
const collectorPort = Number(process.env.CODEX_COLLECTOR_PORT ?? 4500)
const collectorUrl = `ws://127.0.0.1:${collectorPort}`
const writeToken = process.env.DASHBOARD_WRITE_TOKEN
const readCodexUsage = collectorEnabled ? createCodexUsageReader(appServerUrl) : undefined
const projects = new Map<string, ReturnType<typeof projectRuntime>>()
const collector: CodexAppServerCollector | undefined = collectorEnabled ? new CodexAppServerCollector({
  database,
  hub: liveEvents,
  targetUrl: appServerUrl,
  listenHost: '127.0.0.1',
  listenPort: collectorPort,
  webSplunkSession,
  resolveProjectWorker: (key) => {
    for (const project of projects.values()) {
      if (project.session?.ownsWorker(key)) return { database: project.database, hub: project.hub, session: project.session }
    }
    return undefined
  },
}) : undefined
const phase2AutoRunner = collector ? new Phase2AutoRunner({
  database,
  hub: liveEvents,
  collectorUrl,
  projectRoot,
  enabledByDefault: process.env.PHASE2_AUTO_RUN_ENABLED !== 'false',
  webSplunkSession,
}) : undefined
const legacyApp = createApp({
  database,
  writeToken,
  liveEvents,
  collectorStatus: () => collector?.getStatus() ?? { enabled: false, state: 'disabled', clients: 0 },
  autoRunner: phase2AutoRunner,
  readCodexUsage,
  webSplunkSession,
})

function projectRuntime(file: string, session = collector ? new WebSplunkSession() : undefined) {
  const id = randomUUID()
  const lock = lockProjectDatabase(file)
  let projectDatabase: AnalysisDatabase
  try {
    projectDatabase = new AnalysisDatabase(file, { ...databaseOptions, project: true })
  } catch (error) {
    lock.close()
    throw error
  }
  const hub = new RealtimeHub()
  const runner = collector ? new Phase2AutoRunner({
    database: projectDatabase, hub, collectorUrl, projectRoot, webSplunkSession: session, requireWebCredentials: true, failExhaustedPhase2: true, enabledByDefault: true,
  }) : undefined
  const options = {
    database: projectDatabase, liveEvents: hub, webSplunkSession: session, autoRunner: runner, writeToken, readCodexUsage,
    collectorStatus: () => collector?.getStatus() ?? { enabled: false, state: 'disabled' as const, clients: 0 },
    projectApiUrl: `http://${API_HOST}:${API_PORT}/api/projects/${id}/data`,
  }
  const info = (): OpenProject => ({ id, name: path.basename(path.dirname(file)), initialTaskId: projectDatabase.getProjectInitialTask()?.id })
  return { database: projectDatabase, file, hub, info, lock, runner, session, options, app: createApp(options) }
}

const app = express()
app.disable('x-powered-by')
const parseProjectJson = express.json({ limit: '24kb' })
let choosingFolder = false
app.post('/api/projects/:action', parseProjectJson, async (request, response) => {
  response.set('Cache-Control', 'no-store')
  if (!isDashboardJson(request)) { response.status(403).json({ error: 'ダッシュボードから操作してください。' }); return }
  const action = request.params.action
  if (action !== 'create' && action !== 'open') { response.sendStatus(404); return }
  if (request.body && Object.hasOwn(request.body, 'folder')) {
    response.status(400).json({ error: 'フォルダーのパスは直接指定できません。' }); return
  }
  if (action === 'open') {
    if (choosingFolder) { response.status(409).json({ error: '開いているフォルダー選択を先に完了してください。' }); return }
    choosingFolder = true
    try {
      mkdirSync(projectDataDirectory, { recursive: true })
      const folder = await chooseProjectFolder(projectDataDirectory)
      if (!folder) { response.json({ project: null }); return }
      const file = validateProjectDatabase(realpathSync(folder), [databasePath, defaultDatabasePath])
      const existing = [...projects.values()].find((entry) => entry.file === file)
      const project = existing ?? projectRuntime(file)
      if (!existing) {
        try { project.database.recordInterruptedProjectTasks() }
        catch (error) { project.database.close(); project.lock.close(); throw error }
      }
      const info = project.info()
      projects.set(info.id, project)
      project.runner?.start()
      response.json({ project: info })
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'プロジェクトを開けませんでした。' })
    } finally { choosingFolder = false }
    return
  }

  const input = parseInitialAnalysis(request.body)
  const name: unknown = request.body?.name
  if (!input?.token || !validProjectName(name)) {
    response.status(400).json({ error: 'プロジェクト名、トークン、対象インデックス、分析目的を確認してください。' }); return
  }
  if (!collector) { response.status(503).json({ error: 'Webからの初期分析が利用できません。' }); return }
  try {
    const session = new WebSplunkSession()
    await session.authorize(input.token)
    mkdirSync(projectDataDirectory, { recursive: true })
    const directory = path.join(realpathSync(projectDataDirectory), name)
    mkdirSync(directory)
    const project = projectRuntime(path.join(directory, projectDatabaseName), session)
    try {
      await registerInitialAnalysis(project.options, input)
      const info = project.info()
      projects.set(info.id, project)
      project.runner?.start()
      response.status(201).json({ project: info })
    } catch (error) {
      project.session?.clear()
      project.database.close()
      project.lock.close()
      throw error
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      response.status(409).json({ error: '同じ名前のフォルダーが data 配下にあります。別の名前を指定してください。' }); return
    }
    const message = error instanceof Error ? error.message : 'プロジェクトを作成できませんでした。'
    response.status(400).json({ error: message })
  }
})
app.get('/api/projects/:id', (request, response) => {
  const project = projects.get(request.params.id)
  if (!project) { response.status(404).json({ error: 'OpenProject からフォルダーを開いてください。' }); return }
  response.json({ project: project.info() })
})
app.use('/api/projects/:id/data', (request, response, next) => {
  const id = request.params.id
  const project = typeof id === 'string' ? projects.get(id) : undefined
  if (!project) { response.status(404).json({ error: 'プロジェクトが開かれていません。' }); return }
  request.url = `/api${request.url}`
  project.app(request, response, next)
})
app.use(legacyApp)

const server = app.listen(API_PORT, API_HOST, () => {
  console.log(`Splunk AI Dashboard API: http://${API_HOST}:${API_PORT}`)
  console.log(`SQLite: ${databasePath}`)
  console.log(`Write API authentication: ${process.env.DASHBOARD_WRITE_TOKEN ? 'configured' : 'disabled (DASHBOARD_WRITE_TOKEN is missing)'}`)
  if (collector) console.log(`Codex event collector: ${collector.getStatus().listenUrl} -> ${collector.getStatus().targetUrl}`)
})

collector?.start()
phase2AutoRunner?.start()
const heartbeat = setInterval(() => {
  liveEvents.heartbeat()
  for (const project of projects.values()) project.hub.heartbeat()
}, 15_000)

async function shutdown() {
  clearInterval(heartbeat)
  await Promise.all([phase2AutoRunner?.close(), ...[...projects.values()].map((project) => project.runner?.close())])
  await collector?.close()
  webSplunkSession?.clear()
  for (const project of projects.values()) {
    project.session?.clear()
    project.hub.close()
    project.database.close()
    project.lock.close()
  }
  liveEvents.close()
  server.close(() => { database.close(); process.exit(0) })
}
process.on('SIGINT', () => { void shutdown() })
process.on('SIGTERM', () => { void shutdown() })
