import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { PhaseOutput } from './analysisTypes.js'
import { createApp } from './app.js'
import { CodexAppServerCollector } from './codexAppServerCollector.js'
import { AnalysisDatabase } from './database.js'
import { Phase2AutoRunner } from './phase2AutoRunner.js'
import { RealtimeHub } from './realtimeHub.js'

type JsonObject = Record<string, unknown>

function phase1Output(): PhaseOutput {
  return {
    phase: 1,
    summary: 'Phase 1総評',
    facts: ['保存済み検索結果を確認'],
    inferences: ['追加調査が必要'],
    unverified: ['端末ログ'],
    items: [{
      title: '候補A', overview: '不審候補', eventCount: 3, evidence: ['検索結果3件'], recommendation: 'high', recommendationReason: '相関確認が必要',
      selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['3件確認'], inferences: ['自動化の可能性'], unverified: ['端末ログ'], details: { anomaly: '短時間に集中' },
      candidate: { sourceIps: ['192.0.2.10'], destinationIps: ['192.0.2.20'], uris: ['/admin'], httpMethods: ['POST'], ports: [80], sourcetypes: ['example'], detectionReason: '連続アクセス', confidence: 'high', confidenceReason: '保存済み検索結果', additionalInformation: ['IDS照合'] },
    }],
  }
}

function phase2Output(): PhaseOutput {
  return {
    phase: 2,
    summary: 'Phase 2総評',
    facts: ['関連通信3件を確認'],
    inferences: ['自動化の可能性'],
    unverified: ['端末ログ'],
    round: { purpose: '候補の詳細確認', findings: ['関連通信3件'], hypotheses: ['自動化'], contradictions: ['正常応答も存在'], unresolved: ['端末ログ'], recommendedNext: ['IDS照合'] },
    items: [{ title: '詳細発見', overview: '関連通信', eventCount: 3, evidence: ['保存済みMCP結果'], recommendation: 'high', recommendationReason: '相関確認が必要', selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['3件'], inferences: ['自動化'], unverified: ['端末ログ'], details: { communicationTrend: '短時間に集中' } }],
  }
}

function phase3Output(database: AnalysisDatabase, taskId: string): PhaseOutput {
  const task = database.getTask(taskId)
  const snapshot = task?.snapshotId ? database.getSummarySnapshot(task.snapshotId) : undefined
  const payload = snapshot?.payload as { cycles?: Array<{ candidate?: { id?: string; resultIds?: number[] }; rounds?: Array<{ task?: { id?: string; results?: Array<{ id?: number }> } }> }> } | undefined
  const cycles = payload?.cycles ?? []
  if (!task?.snapshotId || !snapshot) throw new Error('Phase 3 test task does not have a snapshot.')
  return {
    phase: 3,
    summary: 'Phase 3最終総評',
    facts: ['固定スナップショットを確認'],
    inferences: ['保存済み証拠を統合'],
    unverified: ['追加調査なし'],
    summaryReferences: {
      snapshotId: task.snapshotId,
      candidateIds: cycles.flatMap((cycle) => cycle.candidate?.id ? [cycle.candidate.id] : []),
      roundTaskIds: cycles.flatMap((cycle) => (cycle.rounds ?? []).flatMap((round) => round.task?.id ? [round.task.id] : [])),
      resultIds: cycles.flatMap((cycle) => [...(cycle.candidate?.resultIds ?? []), ...(cycle.rounds ?? []).flatMap((round) => (round.task?.results ?? []).flatMap((result) => typeof result.id === 'number' ? [result.id] : []))]),
    },
    items: [],
  }
}

function dashboardTaskId(params: JsonObject): string | undefined {
  const input = Array.isArray(params.input) ? params.input : []
  const text = input.map((item) => objectText(item)).join('\n')
  return /\[dashboard-phase-task:([0-9a-f-]{36})\]/i.exec(text)?.[1]
}

function objectText(value: unknown): string {
  return value && typeof value === 'object' && !Array.isArray(value) && typeof (value as JsonObject).text === 'string' ? String((value as JsonObject).text) : ''
}

