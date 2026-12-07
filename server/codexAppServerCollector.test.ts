import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CodexEventNormalizer } from './codexAppServerCollector.js'
import { AnalysisDatabase } from './database.js'
import { RealtimeHub } from './realtimeHub.js'
import type { PhaseOutput } from './analysisTypes.js'

function phase1Result(index = 'example'): { dashboardPhaseResult: PhaseOutput } {
  return { dashboardPhaseResult: { phase: 1, summary: '初期調査総評', facts: ['検索結果を確認'], inferences: ['追加調査の可能性'], unverified: ['期間外'], items: [{ title: '候補A', overview: '不審な通信候補', eventCount: 4, evidence: ['MCP結果4件'], recommendation: 'high', recommendationReason: '詳細確認が必要', selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['4件確認'], inferences: ['自動化の可能性'], unverified: ['端末未確認'], details: { anomalyAssessment: '短時間に集中' }, candidate: { sourceIps: ['192.0.2.10'], destinationIps: ['192.0.2.20'], startTime: '2016-08-10T10:00:00Z', endTime: '2016-08-10T10:05:00Z', uris: ['/admin'], httpMethods: ['POST'], ports: [80], sourcetypes: [index === 'botsv1c' ? 'iis' : 'example'], detectionReason: '短時間の連続アクセス', confidence: 'high', confidenceReason: '保存済みMCP結果に基づく', additionalInformation: ['IDS照合が必要'] } }] } }
}

function addVerifiedSearch(database: AnalysisDatabase, taskId: string, index = 'example') {
  database.addEvent(taskId, { type: 'mcp_tool', title: 'query', detail: 'completed', mcpServer: 'splunk', mcpTool: 'splunk_run_query', status: 'completed' })
  database.addResult(taskId, { mcpTool: 'splunk_run_query', spl: `index=${index} | stats count by src_ip`, result: [{ src_ip: '192.0.2.10', count: 4 }], evidence: 'completed MCP result' })
}

function phase2Output(): PhaseOutput {
  return { phase: 2, summary: '詳細分析総評', facts: ['関連通信を確認'], inferences: ['自動化の可能性'], unverified: ['端末未確認'], round: { purpose: '候補の詳細確認', findings: ['関連通信4件'], hypotheses: ['自動化'], contradictions: ['正常応答も存在'], unresolved: ['端末ログ'], recommendedNext: ['IDS照合'] }, items: [{ title: '詳細発見', overview: '関連通信', eventCount: 4, evidence: ['保存済み結果'], recommendation: 'high', recommendationReason: '相関確認が必要', selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['4件'], inferences: ['自動化'], unverified: ['端末'], details: { relatedEvents: ['HTTP通信'] } }] }
}

function prepareSummaryTask(database: AnalysisDatabase) {
  const root = database.createTask({ title: 'Phase 1 root', index: 'example', period: '過去24時間', source: 'codex_cli' })
  addVerifiedSearch(database, root.id)
  database.savePhaseOutput(root.id, phase1Result().dashboardPhaseResult)
  database.setFinalAnswer(root.id, JSON.stringify(phase1Result()))
  database.updateTask(root.id, { status: 'completed' })
  const candidate = database.listPhaseItems(root.id, { limit: 1, offset: 0 }).items[0]!
  const cycleId = randomUUID()
  const roundTaskId = randomUUID()
  const roundTask = database.createCycleWithRound({ cycleId, candidateId: candidate.id, rootTaskId: root.id, purpose: '詳細確認', task: { id: roundTaskId, parentTaskId: root.id, rootTaskId: root.id, phase: 2, title: 'Phase 2 Round 1', description: 'detail', index: 'example', period: '過去24時間', inheritedSelection: [{ itemId: candidate.id }], codexPrompt: `[dashboard-phase-task:${roundTaskId}]` } }).task
  addVerifiedSearch(database, roundTask.id)
  database.savePhaseOutput(roundTask.id, phase2Output())
  database.setFinalAnswer(roundTask.id, JSON.stringify({ dashboardPhaseResult: phase2Output() }))
  database.updateTask(roundTask.id, { status: 'completed' })
  database.decideCycle(cycleId, 'finish')
  const snapshot = database.createSummarySnapshot(root.id)
  const summaryTaskId = randomUUID()
  const summaryTask = database.createPhaseChild({ id: summaryTaskId, parentTaskId: root.id, rootTaskId: root.id, phase: 3, taskKind: 'final_summary', snapshotId: snapshot.id, title: 'Phase 3 summary', description: 'summary', index: 'example', period: '過去24時間', inheritedSelection: { snapshotId: snapshot.id }, codexPrompt: `[dashboard-phase-task:${summaryTaskId}]` })
  database.linkSummaryTask(snapshot, summaryTask)
  return { root, cycleId, roundTask, snapshot, summaryTask }
}

