import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { formatSplunkSearchCopy } from '../shared/splunkSearchCopy.js'
import type { PhaseOutput } from './analysisTypes.js'
import { createApp } from './app.js'
import { CodexAppServerCollector } from './codexAppServerCollector.js'
import { AnalysisDatabase } from './database.js'
import { Phase2AutoRunner } from './phase2AutoRunner.js'
import { RealtimeHub } from './realtimeHub.js'

type JsonObject = Record<string, unknown>

function phaseOutput(phase: 1 | 2): PhaseOutput {
  return {
    phase,
    summary: `Phase ${phase}総評`, facts: ['事実'], inferences: ['推論'], unverified: ['未確認'],
    round: phase === 2 ? { purpose: '候補の詳細確認', findings: ['発見'], hypotheses: ['仮説'], contradictions: ['矛盾'], unresolved: ['未解決'], recommendedNext: ['次'] } : undefined,
    items: [{
      title: phase === 1 ? '候補A' : '詳細発見', overview: '概要', eventCount: 2, evidence: ['保存済み結果'], recommendation: 'high', recommendationReason: '要確認',
      selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['2件'], inferences: ['自動化'], unverified: ['端末'], details: { relatedEvents: ['HTTP'] },
      candidate: phase === 1 ? { sourceIps: ['192.0.2.10'], destinationIps: ['192.0.2.20'], uris: ['/admin'], httpMethods: ['POST'], ports: [80], sourcetypes: ['example'], detectionReason: '連続通信', confidence: 'high', confidenceReason: '検索結果', additionalInformation: ['IDS照合'] } : undefined,
    }],
  }
}

function addSearch(database: AnalysisDatabase, taskId: string, options: { item: string; status?: 'completed' | 'failed'; spl?: string; earliest?: string; latest?: string; result?: unknown }) {
  const status = options.status ?? 'completed'
  database.addEvent(taskId, {
    type: 'mcp_tool', title: status === 'completed' ? '検索完了' : '検索失敗', detail: status === 'failed' ? '接続エラー' : 'completed', mcpServer: 'splunk', mcpTool: 'splunk_run_query', status,
    turnId: 'turn-search', itemId: options.item, method: 'item/completed', externalEventId: `${taskId}:${options.item}`,
    metadata: { spl: options.spl, earliestTime: options.earliest, latestTime: options.latest, error: status === 'failed' ? '接続エラー' : undefined },
  })
  if (status === 'completed' && options.spl) database.addResult(taskId, { mcpTool: 'splunk_run_query', spl: options.spl, earliestTime: options.earliest, latestTime: options.latest, result: options.result ?? [], evidence: 'test', sourceItemId: `thread-search:turn-search:${options.item}` })
}