function addVerifiedSearch(database: AnalysisDatabase, taskId: string) {
  database.addEvent(taskId, { type: 'mcp_tool', title: 'query', detail: 'completed', mcpServer: 'splunk', mcpTool: 'splunk_run_query', status: 'completed' })
  database.addResult(taskId, { mcpTool: 'splunk_run_query', spl: 'index=example | stats count by src_ip', result: [{ src_ip: '192.0.2.10', count: 3 }], evidence: 'completed MCP result' })
}

function createQueuedPhase2(database: AnalysisDatabase) {
  const root = database.createTask({ title: 'Phase 1', index: 'example', period: '過去24時間', source: 'codex_cli' })
  addVerifiedSearch(database, root.id)
  const initial = phase1Output()
  database.savePhaseOutput(root.id, initial)
  database.setFinalAnswer(root.id, JSON.stringify({ dashboardPhaseResult: initial }))
  database.updateTask(root.id, { status: 'completed' })
  const candidate = database.listPhaseItems(root.id, { limit: 1, offset: 0 }).items[0]!
  const taskId = randomUUID()
  const cycleId = randomUUID()
  return database.createCycleWithRound({
    cycleId,
    candidateId: candidate.id,
    rootTaskId: root.id,
    purpose: '候補の詳細確認',
    task: { id: taskId, parentTaskId: root.id, rootTaskId: root.id, phase: 2, title: 'Phase 2 Round 1', description: '自動実行テスト', index: 'example', period: '過去24時間', inheritedSelection: [{ itemId: candidate.id, selector: candidate.selector }], codexPrompt: `[dashboard-phase-task:${taskId}]\nテスト用の詳細分析` },
  }).task
}

async function waitFor<T>(read: () => T, predicate: (value: T) => boolean, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (predicate(value)) return value
    if (Date.now() >= deadline) throw new Error('condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

class FakeAppServer {
  readonly server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  readonly turnStarts: JsonObject[] = []
  readonly interrupts: JsonObject[] = []
  private sequence = 0

  constructor(private readonly autoComplete: boolean, private readonly outputForTurn: (params: JsonObject) => PhaseOutput = () => phase2Output()) {
    this.server.on('connection', (socket) => socket.on('message', (data) => this.handle(socket, data)))
  }

  async url(): Promise<string> {
    if (!this.server.address()) await new Promise<void>((resolve) => this.server.once('listening', resolve))
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async close() {
    for (const client of this.server.clients) client.terminate()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  disconnectClients() {
    for (const client of this.server.clients) client.terminate()
  }

  private handle(socket: WebSocket, data: RawData) {
    const message = JSON.parse(data.toString()) as JsonObject
    const id = message.id
    const method = message.method
    const params = message.params as JsonObject | undefined
    if ((typeof id !== 'number' && typeof id !== 'string') || typeof method !== 'string') return
    if (method === 'initialize') { socket.send(JSON.stringify({ id, result: { userAgent: 'fake-app-server' } })); return }
    if (method === 'thread/start') {
      const threadId = `thread-${++this.sequence}`
      socket.send(JSON.stringify({ id, result: { thread: { id: threadId, sessionId: `session-${this.sequence}`, createdAt: Date.now() / 1_000 } } }))
      return
    }
    if (method === 'turn/start') {
      this.turnStarts.push(params ?? {})
      const threadId = String(params?.threadId)
      const turnId = `turn-${this.sequence}`
      socket.send(JSON.stringify({ id, result: { turn: { id: turnId, status: 'inProgress', startedAt: Date.now() / 1_000 } } }))
      setImmediate(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        socket.send(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } }))
        if (this.autoComplete) this.complete(socket, threadId, turnId, this.outputForTurn(params ?? {}))
      })
      return
    }
    if (method === 'turn/interrupt') {
      this.interrupts.push(params ?? {})
      socket.send(JSON.stringify({ id, result: {} }))
      const threadId = String(params?.threadId)
      const turnId = String(params?.turnId)
      setImmediate(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted', completedAt: Date.now() / 1_000 } } }))
      })
      return
    }
    if (method === 'thread/resume') {
      socket.send(JSON.stringify({ id, result: { thread: { id: String(params?.threadId), sessionId: 'resumed-session', createdAt: Date.now() / 1_000 } } }))
    }
  }

  private complete(socket: WebSocket, threadId: string, turnId: string, output: PhaseOutput) {
    if (output.phase !== 3) socket.send(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { id: `mcp-${this.sequence}`, type: 'mcpToolCall', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | stats count by src_ip', row_limit: 10 }, result: { structuredContent: [{ src_ip: '192.0.2.10', count: 3 }] } } } }))
    socket.send(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { id: `answer-${this.sequence}`, type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ dashboardPhaseResult: output }) } } }))
    socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', completedAt: Date.now() / 1_000 } } }))
  }
}

