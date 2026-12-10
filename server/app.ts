import { randomUUID, timingSafeEqual } from 'node:crypto'
import cors from 'cors'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import type { CodexUsageWindow } from '../shared/codexUsage.js'
import { parseProjectDefinition, type ProjectDefinition } from '../shared/projects.js'
import { DEFAULT_WEB_ANALYSIS_PERIOD, parseSplunkIndexInput } from '../shared/taskOptions.js'
import { TASK_STATUSES } from './analysisTypes.js'
import type { AnalysisTaskRecord } from './analysisTypes.js'
import { parseCreateEvent, parseCreateResult, parseCreateTask, parsePhaseSelection, parseUpdateTask } from './analysisValidation.js'
import type { AnalysisDatabase } from './database.js'
import { ALLOWED_SPL_COMMANDS, ALLOWED_SPLUNK_MCP_TOOLS, validateReadOnlySpl } from './splunkReadOnlyPolicy.js'
import { sanitizeForStorage } from './sanitize.js'
import type { RealtimeHub } from './realtimeHub.js'
import type { CollectorStatus } from './codexAppServerCollector.js'
import type { Phase2AutoRunnerControl } from './phase2AutoRunner.js'
import { buildDetailRoundPrompt, buildInitialAnalysisPrompt, buildSummaryPrompt, PHASE3_RESULT_CONTRACT } from './phaseWorkflow.js'
import { buildMarkdownSummary, buildMarkdownTask } from './markdownReport.js'
import type { WebSplunkSession } from './webSplunkSession.js'

interface AppOptions { database: AnalysisDatabase; writeToken?: string; liveEvents?: RealtimeHub; collectorStatus?: () => CollectorStatus; autoRunner?: Phase2AutoRunnerControl; readCodexUsage?: () => Promise<CodexUsageWindow[]>; webSplunkSession?: Pick<WebSplunkSession, 'authorize' | 'token' | 'replace'>; projectApiUrl?: string }

export function isDashboardJson(request: Request) {
  return ['http://127.0.0.1:5173', 'http://localhost:5173'].includes(request.get('Origin') ?? '') && Boolean(request.is('application/json'))
}

function validMcpToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && /^[!-~]+$/.test(value)
}

export function parseInitialAnalysis(value: unknown) {
  const definition = parseProjectDefinition(value)
  if (!definition) return undefined
  const { index: rawIndex, token } = value as Record<string, unknown>
  const index = parseSplunkIndexInput(rawIndex)
  if (!index || (token !== undefined && !validMcpToken(token))) return undefined
  return { ...definition, index, token }
}

export async function registerInitialAnalysis(options: AppOptions, input: NonNullable<ReturnType<typeof parseInitialAnalysis>>) {
  const { database, projectApiUrl, webSplunkSession, autoRunner, liveEvents, writeToken } = options
  if (!webSplunkSession || !autoRunner?.enqueueWebInitial) throw new Error('Webからの初期分析が利用できません。')
  await webSplunkSession.authorize(input.token)
  const id = randomUUID()
  const definition = sanitizeForStorage({ prohibitedOperations: input.prohibitedOperations, objective: input.objective }, [writeToken ?? '', process.env.SPLUNK_MCP_TOKEN ?? '', webSplunkSession.token ?? ''].filter(Boolean))
  const period = DEFAULT_WEB_ANALYSIS_PERIOD
  const task = database.createTask({
    index: input.index, period, source: 'dashboard', title: (definition.objective.split(/\r?\n/, 1)[0] ?? '').slice(0, 200),
  }, {
    id, prohibitedOperations: definition.prohibitedOperations, projectDefinition: projectApiUrl ? definition : undefined,
    prompt: buildInitialAnalysisPrompt({ ...definition, taskId: id, index: input.index, period }),
  })
  liveEvents?.publish({ type: 'task_changed', taskId: task.id })
  autoRunner.enqueueWebInitial(task.id)
  return task.id
}

function tokenMatches(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual)
  const expectedBuffer = Buffer.from(expected)
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
}