function createFailedPhase2(database: AnalysisDatabase) {
  const root = database.createTask({ title: 'Phase 1', index: 'example', period: '過去24時間', source: 'codex_cli' })
  addSearch(database, root.id, { item: 'root-search', spl: 'index=example | stats count by src_ip', result: [{ src_ip: '192.0.2.10', count: 2 }] })
  const first = phaseOutput(1)
  database.savePhaseOutput(root.id, first); database.setFinalAnswer(root.id, JSON.stringify({ dashboardPhaseResult: first })); database.updateTask(root.id, { status: 'completed' })
  const candidate = database.listPhaseItems(root.id, { limit: 1, offset: 0 }).items[0]!
  const id = randomUUID()
  const cycleId = randomUUID()
  const task = database.createCycleWithRound({ cycleId, candidateId: candidate.id, rootTaskId: root.id, purpose: '候補の詳細確認', task: { id, parentTaskId: root.id, rootTaskId: root.id, phase: 2, title: 'Phase 2 Round 1', description: '詳細分析', index: 'example', period: '過去24時間', inheritedSelection: [{ itemId: candidate.id, selector: candidate.selector }], codexPrompt: `[dashboard-phase-task:${id}]\nPhase 2 retry test` } }).task
  database.attachCodexTurn(task.id, 'old-session', 'old-thread', 'old-turn')
  addSearch(database, task.id, { item: 'partial-search', spl: 'index=example src_ip=192.0.2.10 | head 2', result: [{ value: 1 }] })
  database.savePhaseOutput(task.id, phaseOutput(2))
  database.setFinalAnswer(task.id, '部分的な最終回答')
  database.updateTask(task.id, { status: 'failed', error: 'Codex App Server connection closed.' })
  return { root, task: database.getTask(task.id)!, cycleId }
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

class CompletingAppServer {
  readonly server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  turnStarts = 0
  constructor() { this.server.on('connection', (socket) => socket.on('message', (data) => this.handle(socket, data))) }
  async url() { if (!this.server.address()) await new Promise<void>((resolve) => this.server.once('listening', resolve)); return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}` }
  async close() { for (const client of this.server.clients) client.terminate(); await new Promise<void>((resolve) => this.server.close(() => resolve())) }
  private handle(socket: WebSocket, data: RawData) {
    const request = JSON.parse(data.toString()) as JsonObject
    const id = request.id
    const method = request.method
    const params = request.params as JsonObject | undefined
    if ((typeof id !== 'number' && typeof id !== 'string') || typeof method !== 'string') return
    if (method === 'initialize') { socket.send(JSON.stringify({ id, result: {} })); return }
    if (method === 'thread/start') { socket.send(JSON.stringify({ id, result: { thread: { id: 'retry-thread', sessionId: 'retry-session', createdAt: Date.now() / 1_000 } } })); return }
    if (method === 'turn/interrupt') { socket.send(JSON.stringify({ id, result: {} })); return }
    if (method !== 'turn/start') return
    this.turnStarts += 1
    const threadId = String(params?.threadId)
    const turnId = 'retry-turn'
    socket.send(JSON.stringify({ id, result: { turn: { id: turnId, status: 'inProgress', startedAt: Date.now() / 1_000 } } }))
    setImmediate(() => {
      socket.send(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { id: 'retry-search', type: 'mcpToolCall', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | stats count by src_ip', earliest_time: '-24h@h', latest_time: 'now', row_limit: 10 }, result: { structuredContent: [{ src_ip: '192.0.2.10', count: 2 }] } } } }))
      socket.send(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { id: 'retry-answer', type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ dashboardPhaseResult: phaseOutput(2) }) } } }))
      socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', completedAt: Date.now() / 1_000 } } }))
    })
  }
}

test('a failed Phase 2 creates one independent same-round retry and the runner completes it', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-retry-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const original = createFailedPhase2(database)
  const before = database.getTask(original.task.id)!
  const fake = new CompletingAppServer()
  const collector = new CodexAppServerCollector({ database, hub, targetUrl: await fake.url(), listenHost: '127.0.0.1', listenPort: 0 })
  collector.start()
  const collectorUrl = (await waitFor(() => collector.getStatus(), (status) => status.state === 'listening')).listenUrl!
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl, projectRoot: process.cwd(), pollMs: 10, retryDelaysMs: [10], requestTimeoutMs: 500, turnTimeoutMs: 2_000 })
  try {
    runner.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(fake.turnStarts, 0)
    assert.equal(database.getTask(original.task.id)?.status, 'failed')
    const first = database.createPhase2Retry(original.task.id)
    const duplicate = database.createPhase2Retry(original.task.id)
    assert.equal(first.created, true)
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.task.id, first.task.id)
    assert.equal(first.task.status, 'queued')
    assert.equal(first.task.roundNumber, original.task.roundNumber)
    assert.equal(first.task.retryOfTaskId, original.task.id)
    assert.equal(first.task.retryAttempt, 1)
    assert.match(first.task.codexPrompt ?? '', /logAvailabilityはavailable、unconfirmed、unavailable/)
    assert.match(first.task.codexPrompt ?? '', /新しい証拠がなければnewFindingsとitemsを空配列/)
    assert.equal(first.task.resultCount, 0)
    assert.equal(first.task.finalAnswer, undefined)
    assert.equal(first.task.phaseSummary, undefined)
    assert.equal(database.listRounds(original.cycleId)[0]?.taskId, first.task.id)
    assert.deepEqual(database.listRounds(original.cycleId)[0]?.findings, [])
    runner.wake()
    const completed = await waitFor(() => database.getTask(first.task.id), (task) => task?.status === 'completed')
    assert.equal(completed?.resultCount, 1)
    assert.equal(database.validateTaskCompletion(first.task.id).valid, true)
    assert.equal(fake.turnStarts, 1)
    const after = database.getTask(original.task.id)!
    assert.equal(after.status, 'failed')
    assert.equal(after.error, before.error)
    assert.equal(after.finalAnswer, before.finalAnswer)
    assert.equal(after.phaseSummary, before.phaseSummary)
    assert.equal(after.resultCount, before.resultCount)
    assert.equal(after.eventCount, before.eventCount)
    assert.equal(after.updatedAt, before.updatedAt)
    assert.equal(after.retryTargetTaskId, first.task.id)
  } finally {
    await runner.close(); await collector.close(); await fake.close(); database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('search history merges successful results and failed MCP events for Phase 1 and Phase 2', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-search-history-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  try {
    const { root, task } = createFailedPhase2(database)
    addSearch(database, root.id, { item: 'failed-search', status: 'failed', spl: 'index=example | rare uri', earliest: '-24h@h', latest: 'now' })
    database.addEvent(root.id, { type: 'mcp_tool', title: '検索完了', detail: 'completed', mcpServer: 'splunk', mcpTool: 'splunk_run_query', status: 'completed', turnId: 'turn-search', itemId: 'rejected-search', method: 'item/completed', externalEventId: `${root.id}:rejected-mcp`, metadata: { spl: 'index=example | outputlookup forbidden.csv' } })
    database.addEvent(root.id, { type: 'error', title: 'MCP結果保存を拒否', detail: '読み取り専用ポリシー違反', status: 'failed', turnId: 'turn-search', itemId: 'rejected-search', method: 'collector/result', externalEventId: `${root.id}:rejected-result` })
    const phase1 = database.listSplunkSearchExecutions(root.id)
    const phase2 = database.listSplunkSearchExecutions(task.id)
    assert.equal(phase1.length, 3)
    assert.equal(phase1[0]?.status, 'completed')
    assert.equal(phase1[0]?.resultCount, 1)
    assert.equal(phase1[0]?.resultId !== undefined, true)
    assert.equal(phase1[1]?.status, 'failed')
    assert.equal(phase1[1]?.earliestTime, '-24h@h')
    assert.equal(phase1[1]?.timeRangeFormat, 'Splunk relative time expression')
    assert.equal(phase1[2]?.status, 'failed')
    assert.equal(phase1[2]?.error, '読み取り専用ポリシー違反')
    assert.equal(phase2[0]?.spl, 'index=example src_ip=192.0.2.10 | head 2')
    assert.equal(phase2[0]?.taskId, task.id)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('retry API requires an enabled runner and repeated requests return the same task', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phase2-retry-api-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const hub = new RealtimeHub()
  const { task } = createFailedPhase2(database)
  const runner = new Phase2AutoRunner({ database, hub, collectorUrl: 'ws://127.0.0.1:65534', projectRoot: process.cwd() })
  runner.setEnabled(false)
  const server = createApp({ database, liveEvents: hub, autoRunner: runner }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const disabled = await fetch(`${base}/api/analysis-tasks/${task.id}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(disabled.status, 409)
    assert.equal(database.getTask(task.id)?.retryTargetTaskId, undefined)
    runner.setEnabled(true)
    const createdResponse = await fetch(`${base}/api/analysis-tasks/${task.id}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const created = await createdResponse.json() as { task: { id: string }; created: boolean }
    assert.equal(createdResponse.status, 201)
    assert.equal(created.created, true)
    const repeatedResponse = await fetch(`${base}/api/analysis-tasks/${task.id}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const repeated = await repeatedResponse.json() as { task: { id: string }; created: boolean }
    assert.equal(repeatedResponse.status, 200)
    assert.equal(repeated.created, false)
    assert.equal(repeated.task.id, created.task.id)
  } finally {
    await runner.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('search API masks secrets and copy output preserves recorded SPL and time parameters', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-search-copy-'))
  const database = new AnalysisDatabase(path.join(directory, 'test.sqlite'))
  const task = database.createTask({ title: 'copy', index: 'example', period: '過去24時間', source: 'manual' })
  const secret = 'test-only-secret-value'
  database.addResult(task.id, { mcpTool: 'splunk_run_query', spl: `index=example token=${secret} | head 1`, earliestTime: '2026-11-01T00:00:00Z', latestTime: '2026-11-02T00:00:00Z', result: [{ ok: true }], evidence: 'legacy result' })
  const server = createApp({ database, writeToken: secret }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const response = await fetch(`${base}/api/analysis-tasks/${task.id}/searches`)
    assert.equal(response.status, 200)
    const body = await response.json() as { searches: Array<{ spl: string; earliestTime: string; latestTime: string; timeRangeFormat: string; timeZone: string; masked: boolean }> }
    const search = body.searches[0]!
    assert.equal(search.spl.includes(secret), false)
    assert.equal(search.masked, true)
    const splOnly = formatSplunkSearchCopy(search, false)
    const withRange = formatSplunkSearchCopy(search, true)
    assert.equal(splOnly, search.spl)
    assert.equal(withRange.includes('earliest: 2026-11-01T00:00:00Z'), true)
    assert.equal(withRange.includes('latest: 2026-11-02T00:00:00Z'), true)
    assert.equal(withRange.includes('format: ISO 8601'), true)
    assert.equal(withRange.includes('timezone: UTC'), true)
    assert.equal(withRange.includes(secret), false)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})