function phase3ResultFor(prepared: ReturnType<typeof prepareSummaryTask>): { dashboardPhaseResult: PhaseOutput } {
  const payload = prepared.snapshot.payload as { cycles: Array<{ candidate: { id: string; resultIds: number[] }; rounds: Array<{ task?: { id: string; results: Array<{ id: number }> } }> }> }
  return { dashboardPhaseResult: { phase: 3, summary: '固定スナップショットに基づく総評', facts: ['保存済み証拠を確認'], inferences: ['攻撃の可能性'], unverified: ['追加調査事項'], summaryReferences: { snapshotId: prepared.snapshot.id, candidateIds: payload.cycles.map((cycle) => cycle.candidate.id), roundTaskIds: payload.cycles.flatMap((cycle) => cycle.rounds.flatMap((round) => round.task ? [round.task.id] : [])), resultIds: payload.cycles.flatMap((cycle) => [...cycle.candidate.resultIds, ...cycle.rounds.flatMap((round) => round.task?.results.map((result) => result.id) ?? [])]) }, items: [] } }
}

test('Codex App Server events are normalized, deduplicated, and persisted', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-collector-'))
  const filename = path.join(directory, 'collector.sqlite')
  const previousToken = process.env.SPLUNK_MCP_TOKEN
  process.env.SPLUNK_MCP_TOKEN = 'collector-test-secret'
  const database = new AnalysisDatabase(filename)
  try {
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-1', sessionId: 'session-1', createdAt: 1_799_999_999 } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-1', input: [{ type: 'text', text: 'index=botsv1c srcip=40.80.148.42 | stats count by attack' }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-1', startedAt: 1_800_000_000 } } })

    const completedCall = {
      method: 'item/completed', emittedAtMs: 1_800_000_001_000,
      params: { threadId: 'thr-1', turnId: 'turn-1', item: {
        type: 'mcpToolCall', id: 'mcp-1', server: 'splunk', tool: 'splunk_run_query', status: 'completed',
        arguments: { query: 'index=botsv1c srcip=40.80.148.42 | stats count by attack', earliest_time: '-24h', latest_time: 'now', authorization: 'Bearer collector-test-secret' },
        result: { structuredContent: [{ attack: 'scan', count: 4, token: 'collector-test-secret' }], content: [] }, error: null, durationMs: 25,
      } },
    }
    normalizer.handleServerMessage({ ...completedCall, method: 'item/started', params: { ...completedCall.params, item: { ...completedCall.params.item, status: 'inProgress', result: null } } })
    normalizer.handleServerMessage(completedCall)
    normalizer.handleServerMessage(completedCall)
    const answerText = `4件を確認しました。\n\`\`\`json\n${JSON.stringify(phase1Result('botsv1c'))}\n\`\`\``
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-1', turnId: 'turn-1', item: { type: 'agentMessage', id: 'answer-1', text: answerText, phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-1', status: 'completed', completedAt: 1_800_000_002, error: null } } })

    const { tasks, total } = database.listTasks({ limit: 10, offset: 0 })
    assert.equal(total, 1)
    const task = tasks[0]!
    assert.equal(task.sessionId, 'session-1')
    assert.equal(task.threadId, 'thr-1')
    assert.equal(task.turnId, 'turn-1')
    assert.equal(task.index, 'botsv1c')
    assert.equal(task.status, 'completed', task.error)
    assert.equal(task.finalAnswer, answerText)
    const results = database.listResults(task.id)
    assert.equal(results.length, 1)
    assert.equal(results[0]?.spl, 'index=botsv1c srcip=40.80.148.42 | stats count by attack')
    assert.equal(results[0]?.earliestTime, '-24h')
    assert.equal(JSON.stringify(results).includes('collector-test-secret'), false)
    assert.equal(database.listEvents(task.id).filter((event) => event.type === 'session_started').length, 1)
    assert.equal(database.listEvents(task.id).filter((event) => event.itemId === 'mcp-1' && event.method === 'item/completed').length, 1)

    database.close()
    const reopened = new AnalysisDatabase(filename)
    assert.equal(reopened.getTaskByTurn('thr-1', 'turn-1')?.finalAnswer, answerText)
    assert.equal(reopened.listResults(task.id).length, 1)
    reopened.close()
  } finally {
    if (previousToken === undefined) delete process.env.SPLUNK_MCP_TOKEN
    else process.env.SPLUNK_MCP_TOKEN = previousToken
    try { database.close() } catch { /* already closed */ }
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* Windows may retain a short-lived WAL handle. */ }
  }
})