async function startCollector(database: AnalysisDatabase, hub: RealtimeHub, targetUrl: string) {
  const collector = new CodexAppServerCollector({ database, hub, targetUrl, listenHost: '127.0.0.1', listenPort: 0 })
  collector.start()
  const status = await waitFor(() => collector.getStatus(), (value) => value.state === 'listening')
  return { collector, url: status.listenUrl! }
}

test('queued Phase 2 is picked up after startup and completes through the collector', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-complete-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const fake = new FakeAppServer(true)
  const task = createQueuedPhase2(database)
  const { collector, url } = await startCollector(database, hub, await fake.url())
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: url, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 })
  try {
    runner.start()
    const completed = await waitFor(() => database.getTask(task.id), (value) => Boolean(value && ['completed', 'failed', 'cancelled'].includes(value.status)))
    assert.equal(completed?.status, 'completed', JSON.stringify({ task: completed, events: database.listEvents(task.id) }, null, 2))
    assert.equal(completed?.dispatchMode, 'auto')
    assert.equal(completed?.dispatchAttempts, 1)
    assert.equal(completed?.resultCount, 1)
    assert.equal(completed?.phaseSummary, 'Phase 2総評')
    assert.equal(database.validateTaskCompletion(task.id).valid, true)
    assert.equal(fake.turnStarts.length, 1)
  } finally {
    await runner.close(); await collector.close(); await fake.close(); database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})