export function createApp(options: AppOptions) {
  const { database, writeToken, liveEvents, collectorStatus, autoRunner, readCodexUsage, webSplunkSession, projectApiUrl } = options
  const app = express()
  const storageSecrets = () => [writeToken, process.env.SPLUNK_MCP_TOKEN, webSplunkSession?.token].filter((value): value is string => Boolean(value))
  app.disable('x-powered-by')
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origin === 'http://127.0.0.1:5173' || origin === 'http://localhost:5173') callback(null, true)
      else callback(new Error('このOriginからのアクセスは許可されていません。'))
    },
    methods: ['GET', 'POST', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }))
  const parseInitialJson = express.json({ limit: '24kb' })
  app.use('/api/initial-analysis', (request, response, next) => {
    parseInitialJson(request, response, (error) => {
      if (error) response.status(400).json({ error: '初期分析フォームの入力形式を確認してください。' })
      else next()
    })
  })
  app.use(express.json({ limit: '768kb' }))
  if (projectApiUrl) app.use((request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !isDashboardJson(request)) {
      response.status(403).json({ error: 'ダッシュボードから操作してください。' })
      return
    }
    next()
  })

  function requireWriteAuth(request: Request, response: Response, next: NextFunction) {
    if (!writeToken) { response.status(503).json({ error: 'DASHBOARD_WRITE_TOKENが未設定のため、書き込みAPIは無効です。' }); return }
    const authorization = request.header('authorization') ?? ''
    const actual = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (!actual || !tokenMatches(actual, writeToken)) { response.status(401).json({ error: '書き込みAPIの認証に失敗しました。' }); return }
    next()
  }

  function taskId(request: Request): string {
    return Array.isArray(request.params.id) ? request.params.id[0] ?? '' : request.params.id ?? ''
  }

  function projectDefinition(): ProjectDefinition | undefined {
    if (!projectApiUrl) return undefined
    const saved = database.getProjectDefinition()
    const root = database.getProjectInitialTask()
    const selection = root?.inheritedSelection as { prohibitedOperations?: string } | undefined
    return saved ?? { objective: root?.title ?? '', prohibitedOperations: selection?.prohibitedOperations ?? '' }
  }

  function requireProjectToken(response: Response) {
    if (!projectApiUrl || webSplunkSession?.token) return true
    response.status(409).json({ error: 'Task画面でSplunk MCPトークンを設定してください。' })
    return false
  }

  function getPreviousRounds(cycleId: string, throughRound = Infinity) {
    return database.listRoundHistory(cycleId).filter((round) => round.roundNumber <= throughRound)
      .map((round) => ({ round, task: database.getTask(round.taskId), results: database.listResults(round.taskId) }))
  }

  if (projectApiUrl) {
    app.get('/api/project-definition', (_request, response) => {
      response.set('Cache-Control', 'no-store').json({ definition: projectDefinition(), tokenReady: Boolean(webSplunkSession?.token) })
    })
    app.patch('/api/project-definition', (request, response) => {
      const definition = parseProjectDefinition(request.body)
      if (!definition) { response.status(400).json({ error: '禁則事項と分析目的を確認してください。' }); return }
      const saved = sanitizeForStorage(definition, storageSecrets())
      database.setProjectDefinition(saved)
      response.json({ definition: saved })
    })
    app.post('/api/project-token', async (request, response) => {
      response.set('Cache-Control', 'no-store')
      if (!webSplunkSession || !autoRunner) { response.status(503).json({ error: '分析ワーカーが無効です。' }); return }
      const token: unknown = request.body?.token
      if (!validMcpToken(token)) { response.status(400).json({ error: 'Splunk MCPトークンを確認してください。' }); return }
      try {
        await webSplunkSession.replace(token, (workerKey) => autoRunner.checkSplunkConnection(workerKey))
        autoRunner.wake()
        response.json({ tokenReady: true })
      } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : 'Splunk接続を準備できませんでした。' })
      }
    })
  }

  function createFinalSummary(root: AnalysisTaskRecord) {
    const rootCycles = database.listCycles(root.id)
    const existingId = rootCycles.every((cycle) => cycle.summaryTaskId)
      ? rootCycles.map((cycle) => database.getTask(cycle.summaryTaskId!)).filter((task) => task !== undefined)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]?.id
      : undefined
    const existingTask = existingId ? database.getTask(existingId) : undefined
    const existingSnapshot = existingTask?.snapshotId ? database.getSummarySnapshot(existingTask.snapshotId) : undefined
    if (existingTask && existingSnapshot) {
      autoRunner?.wake()
      return { task: existingTask, snapshot: existingSnapshot, duplicate: true }
    }

    const snapshot = database.createSummarySnapshot(root.id)
    const taskForSnapshot = database.getTaskBySnapshot(snapshot.id)
    if (taskForSnapshot) {
      autoRunner?.wake()
      return { task: taskForSnapshot, snapshot, duplicate: true }
    }
    const summaryTaskId = randomUUID()
    const prompt = buildSummaryPrompt(root, snapshot, summaryTaskId, projectApiUrl, projectDefinition())
    const task = database.createPhaseChild({ id: summaryTaskId, parentTaskId: root.id, rootTaskId: root.id, phase: 3, taskKind: 'final_summary', snapshotId: snapshot.id, title: `総評: ${root.title}`.slice(0, 200), description: 'ユーザーの明示判断により固定スナップショットから作成する総評です。', index: root.index, period: root.period, inheritedSelection: { snapshotId: snapshot.id, cycleIds: snapshot.cycleIds }, codexPrompt: prompt })
    database.linkSummaryTask(snapshot, task)
    liveEvents?.publish({ type: 'task_changed', taskId: task.id })
    autoRunner?.wake()
    return { task: database.getTask(task.id)!, snapshot, duplicate: false }
  }

  app.get('/api/health', (_request, response) => response.json({
    status: 'ok', timestamp: new Date().toISOString(),
    storage: { type: 'sqlite', persistence: 'persistent', bytes: database.storageBytes() },
    writeAuthConfigured: Boolean(writeToken),
    codexCollector: collectorStatus?.() ?? { enabled: false, state: 'disabled', clients: 0 },
    phase2AutoRunner: autoRunner?.getStatus() ?? { enabled: false, state: 'disabled' },
    message: 'Phase 2と明示開始済みPhase 3はバックエンドのCodex App Serverクライアントが自動実行します。Splunk検索はCodexと読み取り専用MCPポリシーを経由します。',
  }))

  app.get('/api/settings/phase2-auto-run', (_request, response) => response.json({ runner: autoRunner?.getStatus() ?? { enabled: false, state: 'disabled' } }))

  app.get('/api/codex-usage', async (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ windows: await readCodexUsage?.() ?? [] })
  })

  app.post('/api/initial-analysis', async (request, response) => {
    response.set('Cache-Control', 'no-store')
    if (!isDashboardJson(request)) {
      response.status(403).json({ error: 'ダッシュボードから操作してください。' }); return
    }
    if (!webSplunkSession || !autoRunner?.enqueueWebInitial) {
      response.status(503).json({ error: 'Webからの初期分析が利用できません。' }); return
    }
    const input = parseInitialAnalysis(request.body)
    if (!input) {
      response.status(400).json({ error: '入力したトークン、対象インデックス、禁止操作、分析目的を確認してください。' }); return
    }
    try { response.status(202).json({ id: await registerInitialAnalysis(options, input) }) }
    catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : 'Splunk接続を準備できませんでした。' }); return
    }
  })

  app.patch('/api/settings/phase2-auto-run', (request, response) => {
    if (!autoRunner) { response.status(503).json({ error: 'Phase 2自動実行ワーカーが無効です。' }); return }
    const body = request.body as { enabled?: unknown }
    if (!body || typeof body.enabled !== 'boolean' || Object.keys(body).some((key) => key !== 'enabled')) { response.status(400).json({ error: 'enabledにはbooleanだけを指定してください。' }); return }
    response.json({ runner: autoRunner.setEnabled(body.enabled) })
  })

  app.get('/api/analysis-tasks/stream', (request, response) => {
    if (!liveEvents) { response.status(503).json({ error: 'リアルタイムイベント配信は無効です。' }); return }
    response.status(200)
    response.setHeader('Content-Type', 'text/event-stream')
    response.setHeader('Cache-Control', 'no-cache, no-transform')
    response.setHeader('Connection', 'keep-alive')
    response.flushHeaders()
    liveEvents.add(response)
    request.on('close', () => liveEvents.remove(response))
  })

  app.get('/api/security-policy', (_request, response) => response.json({
    splunkMode: 'read-only',
    allowedMcpTools: ALLOWED_SPLUNK_MCP_TOOLS,
    allowedSplCommands: ALLOWED_SPL_COMMANDS,
    spl2Allowed: false,
    macrosAllowed: false,
  }))

  app.post('/api/analysis-tasks', requireWriteAuth, (request, response) => {
    if (projectApiUrl) { response.status(409).json({ error: 'プロジェクトの初期分析は作成時に登録されます。' }); return }
    const parsed = parseCreateTask(request.body)
    if (!parsed.value) { response.status(400).json({ error: parsed.error }); return }
    const task = database.createTask(sanitizeForStorage(parsed.value, storageSecrets()))
    liveEvents?.publish({ type: 'task_changed', taskId: task.id })
    response.status(201).json({ task })
  })

  app.get('/api/analysis-tasks', (request, response) => {
    const limit = Math.min(Math.max(Number(request.query.limit) || 100, 1), 200)
    const offset = Math.max(Number(request.query.offset) || 0, 0)
    const status = typeof request.query.status === 'string' && TASK_STATUSES.some((item) => item === request.query.status) ? request.query.status : undefined
    const q = typeof request.query.q === 'string' ? request.query.q.trim().slice(0, 200) : undefined
    response.json(database.listTasks({ limit, offset, status, query: q }))
  })

  app.get('/api/analysis-tasks/:id', (request, response) => {
    const task = database.getTask(taskId(request))
    if (!task) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    response.json({ task })
  })

  app.patch('/api/analysis-tasks/:id', requireWriteAuth, (request, response) => {
    const parsed = parseUpdateTask(request.body)
    if (!parsed.value) { response.status(400).json({ error: parsed.error }); return }
    const id = taskId(request)
    const current = database.getTask(id)
    if (!current) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    if (parsed.value.status === 'completed') {
      const completion = database.validateTaskCompletion(id)
      if (!completion.valid) { response.status(409).json({ error: completion.error ?? 'タスクの完了条件を検証できません。' }); return }
    }
    const task = database.updateTask(id, sanitizeForStorage(parsed.value, storageSecrets()))
    if (!task) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    liveEvents?.publish({ type: 'task_changed', taskId: task.id })
    response.json({ task })
  })

  app.post('/api/analysis-tasks/:id/events', requireWriteAuth, (request, response) => {
    const parsed = parseCreateEvent(request.body)
    if (!parsed.value) { response.status(400).json({ error: parsed.error }); return }
    const event = database.addEvent(taskId(request), sanitizeForStorage(parsed.value, storageSecrets()))
    if (!event) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    liveEvents?.publish({ type: 'task_changed', taskId: event.taskId })
    response.status(201).json({ event })
  })

  app.get('/api/analysis-tasks/:id/events', (request, response) => {
    const id = taskId(request)
    const task = database.getTask(id)
    if (!task) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    response.json({ events: database.listEvents(id) })
  })

  app.post('/api/analysis-tasks/:id/results', requireWriteAuth, (request, response) => {
    const parsed = parseCreateResult(request.body)
    if (!parsed.value) { response.status(400).json({ error: parsed.error }); return }
    const id = taskId(request)
    const task = database.getTask(id)
    if (!task) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    const splPolicy = validateReadOnlySpl(parsed.value.spl, [task.index])
    if (!splPolicy.valid) { response.status(400).json({ error: splPolicy.error, command: splPolicy.command }); return }
    if (!database.hasCompletedMcpEvent(id, parsed.value.mcpTool)) { response.status(409).json({ error: '同じMCPツールのcompletedイベントを先に登録してください。' }); return }
    const result = database.addResult(id, sanitizeForStorage(parsed.value, storageSecrets()))
    if (!result) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    liveEvents?.publish({ type: 'task_changed', taskId: id })
    response.status(201).json({ result })
  })

  app.get('/api/analysis-tasks/:id/results', (request, response) => {
    const id = taskId(request)
    if (!database.getTask(id)) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    response.json({ results: database.listResults(id) })
  })

  app.get('/api/analysis-tasks/:id/searches', (request, response) => {
    const id = taskId(request)
    if (!database.getTask(id)) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    const searches = database.listSplunkSearchExecutions(id).map((search) => {
      const safe = sanitizeForStorage(search, storageSecrets())
      return { ...safe, masked: search.masked || safe.spl !== search.spl }
    })
    response.json({ searches })
  })

  app.get('/api/analysis-tasks/:id/searches/:resultId', (request, response) => {
    const id = taskId(request)
    const resultId = Number(Array.isArray(request.params.resultId) ? request.params.resultId[0] : request.params.resultId)
    if (!database.getTask(id)) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    if (!Number.isSafeInteger(resultId) || resultId < 1) { response.status(400).json({ error: 'MCP検索結果IDが不正です。' }); return }
    const result = database.listResults(id).find((entry) => entry.id === resultId)
    const search = database.listSplunkSearchExecutions(id).find((entry) => entry.resultId === resultId)
    if (!result || !search || search.status !== 'completed') { response.status(404).json({ error: 'このタスクに属する完了済みMCP検索結果が見つかりません。' }); return }
    const relatedFindings = database.listPhaseItems(id, { limit: 100, offset: 0 }).items
      .filter((item) => item.evidenceRefs.some((reference) => reference.resultId === resultId))
      .map((item) => ({ id: item.id, title: item.title, references: item.evidenceRefs.filter((reference) => reference.resultId === resultId) }))
    response.json(sanitizeForStorage({ search, result, relatedFindings }, storageSecrets()))
  })

  app.get('/api/analysis-tasks/:id/phase-items', (request, response) => {
    const id = taskId(request)
    if (!database.getTask(id)) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    const limit = Math.min(Math.max(Number(request.query.limit) || 20, 1), 100)
    const offset = Math.max(Number(request.query.offset) || 0, 0)
    response.json(database.listPhaseItems(id, { limit, offset }))
  })

  app.post('/api/analysis-tasks/:id/advance', (request, response) => {
    if (!requireProjectToken(response)) return
    const parsed = parsePhaseSelection(request.body)
    if (!parsed.value) { response.status(400).json({ error: parsed.error }); return }
    const parent = database.getTask(taskId(request))
    if (!parent) { response.status(404).json({ error: '親タスクが見つかりません。' }); return }
    if (parent.phase !== 1) { response.status(409).json({ error: '候補選択による初回詳細分析はPhase 1からだけ開始できます。Phase 2は調査サイクルの追加ラウンドAPIを使用してください。' }); return }
    if (parent.status !== 'completed' || parent.resultCount === 0 || !database.hasCompletedMcpEvent(parent.id, 'splunk_run_query')) { response.status(409).json({ error: '完了済みSplunk MCP検索結果があるタスクだけを次フェーズへ進められます。' }); return }
    const items = database.getPhaseItemsByIds(parent.id, parsed.value.itemIds)
    if (items.length !== parsed.value.itemIds.length || items.some((item) => !item.selector)) { response.status(400).json({ error: '選択項目が親タスクに属していないか、検証済み抽出条件がありません。' }); return }
    const rootTaskId = parent.rootTaskId ?? parent.id
    const direction = parsed.value.direction ? sanitizeForStorage(parsed.value.direction, storageSecrets()) : undefined
    const created = items.map((item) => {
      const cycleId = randomUUID()
      const taskIdValue = randomUUID()
      const provisionalCycle = { id: cycleId, rootTaskId, candidateId: item.id, status: 'active' as const, currentRound: 1, selectedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      const prompt = buildDetailRoundPrompt({ root: parent, candidate: item, cycle: provisionalCycle, taskId: taskIdValue, roundNumber: 1, direction, previous: [], apiUrl: projectApiUrl, definition: projectDefinition() })
      const selection = { itemId: item.id, title: item.title, selector: item.selector }
      return database.createCycleWithRound({
        cycleId, candidateId: item.id, rootTaskId, purpose: '選択候補の初回詳細分析', direction,
        task: { id: taskIdValue, parentTaskId: parent.id, rootTaskId, phase: 2, title: `詳細分析 Round 1: ${item.title}`.slice(0, 200), description: direction ?? '選択候補に対する初回詳細分析です。', index: parent.index, period: parent.period, inheritedSelection: direction ? { candidate: selection, direction } : [selection], codexPrompt: prompt },
      })
    })
    for (const entry of created) liveEvents?.publish({ type: 'task_changed', taskId: entry.task.id })
    if (created.some((entry) => entry.created)) autoRunner?.wake()
    response.status(created.some((entry) => entry.created) ? 201 : 200).json({ cycles: created.map((entry) => entry.cycle), tasks: created.map((entry) => entry.task) })
  })

  app.get('/api/investigation-cycles', (request, response) => {
    const rootTaskId = typeof request.query.rootTaskId === 'string' ? request.query.rootTaskId : undefined
    response.json({ cycles: database.listCycles(rootTaskId) })
  })

  app.get('/api/investigation-cycles/:id', (request, response) => {
    const id = taskId(request)
    const cycle = database.getCycle(id)
    if (!cycle) { response.status(404).json({ error: '調査サイクルが見つかりません。' }); return }
    response.json({ cycle, rounds: database.listRoundHistory(id), decisions: database.listDecisions(id) })
  })

  app.get('/api/investigation-cycles/:id/context', (request, response) => {
    const id = taskId(request)
    const cycle = database.getCycle(id)
    if (!cycle) { response.status(404).json({ error: '調査サイクルが見つかりません。' }); return }
    const root = database.getTask(cycle.rootTaskId)
    const candidate = root ? database.getPhaseItemsByIds(root.id, [cycle.candidateId])[0] : undefined
    const rounds = getPreviousRounds(id).map((entry) => ({ ...entry, findings: database.listPhaseItems(entry.round.taskId, { limit: 100, offset: 0 }).items, searches: database.listSplunkSearchExecutions(entry.round.taskId) }))
    response.json({ cycle, root, candidate, rounds, decisions: database.listDecisions(id) })
  })

  app.get('/api/summary-snapshots/:id', (request, response) => {
    const snapshot = database.getSummarySnapshot(taskId(request))
    if (!snapshot) { response.status(404).json({ error: '総評スナップショットが見つかりません。' }); return }
    response.json({ snapshot })
  })

  app.post('/api/investigation-cycles/:id/rounds/:roundNumber/summary', (request, response) => {
    if (!requireProjectToken(response)) return
    if (!request.body || request.body.confirm !== true || Object.keys(request.body).some((key) => key !== 'confirm')) { response.status(400).json({ error: 'Round時点の総評作成にはconfirm=trueによる明示確認が必要です。' }); return }
    const cycle = database.getCycle(taskId(request))
    const roundNumber = Number(Array.isArray(request.params.roundNumber) ? request.params.roundNumber[0] : request.params.roundNumber)
    if (!cycle) { response.status(404).json({ error: '調査サイクルが見つかりません。' }); return }
    if (!Number.isSafeInteger(roundNumber) || roundNumber < 1) { response.status(400).json({ error: 'Round番号が不正です。' }); return }
    const root = database.getTask(cycle.rootTaskId)
    if (!root) { response.status(409).json({ error: 'Phase 1ルートタスクを参照できません。' }); return }
    try {
      const snapshot = database.createSummarySnapshot(root.id, { cycleId: cycle.id, throughRoundNumber: roundNumber })
      const existing = database.getTaskBySnapshot(snapshot.id)
      if (existing) { response.json({ task: existing, snapshot, duplicate: true }); return }
      const summaryTaskId = randomUUID()
      const prompt = buildSummaryPrompt(root, snapshot, summaryTaskId, projectApiUrl, projectDefinition())
      const task = database.createPhaseChild({ id: summaryTaskId, parentTaskId: root.id, rootTaskId: root.id, phase: 3, taskKind: 'final_summary', snapshotId: snapshot.id, title: `Round ${roundNumber}までの総評: ${root.title}`.slice(0, 200), description: `ユーザーの明示操作によりRound ${roundNumber}までの固定スナップショットから作成する中間総評です。`, index: root.index, period: root.period, inheritedSelection: { snapshotId: snapshot.id, scope: 'round_checkpoint', cycleId: cycle.id, throughRoundNumber: roundNumber }, codexPrompt: prompt })
      database.linkSummaryTask(snapshot, task)
      liveEvents?.publish({ type: 'task_changed', taskId: task.id })
      autoRunner?.wake()
      response.status(201).json({ task: database.getTask(task.id), snapshot, duplicate: false })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      response.status(code === 'ROUND_CHECKPOINT_NOT_READY' ? 409 : 400).json({ error: code === 'ROUND_CHECKPOINT_NOT_READY' ? '完了済みの対象Roundを参照できないため総評を作成できません。' : 'Round時点の総評タスクを作成できません。' })
    }
  })

  app.get('/api/analysis-tasks/:id/report.md', (request, response) => {
    const task = database.getTask(taskId(request))
    if (!task) { response.status(404).json({ error: 'タスクが見つかりません。' }); return }
    const snapshot = task.phase === 3 && task.snapshotId ? database.getSummarySnapshot(task.snapshotId) : undefined
    if (task.phase === 3 && (!snapshot || snapshot.rootTaskId !== task.rootTaskId)) { response.status(409).json({ error: '総評の固定スナップショットを検証できません。' }); return }
    const secrets = storageSecrets()
    const markdown = snapshot ? buildMarkdownSummary(task, snapshot) : buildMarkdownTask(sanitizeForStorage({
      task,
      findings: database.listPhaseItems(task.id, { limit: Math.max(1, task.phaseItemCount), offset: 0 }).items,
      searches: database.listSplunkSearchExecutions(task.id),
      results: database.listResults(task.id),
    }, secrets))
    const filename = `splunk-analysis-${snapshot ? 'summary' : 'task'}-${task.id.slice(0, 8)}.md`
    response.setHeader('Content-Type', 'text/markdown; charset=utf-8')
    response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    response.setHeader('Cache-Control', 'no-store')
    response.send(sanitizeForStorage(markdown, secrets))
  })

  app.post('/api/investigation-cycles/:id/rounds', (request, response) => {
    if (!requireProjectToken(response)) return
    const body = request.body as { suggestionIds?: unknown; direction?: unknown }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['suggestionIds', 'direction'].includes(key))) { response.status(400).json({ error: '追加ラウンドには調査候補IDと方向性だけを指定できます。' }); return }
    const suggestionIds = body.suggestionIds === undefined ? [] : Array.isArray(body.suggestionIds) && body.suggestionIds.length <= 5 && body.suggestionIds.every((value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)) ? body.suggestionIds as string[] : undefined
    const freeDirection = body.direction === undefined ? '' : typeof body.direction === 'string' ? body.direction.trim() : undefined
    if (!suggestionIds || freeDirection === undefined || freeDirection.length > 4_000 || /[\0]/.test(freeDirection)) { response.status(400).json({ error: '調査候補または方向性の形式が不正です。' }); return }
    if (suggestionIds.length === 0 && !freeDirection) { response.status(400).json({ error: '調査候補を選択するか、追加分析の方向性を入力してください。' }); return }
    const cycle = database.getCycle(taskId(request))
    if (!cycle) { response.status(404).json({ error: '調査サイクルが見つかりません。' }); return }
    const root = database.getTask(cycle.rootTaskId)
    const candidate = root ? database.getPhaseItemsByIds(root.id, [cycle.candidateId])[0] : undefined
    if (!root || !candidate) { response.status(409).json({ error: '調査対象候補または初期調査タスクを参照できません。' }); return }
    const previous = getPreviousRounds(cycle.id)
    const last = previous.at(-1)
    if (last?.task && !['completed', 'failed', 'cancelled'].includes(last.task.status)) { response.status(409).json({ error: '実行中またはqueuedのラウンドがあるため追加できません。' }); return }
    const roundNumber = cycle.currentRound + 1
    const taskIdValue = randomUUID()
    const availableSuggestions = new Map((last?.round.suggestions ?? []).map((suggestion) => [suggestion.id, suggestion]))
    if (suggestionIds.some((id) => !availableSuggestions.has(id))) { response.status(400).json({ error: '選択した調査候補は直前Roundの候補一覧にありません。' }); return }
    const selectedSuggestions = suggestionIds.map((id) => availableSuggestions.get(id)!)
    const directionParts = [...selectedSuggestions.map((suggestion) => `${suggestion.title}: ${suggestion.purpose}`), ...(freeDirection ? [freeDirection] : [])]
    const direction = sanitizeForStorage(directionParts.join('\n').slice(0, 4_000), storageSecrets())
    const purpose = direction.split('\n')[0]?.slice(0, 4_000) || 'ユーザー指定の追加調査'
    const prompt = buildDetailRoundPrompt({ root, candidate, cycle, taskId: taskIdValue, roundNumber, direction, selectedSuggestionIds: suggestionIds, previous, apiUrl: projectApiUrl, definition: projectDefinition() })
    try {
      const created = database.createNextRound(cycle.id, { id: taskIdValue, parentTaskId: last?.task?.id ?? root.id, rootTaskId: root.id, phase: 2, title: `詳細分析 Round ${roundNumber}: ${candidate.title}`.slice(0, 200), description: purpose, index: root.index, period: root.period, inheritedSelection: { candidate: { itemId: candidate.id, title: candidate.title, selector: candidate.selector }, direction, selectedSuggestionIds: suggestionIds }, codexPrompt: prompt }, purpose, direction, suggestionIds)
      liveEvents?.publish({ type: 'task_changed', taskId: created.task.id })
      autoRunner?.wake()
      response.status(201).json(created)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      response.status(code === 'ACTIVE_ROUND_EXISTS' ? 409 : 400).json({ error: code === 'ACTIVE_ROUND_EXISTS' ? '実行中のラウンドがあります。' : '追加ラウンドを作成できません。' })
    }
  })

  if (projectApiUrl) app.post('/api/analysis-tasks/:id/branch', (request, response) => {
    if (!requireProjectToken(response)) return
    const { action, direction: rawDirection } = request.body ?? {}
    if ((action !== 'replay' && action !== 'continue') ||
        (action === 'continue' && (typeof rawDirection !== 'string' || !rawDirection.trim() || rawDirection.length > 4000 || rawDirection.includes('\0')))) {
      response.status(400).json({ error: '履歴からの操作と、新しい調査の方向性を確認してください。' }); return
    }
    const source = database.getTask(taskId(request))
    const parentCycle = source?.cycleId ? database.getCycle(source.cycleId) : undefined
    const root = parentCycle ? database.getTask(parentCycle.rootTaskId) : undefined
    const candidate = root && parentCycle ? database.getPhaseItemsByIds(root.id, [parentCycle.candidateId])[0] : undefined
    if (!source || source.phase !== 2 || !source.roundNumber || !parentCycle || !root || !candidate?.selector ||
        !(action === 'continue' ? source.status === 'completed' : ['completed', 'failed', 'cancelled'].includes(source.status))) {
      response.status(409).json({ error: '分岐元の保存済みラウンドを確認できません。' }); return
    }
    const storedRound = database.listRounds(parentCycle.id).find((round) => round.taskId === source.id)
    const historicalSelection = source.inheritedSelection as { direction?: string; selectedSuggestionIds?: string[] } | undefined
    const suggestionIds = action === 'replay' ? storedRound?.selectedSuggestionIds ?? historicalSelection?.selectedSuggestionIds ?? [] : []
    const direction = sanitizeForStorage(
      action === 'replay' ? storedRound?.direction ?? historicalSelection?.direction ?? source.description ?? '選択候補の初回詳細分析' : rawDirection.trim(),
      storageSecrets(),
    )
    const throughRound = source.roundNumber - (action === 'replay' ? 1 : 0)
    const previous = getPreviousRounds(parentCycle.id, throughRound)
    const now = new Date().toISOString()
    const cycle = { id: randomUUID(), rootTaskId: root.id, candidateId: candidate.id, status: 'active' as const, currentRound: throughRound + 1, selectedAt: now, updatedAt: now }
    const id = randomUUID()
    const prompt = buildDetailRoundPrompt({ root, candidate, cycle, taskId: id, roundNumber: throughRound + 1, direction, selectedSuggestionIds: suggestionIds, previous, apiUrl: projectApiUrl, definition: projectDefinition(), replay: action === 'replay' })
    try {
      const created = database.createBranch(cycle, source, throughRound, {
        id, phase: 2, parentTaskId: source.id, rootTaskId: root.id, index: root.index, period: root.period,
        title: `${action === 'replay' ? '再実行' : '分岐'} Round ${throughRound + 1}: ${candidate.title}`.slice(0, 200),
        description: direction, inheritedSelection: { candidate: { itemId: candidate.id, title: candidate.title, selector: candidate.selector }, direction, selectedSuggestionIds: suggestionIds }, codexPrompt: prompt,
      }, direction, suggestionIds)
      liveEvents?.publish({ type: 'task_changed', taskId: created.task.id })
      autoRunner?.wake()
      response.status(201).json(created)
    } catch {
      response.status(409).json({ error: '履歴から新しい分析タスクを作成できません。' })
    }
  })

  app.post('/api/investigation-cycles/:id/decision', (request, response) => {
    const body = request.body as { action?: unknown; confirm?: unknown }
    if (!body || !['hold', 'finish'].includes(String(body.action)) || Object.keys(body).some((key) => !['action', 'confirm'].includes(key))) { response.status(400).json({ error: 'actionはholdまたはfinishだけを指定できます。' }); return }
    if (body.action === 'finish' && body.confirm !== true) { response.status(400).json({ error: '調査終了には明示的な確認が必要です。' }); return }
    try {
      const cycle = database.decideCycle(taskId(request), body.action as 'hold' | 'finish')
      liveEvents?.publish({ type: 'task_changed', taskId: cycle.rootTaskId })
      response.json({ cycle })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      response.status(code === 'CYCLE_NOT_FOUND' ? 404 : 409).json({ error: code === 'ACTIVE_ROUND_EXISTS' ? '実行中のラウンドがあるため判断を変更できません。' : '調査サイクルの状態を変更できません。' })
    }
  })

  app.post('/api/analysis-tasks/:id/summary', (request, response) => {
    if (!requireProjectToken(response)) return
    if (!request.body || request.body.confirm !== true || Object.keys(request.body).some((key) => key !== 'confirm')) { response.status(400).json({ error: '総評開始にはconfirm=trueによる明示確認が必要です。' }); return }
    const root = database.getTask(taskId(request))
    if (!root || root.phase !== 1) { response.status(404).json({ error: 'Phase 1のルートタスクが見つかりません。' }); return }
    try {
      const result = createFinalSummary(root)
      response.status(result.duplicate ? 200 : 201).json(result)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      response.status(code === 'ROOT_NOT_FOUND' ? 404 : 409).json({ error: code === 'NO_CLOSED_CYCLE' ? '終了済みの調査サイクルがないため総評を開始できません。' : code === 'SNAPSHOT_TOO_LARGE' ? '総評スナップショットが保存上限を超えました。' : '総評タスクを作成できません。' })
    }
  })

  app.post('/api/analysis-tasks/:id/complete-phase2', (request, response) => {
    if (!requireProjectToken(response)) return
    if (!request.body || request.body.confirm !== true || Object.keys(request.body).some((key) => key !== 'confirm')) { response.status(400).json({ error: 'Phase 2終了とPhase 3開始にはconfirm=trueによる明示確認が必要です。' }); return }
    const root = database.getTask(taskId(request))
    if (!root || root.phase !== 1) { response.status(404).json({ error: 'Phase 1のルートタスクが見つかりません。' }); return }
    const cycles = database.listCycles(root.id)
    if (cycles.length === 0) { response.status(409).json({ error: 'Phase 2の詳細分析サイクルがないためPhase 3へ進めません。' }); return }
    if (cycles.some((cycle) => ['active', 'held'].includes(cycle.status) && database.hasActiveRound(cycle.id))) { response.status(409).json({ error: '実行中のRoundがあるためPhase 2を終了できません。完了またはキャンセル後に再実行してください。' }); return }
    try {
      for (const cycle of cycles) {
        if (cycle.status === 'active' || cycle.status === 'held') database.decideCycle(cycle.id, 'finish')
      }
      const result = createFinalSummary(root)
      response.status(result.duplicate ? 200 : 201).json(result)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      response.status(code === 'ACTIVE_ROUND_EXISTS' ? 409 : code === 'SNAPSHOT_TOO_LARGE' ? 413 : 409).json({ error: code === 'ACTIVE_ROUND_EXISTS' ? '実行中のRoundがあるためPhase 2を終了できません。' : code === 'SNAPSHOT_TOO_LARGE' ? '総評スナップショットが保存上限を超えました。' : 'Phase 2の終了またはPhase 3総評タスクの作成に失敗しました。' })
    }
  })

  app.get('/api/phase-tasks/next', (_request, response) => {
    const task = database.claimNextQueuedPhaseTaskForManual(Boolean(autoRunner?.getStatus().enabled), Boolean(autoRunner))
    response.json({ task: task ? { id: task.id, phase: task.phase, title: task.title, prompt: task.codexPrompt } : null })
  })

  app.post('/api/analysis-tasks/:id/cancel', async (request, response) => {
    if (!autoRunner) { response.status(503).json({ error: 'Phase 2自動実行ワーカーが無効です。' }); return }
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length !== 0) { response.status(400).json({ error: 'キャンセル要求の本文は空JSONにしてください。' }); return }
    try {
      const task = await autoRunner.cancelTask(taskId(request))
      response.status(task.status === 'cancelling' ? 202 : 200).json({ task })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Phase 2タスクをキャンセルできません。'
      response.status(/見つかりません/.test(message) ? 404 : 409).json({ error: message })
    }
  })

  app.post('/api/analysis-tasks/:id/retry', (request, response) => {
    if (projectApiUrl) { response.status(409).json({ error: 'プロジェクトの再実行は保存済みラウンドから開始してください。' }); return }
    if (!autoRunner) { response.status(503).json({ error: 'Phase 2自動実行ワーカーが無効です。再実行タスクは作成していません。' }); return }
    const runner = autoRunner.getStatus()
    if (!runner.enabled) { response.status(409).json({ error: 'Phase 2自動実行がOFFです。ONにしてから再実行してください。', runner }); return }
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length !== 0) { response.status(400).json({ error: '再実行要求の本文は空JSONにしてください。' }); return }
    const sourceId = taskId(request)
    try {
      const retried = database.createPhase2Retry(sourceId)
      liveEvents?.publish({ type: 'task_changed', taskId: sourceId })
      liveEvents?.publish({ type: 'task_changed', taskId: retried.task.id })
      if (retried.created) autoRunner.wake()
      const currentRunner = autoRunner.getStatus()
      const currentCollector = collectorStatus?.()
      const connectionWarning = currentRunner.state === 'error'
        ? currentRunner.lastError ?? 'Phase 2自動実行ワーカーはエラー状態です。タスクはqueuedのまま接続を試みます。'
        : currentCollector?.state === 'error'
          ? currentCollector.lastError ?? 'Codex App Serverへ接続できません。タスクはqueuedのまま接続を試みます。'
          : undefined
      response.status(retried.created ? 201 : 200).json({ ...retried, source: database.getTask(sourceId), runner: currentRunner, collector: currentCollector, connectionWarning })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      const status = code === 'RETRY_SOURCE_NOT_FOUND' ? 404 : 409
      const messages: Record<string, string> = {
        RETRY_SOURCE_NOT_FOUND: '再実行元のPhase 2タスクが見つかりません。',
        RETRY_SOURCE_NOT_FAILED: 'failed状態のPhase 2タスクだけを再実行できます。',
        RETRY_SOURCE_INVALID: '再実行元の調査コンテキストが不足しています。',
        RETRY_ROUND_MISMATCH: '再実行元と調査サイクル・ラウンドの対応が一致しません。',
        RETRY_CYCLE_CLOSED: '終了済みの調査サイクルは再実行できません。',
        RETRY_PROMPT_INVALID: '再実行元の検証済みCodexプロンプトを引き継げません。',
        ACTIVE_ROUND_EXISTS: '同じ調査サイクルに実行中またはqueuedのタスクがあります。',
      }
      response.status(status).json({ error: messages[code] ?? 'Phase 2再実行タスクを作成できません。', runner: autoRunner.getStatus() })
    }
  })

  app.post('/api/analysis-tasks/:id/retry-summary', (request, response) => {
    if (!requireProjectToken(response)) return
    if (!autoRunner) { response.status(503).json({ error: 'Phase 3自動実行ワーカーが無効です。再実行タスクは作成していません。' }); return }
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length !== 0) { response.status(400).json({ error: '総評の再実行要求は空JSONにしてください。' }); return }
    const sourceId = taskId(request)
    try {
      const retried = database.createPhase3Retry(sourceId, PHASE3_RESULT_CONTRACT, projectApiUrl
        ? (root, snapshot, id) => buildSummaryPrompt(root, snapshot, id, projectApiUrl, projectDefinition())
        : undefined)
      liveEvents?.publish({ type: 'task_changed', taskId: retried.task.id })
      autoRunner.wake()
      const runner = autoRunner.getStatus()
      const collector = collectorStatus?.()
      const connectionWarning = runner.state === 'error'
        ? runner.lastError ?? 'Phase 3自動実行ワーカーはエラー状態です。タスクはqueuedのまま接続を試みます。'
        : collector?.state === 'error'
          ? collector.lastError ?? 'Codex App Serverへ接続できません。タスクはqueuedのまま接続を試みます。'
          : undefined
      response.status(retried.created ? 201 : 200).json({ ...retried, source: database.getTask(sourceId), runner, collector, connectionWarning })
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      const status = code === 'SUMMARY_RETRY_SOURCE_NOT_FOUND' ? 404 : 409
      const messages: Record<string, string> = {
        SUMMARY_RETRY_SOURCE_NOT_FOUND: '再実行元のPhase 3総評タスクが見つかりません。',
        SUMMARY_RETRY_SOURCE_NOT_FAILED: 'failed状態のPhase 3総評だけを再実行できます。',
        SUMMARY_RETRY_SUPERSEDED: 'この総評より新しい実行が存在するか、調査サイクルの状態が変更されています。',
        SUMMARY_RETRY_PROMPT_INVALID: '再実行元の検証済みPhase 3プロンプトを引き継げません。',
      }
      response.status(status).json({ error: messages[code] ?? 'Phase 3総評の再実行タスクを作成できません。', runner: autoRunner.getStatus() })
    }
  })

  app.use((_request, response) => response.status(404).json({ error: 'APIエンドポイントが見つかりません。' }))
  app.use((error: Error & { type?: string }, _request: Request, response: Response, _next: NextFunction) => {
    void _next
    if (error.message === 'DATABASE_CAPACITY_EXCEEDED') { response.status(507).json({ error: 'SQLiteの保存容量上限に達しました。' }); return }
    if (error.type === 'entity.too.large') { response.status(413).json({ error: 'リクエスト本文が大きすぎます。' }); return }
    console.error('[api]', error.message)
    response.status(500).json({ error: '管理APIでエラーが発生しました。' })
  })
  return app
}