test('queued Phase 2 task is attached to a Codex turn and completed only after verified MCP output', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase-collector-'))
  const filename = path.join(directory, 'collector.sqlite')
  const database = new AnalysisDatabase(filename)
  try {
    const parent = database.createTask({ title: 'Phase 1', index: 'example', period: '過去24時間', source: 'codex_cli' })
    addVerifiedSearch(database, parent.id)
    assert.equal(database.savePhaseOutput(parent.id, phase1Result().dashboardPhaseResult), true)
    database.setFinalAnswer(parent.id, JSON.stringify(phase1Result()))
    database.updateTask(parent.id, { status: 'completed' })
    const candidate = database.listPhaseItems(parent.id, { limit: 1, offset: 0 }).items[0]!
    const childId = '019a44f0-1a20-7000-8000-000000000001'
    const cycleId = '019a44f0-1a20-7000-8000-000000000002'
    const child = database.createCycleWithRound({ cycleId, candidateId: candidate.id, rootTaskId: parent.id, purpose: '詳細確認', task: { id: childId, parentTaskId: parent.id, rootTaskId: parent.id, phase: 2, title: 'Phase 2 child', description: 'selected item', index: 'example', period: '過去24時間', inheritedSelection: [{ itemId: candidate.id }], codexPrompt: `[dashboard-phase-task:${childId}] index=example` } }).task
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-phase', sessionId: 'session-phase', createdAt: 1_800_000_000 } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-phase', input: [{ type: 'text', text: child.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-phase', startedAt: 1_800_000_001 } } })
    assert.equal(database.getTask(childId)?.status, 'running')
    assert.equal(database.getTask(childId)?.turnId, 'turn-phase')

    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-phase', turnId: 'turn-phase', item: {
      type: 'mcpToolCall', id: 'mcp-phase', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | stats count by src_ip', earliest_time: '-24h', latest_time: 'now' }, result: { structuredContent: [{ src_ip: '192.0.2.10', count: 3 }], content: [] }, error: null,
    } } })
    const phaseResult = { dashboardPhaseResult: { phase: 2, summary: '簡易分析総評', facts: ['3件確認'], inferences: ['集中の可能性'], unverified: ['期間外'], round: { purpose: '通信集中の確認', findings: ['3件確認'], hypotheses: ['自動化'], contradictions: [], unresolved: ['端末'], recommendedNext: ['IDS照合'] }, items: [{ title: '対象A', overview: '通信集中', eventCount: 3, evidence: ['count=3'], recommendation: 'high', recommendationReason: '深掘り推奨', selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['3件'], inferences: ['異常の可能性'], unverified: ['端末未確認'], details: { communicationTrend: '短時間に集中' } }] } }
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-phase', turnId: 'turn-phase', item: { type: 'agentMessage', id: 'answer-phase', text: JSON.stringify(phaseResult), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-phase', turn: { id: 'turn-phase', status: 'completed', completedAt: 1_800_000_002, error: null } } })
    assert.equal(database.getTask(childId)?.status, 'completed')
    assert.equal(database.getTask(childId)?.phaseSummary, '簡易分析総評')
    assert.equal(database.listPhaseItems(childId, { limit: 10, offset: 0 }).total, 1)
    assert.equal(database.listTasks({ limit: 10, offset: 0 }).total, 2)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('a completed Codex turn without a verified Splunk result is stored as failed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-no-search-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-no-search', sessionId: 'session-no-search' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-no-search', input: [{ type: 'text', text: 'index=example を調査' }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-no-search', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-no-search', turn: { id: 'turn-no-search', status: 'completed', completedAt: 1_800_000_002 } } })
    const task = database.getTaskByTurn('thr-no-search', 'turn-no-search')
    assert.equal(task?.status, 'failed')
    assert.match(task?.error ?? '', /splunk_run_query/)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('collector records a distinct error when the final answer omits dashboardPhaseResult', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-missing-phase-result-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-missing-result', sessionId: 'session-missing-result' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-missing-result', input: [{ type: 'text', text: 'index=example を調査' }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-missing-result', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-missing-result', turnId: 'turn-missing-result', item: { type: 'mcpToolCall', id: 'mcp-missing-result', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | stats count', row_limit: 10 }, result: { structuredContent: [{ count: 0 }] } } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-missing-result', turnId: 'turn-missing-result', item: { type: 'agentMessage', id: 'answer-missing-result', phase: 'final_answer', text: '検索結果は0件で、追加証拠は確認できませんでした。' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-missing-result', turn: { id: 'turn-missing-result', status: 'completed', completedAt: 1_800_000_002 } } })
    const task = database.getTaskByTurn('thr-missing-result', 'turn-missing-result')!
    const diagnostic = database.listEvents(task.id).find((event) => event.method === 'collector/phase-output')
    assert.equal(task.status, 'failed')
    assert.match(task.error ?? '', /dashboardPhaseResultが最終回答に存在しません/)
    assert.equal(diagnostic?.title, 'dashboardPhaseResultが最終回答に存在しません')
    assert.equal((diagnostic?.metadata as { failureStage?: string })?.failureStage, 'missing_dashboard_result')
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('Phase 2 cannot complete without a new verified Splunk result', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase2-no-search-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const root = database.createTask({ title: 'Phase 1', index: 'example', period: '過去24時間', source: 'codex_cli' })
    addVerifiedSearch(database, root.id)
    database.savePhaseOutput(root.id, phase1Result().dashboardPhaseResult)
    database.setFinalAnswer(root.id, JSON.stringify(phase1Result()))
    database.updateTask(root.id, { status: 'completed' })
    const candidate = database.listPhaseItems(root.id, { limit: 1, offset: 0 }).items[0]!
    const taskId = randomUUID()
    const child = database.createCycleWithRound({ cycleId: randomUUID(), candidateId: candidate.id, rootTaskId: root.id, purpose: '詳細確認', task: { id: taskId, parentTaskId: root.id, rootTaskId: root.id, phase: 2, title: 'Phase 2 no search', description: 'detail', index: 'example', period: '過去24時間', inheritedSelection: [{ itemId: candidate.id }], codexPrompt: `[dashboard-phase-task:${taskId}]` } }).task
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-phase2-no-search', sessionId: 'session-phase2-no-search' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-phase2-no-search', input: [{ type: 'text', text: child.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-phase2-no-search', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-phase2-no-search', turnId: 'turn-phase2-no-search', item: { type: 'agentMessage', id: 'answer-phase2-no-search', text: JSON.stringify({ dashboardPhaseResult: phase2Output() }), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-phase2-no-search', turn: { id: 'turn-phase2-no-search', status: 'completed', completedAt: 1_800_000_002 } } })
    assert.equal(database.getTask(child.id)?.status, 'failed')
    assert.match(database.getTask(child.id)?.error ?? '', /splunk_run_query/)
    const phaseError = database.listEvents(child.id).find((event) => event.method === 'collector/phase-output' && event.status === 'failed')
    assert.match(phaseError?.detail ?? '', /splunk_run_query/)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('Splunk results above the row limit are rejected and cannot complete a task', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-row-limit-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-limit', sessionId: 'session-limit' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-limit', input: [{ type: 'text', text: 'index=example を調査' }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-limit', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-limit', turnId: 'turn-limit', item: { type: 'mcpToolCall', id: 'mcp-limit', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | head 10', row_limit: 1001 }, result: { structuredContent: [{ count: 1 }] } } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-limit', turn: { id: 'turn-limit', status: 'completed', completedAt: 1_800_000_002 } } })
    const task = database.getTaskByTurn('thr-limit', 'turn-limit')!
    assert.equal(task.status, 'failed')
    assert.equal(database.listResults(task.id).length, 0)
    assert.ok(database.listEvents(task.id).some((event) => event.detail.includes('row_limit')))
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('Phase 3 completes without a new Splunk search when its approved snapshot and structured result are valid', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase3-no-search-'))
  const filename = path.join(directory, 'collector.sqlite')
  const database = new AnalysisDatabase(filename)
  try {
    const prepared = prepareSummaryTask(database)
    assert.equal(database.validateSummarySnapshotForTask(prepared.summaryTask.id).basis, 'verified_summary_snapshot')
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-summary', sessionId: 'session-summary' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-summary', input: [{ type: 'text', text: prepared.summaryTask.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-summary', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-summary', turnId: 'turn-summary', item: { type: 'agentMessage', id: 'answer-summary', text: JSON.stringify(phase3ResultFor(prepared)), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-summary', turn: { id: 'turn-summary', status: 'completed', completedAt: 1_800_000_002 } } })
    const completed = database.getTask(prepared.summaryTask.id)!
    assert.equal(completed.status, 'completed')
    assert.equal(completed.resultCount, 0)
    assert.equal(completed.phaseSummary, '固定スナップショットに基づく総評')
    assert.equal(database.getCycle(prepared.cycleId)?.status, 'summarized')
    const snapshotId = completed.snapshotId!
    database.close()
    const reopened = new AnalysisDatabase(filename)
    assert.equal(reopened.getTask(prepared.summaryTask.id)?.snapshotId, snapshotId)
    assert.equal(reopened.validateTaskCompletion(prepared.summaryTask.id).valid, true)
    assert.equal(reopened.getSummarySnapshot(snapshotId)?.rootTaskId, prepared.root.id)
    reopened.close()
  } finally {
    try { database.close() } catch { /* already closed */ }
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('Phase 3 rejects missing, foreign, or unapproved snapshots', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase3-snapshot-invalid-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const prepared = prepareSummaryTask(database)
    const wrongReferences = phase3ResultFor(prepared).dashboardPhaseResult
    wrongReferences.summaryReferences!.resultIds = [999_999]
    assert.equal(database.savePhaseOutput(prepared.summaryTask.id, wrongReferences), false)
    const missingId = randomUUID()
    const missing = database.createPhaseChild({ id: missingId, parentTaskId: prepared.root.id, rootTaskId: prepared.root.id, phase: 3, taskKind: 'final_summary', title: 'missing snapshot', description: 'invalid', index: 'example', period: '過去24時間', inheritedSelection: {}, codexPrompt: `[dashboard-phase-task:${missingId}]` })
    assert.match(database.validateSummarySnapshotForTask(missing.id).error ?? '', /snapshot|スナップショット/i)

    const unapprovedId = randomUUID()
    const unapproved = database.createPhaseChild({ id: unapprovedId, parentTaskId: prepared.root.id, rootTaskId: prepared.root.id, phase: 3, taskKind: 'final_summary', snapshotId: prepared.snapshot.id, title: 'unapproved', description: 'invalid', index: 'example', period: '過去24時間', inheritedSelection: {}, codexPrompt: `[dashboard-phase-task:${unapprovedId}]` })
    assert.match(database.validateSummarySnapshotForTask(unapproved.id).error ?? '', /判断|承認|総評開始/)

    const otherRoot = database.createTask({ title: 'other root', index: 'example', period: '過去24時間', source: 'codex_cli' })
    const foreignId = randomUUID()
    const foreign = database.createPhaseChild({ id: foreignId, parentTaskId: otherRoot.id, rootTaskId: otherRoot.id, phase: 3, taskKind: 'final_summary', snapshotId: prepared.snapshot.id, title: 'foreign snapshot', description: 'invalid', index: 'example', period: '過去24時間', inheritedSelection: {}, codexPrompt: `[dashboard-phase-task:${foreignId}]` })
    assert.match(database.validateSummarySnapshotForTask(foreign.id).error ?? '', /別のルートタスク/)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('Phase 3 requires a matching structured result and a successful Codex turn', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase3-turn-failure-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const missingOutput = prepareSummaryTask(database)
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-no-output', sessionId: 'session-no-output' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-no-output', input: [{ type: 'text', text: missingOutput.summaryTask.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-no-output', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-no-output', turnId: 'turn-no-output', item: { type: 'agentMessage', id: 'answer-wrong-phase', text: JSON.stringify({ dashboardPhaseResult: phase2Output() }), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-no-output', turn: { id: 'turn-no-output', status: 'completed', completedAt: 1_800_000_002 } } })
    assert.equal(database.getTask(missingOutput.summaryTask.id)?.status, 'failed')
    assert.match(database.getTask(missingOutput.summaryTask.id)?.error ?? '', /dashboardPhaseResult/)

    const failedTurn = prepareSummaryTask(database)
    normalizer.handleClientMessage({ id: 3, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 3, result: { thread: { id: 'thr-failed-summary', sessionId: 'session-failed-summary' } } })
    normalizer.handleClientMessage({ id: 4, method: 'turn/start', params: { threadId: 'thr-failed-summary', input: [{ type: 'text', text: failedTurn.summaryTask.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 4, result: { turn: { id: 'turn-failed-summary', startedAt: 1_800_000_003 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-failed-summary', turnId: 'turn-failed-summary', item: { type: 'agentMessage', id: 'answer-failed-summary', text: JSON.stringify(phase3ResultFor(failedTurn)), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-failed-summary', turn: { id: 'turn-failed-summary', status: 'failed', completedAt: 1_800_000_004, error: { message: 'Codex failed' } } } })
    assert.equal(database.getTask(failedTurn.summaryTask.id)?.status, 'failed')
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('an unsafe optional Phase 3 search is rejected instead of bypassing the snapshot completion rules', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-phase3-unsafe-search-'))
  const database = new AnalysisDatabase(path.join(directory, 'collector.sqlite'))
  try {
    const prepared = prepareSummaryTask(database)
    const normalizer = new CodexEventNormalizer(database, new RealtimeHub())
    normalizer.handleClientMessage({ id: 1, method: 'thread/start', params: {} })
    normalizer.handleServerMessage({ id: 1, result: { thread: { id: 'thr-unsafe-summary', sessionId: 'session-unsafe-summary' } } })
    normalizer.handleClientMessage({ id: 2, method: 'turn/start', params: { threadId: 'thr-unsafe-summary', input: [{ type: 'text', text: prepared.summaryTask.codexPrompt }] } })
    normalizer.handleServerMessage({ id: 2, result: { turn: { id: 'turn-unsafe-summary', startedAt: 1_800_000_001 } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-unsafe-summary', turnId: 'turn-unsafe-summary', item: { type: 'mcpToolCall', id: 'mcp-unsafe-summary', server: 'splunk', tool: 'splunk_run_query', status: 'completed', arguments: { query: 'index=example | delete', row_limit: 10 }, result: { structuredContent: [{ count: 1 }] } } } })
    normalizer.handleServerMessage({ method: 'item/completed', params: { threadId: 'thr-unsafe-summary', turnId: 'turn-unsafe-summary', item: { type: 'agentMessage', id: 'answer-unsafe-summary', text: JSON.stringify(phase3ResultFor(prepared)), phase: 'final_answer' } } })
    normalizer.handleServerMessage({ method: 'turn/completed', params: { threadId: 'thr-unsafe-summary', turn: { id: 'turn-unsafe-summary', status: 'completed', completedAt: 1_800_000_002 } } })
    assert.equal(database.getTask(prepared.summaryTask.id)?.status, 'failed')
    assert.equal(database.listResults(prepared.summaryTask.id).length, 0)
    assert.match(database.getTask(prepared.summaryTask.id)?.error ?? '', /読み取り専用ポリシー/)
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})