test('explicit Phase 3 transition auto-runs even when Phase 2 auto-run is disabled', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3-auto-complete-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const phase2Task = createQueuedPhase2(database)
  const attached = database.attachCodexTurn(phase2Task.id, 'manual-session', 'manual-thread', 'manual-turn')!
  addVerifiedSearch(database, attached.id)
  const detail = phase2Output()
  database.savePhaseOutput(attached.id, detail)
  database.setFinalAnswer(attached.id, JSON.stringify({ dashboardPhaseResult: detail }))
  database.updateTask(attached.id, { status: 'completed' })
  database.setAutoPhase2Enabled(false)
  const fake = new FakeAppServer(true, (params) => {
    const taskId = dashboardTaskId(params)
    if (!taskId) throw new Error('Phase task marker was not included in turn/start.')
    return phase3Output(database, taskId)
  })
  const { collector, url } = await startCollector(database, hub, await fake.url())
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: url, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 })
  const server = createApp({ database, liveEvents: hub, autoRunner: runner }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    runner.start()
    const response = await fetch(`${base}/api/analysis-tasks/${phase2Task.rootTaskId}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    assert.equal(response.status, 201)
    const body = await response.json() as { task: { id: string } }
    const completed = await waitFor(() => database.getTask(body.task.id), (value) => Boolean(value && ['completed', 'failed'].includes(value.status)))
    assert.equal(completed?.status, 'completed', JSON.stringify({ task: completed, events: database.listEvents(body.task.id) }, null, 2))
    assert.equal(completed?.phase, 3)
    assert.equal(completed?.dispatchMode, 'auto')
    assert.equal(completed?.resultCount, 0)
    assert.equal(completed?.phaseSummary, 'Phase 3最終総評')
    assert.equal(database.getCycle(phase2Task.cycleId!)?.status, 'summarized')
    assert.equal(database.validateTaskCompletion(body.task.id).valid, true)
    assert.equal(fake.turnStarts.length, 1)
    assert.equal(fake.turnStarts[0]?.turnTrigger, 'splunk_ai_dashboard_auto_phase3')
    assert.equal(runner.getStatus().enabled, false)
  } finally {
    await runner.close(); await collector.close(); await fake.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('a failed Phase 3 summary can be explicitly retried with the same snapshot', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3-explicit-retry-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const phase2Task = createQueuedPhase2(database)
  const attached = database.attachCodexTurn(phase2Task.id, 'manual-session', 'manual-thread', 'manual-turn')!
  addVerifiedSearch(database, attached.id)
  const detail = phase2Output()
  database.savePhaseOutput(attached.id, detail)
  database.setFinalAnswer(attached.id, JSON.stringify({ dashboardPhaseResult: detail }))
  database.updateTask(attached.id, { status: 'completed' })
  database.setAutoPhase2Enabled(false)
  let summaryRuns = 0
  const fake = new FakeAppServer(true, (params) => {
    const taskId = dashboardTaskId(params)
    if (!taskId) throw new Error('Phase task marker was not included in turn/start.')
    const output = phase3Output(database, taskId)
    summaryRuns += 1
    return summaryRuns === 1 ? { ...output, summaryReferences: { ...output.summaryReferences!, snapshotId: randomUUID() } } : output
  })
  const { collector, url } = await startCollector(database, hub, await fake.url())
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: url, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 })
  const server = createApp({ database, liveEvents: hub, autoRunner: runner }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    runner.start()
    const transition = await fetch(`${base}/api/analysis-tasks/${phase2Task.rootTaskId}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    assert.equal(transition.status, 201)
    const first = await transition.json() as { task: { id: string; snapshotId: string } }
    const failed = await waitFor(() => database.getTask(first.task.id), (value) => value?.status === 'failed')
    assert.equal(failed?.snapshotId, first.task.snapshotId)
    assert.equal(database.getCycle(phase2Task.cycleId!)?.status, 'closed')

    const retryResponse = await fetch(`${base}/api/analysis-tasks/${first.task.id}/retry-summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(retryResponse.status, 201)
    const retried = await retryResponse.json() as { task: { id: string; snapshotId: string; retryOfTaskId: string; retryAttempt: number }; created: boolean }
    assert.equal(retried.created, true)
    assert.notEqual(retried.task.id, first.task.id)
    assert.equal(retried.task.snapshotId, first.task.snapshotId)
    assert.equal(retried.task.retryOfTaskId, first.task.id)
    assert.equal(retried.task.retryAttempt, 1)
    const completed = await waitFor(() => database.getTask(retried.task.id), (value) => Boolean(value && ['completed', 'failed'].includes(value.status)))
    assert.equal(completed?.status, 'completed', JSON.stringify({ task: completed, events: database.listEvents(retried.task.id) }, null, 2))
    assert.equal(database.getTask(first.task.id)?.status, 'failed', JSON.stringify({ source: database.getTask(first.task.id), sourceEvents: database.listEvents(first.task.id), retry: database.getTask(retried.task.id), retryEvents: database.listEvents(retried.task.id) }, null, 2))
    assert.equal(database.getCycle(phase2Task.cycleId!)?.status, 'summarized')
    assert.equal(database.validateTaskCompletion(retried.task.id).valid, true)
    assert.equal(fake.turnStarts.length, 2)

    const duplicateResponse = await fetch(`${base}/api/analysis-tasks/${first.task.id}/retry-summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(duplicateResponse.status, 200)
    const duplicate = await duplicateResponse.json() as { task: { id: string }; created: boolean }
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.task.id, retried.task.id)
  } finally {
    await runner.close(); await collector.close(); await fake.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('two workers do not start the same Phase 2 and a running turn remains cancellable', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-exclusive-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const fake = new FakeAppServer(false)
  const task = createQueuedPhase2(database)
  const { collector, url } = await startCollector(database, hub, await fake.url())
  const options = { database, hub, collectorUrl: url, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 }
  const first = new Phase2AutoRunner(options)
  const second = new Phase2AutoRunner(options)
  try {
    first.start(); second.start()
    await waitFor(() => database.getTask(task.id), (value) => value?.status === 'running')
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(fake.turnStarts.length, 1)
    await first.cancelTask(task.id)
    await waitFor(() => database.getTask(task.id), (value) => value?.status === 'cancelled')
    assert.equal(fake.interrupts.length, 1)
  } finally {
    await first.close(); await second.close(); await collector.close(); await fake.close(); database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})

test('connection failures are recorded and retries stop at the configured limit', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-retry-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const fake = new FakeAppServer(false)
  const unavailableUrl = await fake.url()
  await fake.close()
  const task = createQueuedPhase2(database)
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: unavailableUrl, projectRoot: process.cwd(), pollMs: 5, retryDelaysMs: [10, 15], requestTimeoutMs: 100, turnTimeoutMs: 500 })
  try {
    runner.start()
    const exhausted = await waitFor(() => database.getTask(task.id), (value) => value?.dispatchAttempts === 3 && Boolean(value.dispatchError), 3_000)
    assert.equal(exhausted?.status, 'queued')
    assert.equal(exhausted?.dispatchNextAttemptAt, undefined)
    assert.equal(runner.getStatus().state, 'error')
    assert.equal(database.listEvents(task.id).filter((event) => event.method === 'auto-runner/dispatch').length, 3)
  } finally {
    await runner.close(); database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})

