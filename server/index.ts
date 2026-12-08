import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { AnalysisDatabase } from './database.js'
import { CodexAppServerCollector } from './codexAppServerCollector.js'
import { createCodexUsageReader, Phase2AutoRunner } from './phase2AutoRunner.js'
import { RealtimeHub } from './realtimeHub.js'
import { WebSplunkSession } from './webSplunkSession.js'

const API_HOST = '127.0.0.1'
const requestedPort = Number(process.env.API_PORT ?? 3001)
const API_PORT = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65_535 ? requestedPort : 3001
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const databasePath = path.resolve(process.env.DASHBOARD_DB_PATH ?? path.join(projectRoot, 'data', 'splunk-ai-dashboard.sqlite'))
const requestedMaxBytes = Number(process.env.DASHBOARD_DB_MAX_BYTES ?? 100 * 1024 * 1024)
const database = new AnalysisDatabase(databasePath, { maxBytes: Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0 ? requestedMaxBytes : undefined })
const liveEvents = new RealtimeHub()
const collectorEnabled = process.env.CODEX_COLLECTOR_ENABLED !== 'false'
const webSplunkSession = collectorEnabled ? new WebSplunkSession() : undefined
const appServerUrl = process.env.CODEX_APP_SERVER_URL ?? 'ws://127.0.0.1:4501'
const collector = collectorEnabled ? new CodexAppServerCollector({
  database,
  hub: liveEvents,
  targetUrl: appServerUrl,
  listenHost: '127.0.0.1',
  listenPort: Number(process.env.CODEX_COLLECTOR_PORT ?? 4500),
  webSplunkSession,
}) : undefined
const phase2AutoRunner = collector ? new Phase2AutoRunner({
  database,
  hub: liveEvents,
  collectorUrl: `ws://127.0.0.1:${Number(process.env.CODEX_COLLECTOR_PORT ?? 4500)}`,
  projectRoot,
  enabledByDefault: process.env.PHASE2_AUTO_RUN_ENABLED !== 'false',
  webSplunkSession,
}) : undefined
const app = createApp({
  database,
  writeToken: process.env.DASHBOARD_WRITE_TOKEN,
  liveEvents,
  collectorStatus: () => collector?.getStatus() ?? { enabled: false, state: 'disabled', clients: 0 },
  autoRunner: phase2AutoRunner,
  readCodexUsage: collector ? createCodexUsageReader(appServerUrl) : undefined,
  webSplunkSession,
})

const server = app.listen(API_PORT, API_HOST, () => {
  console.log(`Splunk AI Dashboard API: http://${API_HOST}:${API_PORT}`)
  console.log(`SQLite: ${databasePath}`)
  console.log(`Write API authentication: ${process.env.DASHBOARD_WRITE_TOKEN ? 'configured' : 'disabled (DASHBOARD_WRITE_TOKEN is missing)'}`)
  if (collector) console.log(`Codex event collector: ${collector.getStatus().listenUrl} -> ${collector.getStatus().targetUrl}`)
})

collector?.start()
phase2AutoRunner?.start()
const heartbeat = setInterval(() => liveEvents.heartbeat(), 15_000)

async function shutdown() {
  clearInterval(heartbeat)
  await phase2AutoRunner?.close()
  await collector?.close()
  webSplunkSession?.clear()
  server.close(() => { database.close(); process.exit(0) })
}
process.on('SIGINT', () => { void shutdown() })
process.on('SIGTERM', () => { void shutdown() })