test('a disconnect after turn start fails the task without automatically running it again', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-disconnect-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const fake = new FakeAppServer(false)
  const task = createQueuedPhase2(database)
  const { collector, url } = await startCollector(database, hub, await fake.url())
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: url, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 })
  try {
    runner.start()
    await waitFor(() => database.getTask(task.id), (value) => value?.status === 'running')
    fake.disconnectClients()
    const failed = await waitFor(() => database.getTask(task.id), (value) => value?.status === 'failed')
    assert.match(failed?.error ?? '', /closed/i)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(fake.turnStarts.length, 1)
    assert.equal(database.listEvents(task.id).filter((event) => event.method === 'auto-runner/turn').length, 1)
  } finally {
    await runner.close(); await collector.close(); await fake.close(); database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})

test('manual troubleshooting cannot race an enabled automatic dispatch', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-manual-'))
  const filename = path.join(directory, 'test.sqlite')
  const database = new AnalysisDatabase(filename)
  try {
    const task = createQueuedPhase2(database)
    assert.equal(database.claimNextQueuedPhaseTaskForManual(true), undefined)
    database.setAutoPhase2Enabled(false)
    const claimed = database.claimNextQueuedPhaseTaskForManual(false)
    assert.equal(claimed?.id, task.id)
    assert.equal(database.claimNextQueuedPhaseTaskForManual(false), undefined)
    const attached = database.attachCodexTurn(task.id, 'manual-session', 'manual-thread', 'manual-turn')
    assert.equal(attached?.dispatchMode, 'manual')
    database.close()
    const reopened = new AnalysisDatabase(filename)
    assert.equal(reopened.getAutoPhase2Enabled(true), false)
    reopened.close()
  } finally {
    try { database.close() } catch { /* already closed */ }
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})

test('the local API persists the ON/OFF setting and cancels a queued Phase 2', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-auto-api-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const task = createQueuedPhase2(database)
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: 'ws://127.0.0.1:65534', projectRoot: process.cwd() })
  const server = createApp({ database, liveEvents: hub, autoRunner: runner }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const disabled = await fetch(`${base}/api/settings/phase2-auto-run`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) })
    assert.equal(disabled.status, 200)
    assert.equal(((await disabled.json()) as { runner: { enabled: boolean } }).runner.enabled, false)
    assert.equal(database.getAutoPhase2Enabled(true), false)
    const cancelled = await fetch(`${base}/api/analysis-tasks/${task.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(cancelled.status, 200)
    assert.equal(database.getTask(task.id)?.status, 'cancelled')
  } finally {
    await runner.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})
