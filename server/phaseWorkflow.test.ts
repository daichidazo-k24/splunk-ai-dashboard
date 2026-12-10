import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from './app.js'
import { AnalysisDatabase } from './database.js'
import { parsePhaseResult } from './phaseResult.js'
import { buildMarkdownSummary } from './markdownReport.js'
import { WebSplunkSession } from './webSplunkSession.js'
import type { AnalysisPhase, AnalysisTaskRecord, InvestigationCycleRecord, PhaseOutput } from './analysisTypes.js'

function output(phase: AnalysisPhase, title: string): PhaseOutput {
  return {
    phase,
    summary: `${title}の総評`,
    facts: ['完了済みMCP結果を確認'],
    inferences: ['追加の相関が考えられる'],
    unverified: ['検索期間外は未確認'],
    round: phase === 2 ? { purpose: '追加証拠の確認', findings: ['集中を確認'], hypotheses: ['自動化の可能性'], contradictions: ['正常応答も存在'], unresolved: ['端末ログ'], recommendedNext: ['IDSログ照合'] } : undefined,
    items: phase === 3 ? [] : [{
      title,
      overview: `${title}の概要`,
      eventCount: 3,
      evidence: ['completed結果に3件'],
      recommendation: 'high',
      recommendationReason: '追加調査が必要',
      selector: phase < 3 ? { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] } : undefined,
      facts: ['3件を確認'],
      inferences: ['異常の可能性'],
      unverified: ['端末ログ未確認'],
      details: phase === 2 ? { communicationTrend: '短時間に集中' } : { attackAssessment: '追加証拠が必要' },
      candidate: phase === 1 ? { sourceIps: ['192.0.2.10'], destinationIps: ['192.0.2.20'], startTime: '2016-08-10T10:00:00Z', endTime: '2016-08-10T10:05:00Z', uris: ['/admin'], httpMethods: ['POST'], ports: [80], sourcetypes: ['iis'], detectionReason: '短時間の連続POST', confidence: 'high', confidenceReason: '集計結果に基づく', additionalInformation: ['IDS照合が必要'] } : undefined,
    }],
  }
}

function addVerifiedSearch(database: AnalysisDatabase, taskId: string) {
  database.addEvent(taskId, { type: 'mcp_tool', title: 'query', detail: 'completed', mcpServer: 'splunk', mcpTool: 'splunk_run_query', status: 'completed' })
  database.addResult(taskId, { mcpTool: 'splunk_run_query', spl: 'index=example | stats count by src_ip', result: [{ src_ip: '192.0.2.10', count: 3 }], evidence: 'completed MCP result' })
}

test('project definitions and credentials are isolated and History forks from the selected round', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-project-'))
  const filename = path.join(directory, 'project.sqlite')
  const database = new AnalysisDatabase(filename, { project: true })
  const other = new AnalysisDatabase(path.join(directory, 'other.sqlite'), { project: true })
  const session = new WebSplunkSession(() => [process.execPath], async () => 'stdio')
  const projectApiUrl = 'http://127.0.0.1:3001/api/projects/test/data'
  const enqueued: string[] = []
  let rejectConnection = false
  const runner = {
    getStatus: () => ({ enabled: true, state: 'idle' as const }),
    setEnabled: () => ({ enabled: true, state: 'idle' as const }),
    enqueueWebInitial: (id: string) => { enqueued.push(id) },
    async checkSplunkConnection(workerKey: string) {
      assert.notEqual(workerKey, session.workerKey)
      assert.ok(session.ownsWorker(workerKey))
      assert.ok(session.tokenForWorker(workerKey))
      if (rejectConnection) throw new Error('Splunk MCPの認証に失敗しました。')
    },
    wake: () => {},
    cancelTask: async () => { throw new Error('not used in this test') },
  }
  const server = createApp({ database, autoRunner: runner, webSplunkSession: session, projectApiUrl }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const send = (route: string, body: unknown, method = 'POST') => fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' }, body: JSON.stringify(body),
  })
  function complete(id: string, phase: 1 | 2, title: string) {
    database.updateTask(id, { status: 'running' })
    addVerifiedSearch(database, id)
    const result = output(phase, title)
    assert.equal(database.savePhaseOutput(id, result), true)
    database.setFinalAnswer(id, JSON.stringify({ dashboardPhaseResult: result }))
    database.updateTask(id, { status: 'completed' })
  }
  try {
    const testCredential = crypto.randomUUID()
    const input = { token: testCredential, index: 'example', objective: '元の目的', prohibitedOperations: '元の禁則事項' }
    const initial = await send('/initial-analysis', input)
    assert.equal(initial.status, 202)
    const { id } = await initial.json() as { id: string }
    assert.deepEqual(enqueued, [id])
    assert.equal((await send('/initial-analysis', input)).status, 400)
    complete(id, 1, '候補A')

    const candidate = database.listPhaseItems(id, { limit: 10, offset: 0 }).items[0]!
    session.clear()
    const advancePath = `/analysis-tasks/${id}/advance`
    assert.equal((await send(advancePath, { itemIds: [candidate.id] })).status, 409)
    const credentialResponse = await send('/project-token', { token: testCredential })
    assert.deepEqual(await credentialResponse.json(), { tokenReady: true })
    rejectConnection = true
    const rejectedCredential = crypto.randomUUID()
    assert.equal((await send('/project-token', { token: rejectedCredential })).status, 400)
    assert.equal(session.token === testCredential, true)
    assert.equal((await send(advancePath, { itemIds: [candidate.id], direction: 'あ'.repeat(4001) })).status, 400)
    const requirements = '通信の時系列を比較する\n認証失敗の直後を重点的に確認する'
    const registered = await send(advancePath, { itemIds: [candidate.id], direction: `  ${requirements} ${testCredential}  ` })
    assert.equal(registered.status, 201)
    const initialDetail = await registered.json() as { tasks: AnalysisTaskRecord[]; cycles: InvestigationCycleRecord[] }
    const round1 = initialDetail.tasks[0]!
    const originalCycle = initialDetail.cycles[0]!
    const savedRequirements = `${requirements} [REDACTED]`
    assert.equal(round1.description, savedRequirements)
    assert.ok(round1.codexPrompt?.includes(JSON.stringify(savedRequirements)))
    assert.equal(database.listRounds(originalCycle.id)[0]?.direction, savedRequirements)
    complete(round1.id, 2, '元のRound 1')
    assert.equal(database.listRounds(originalCycle.id)[0]?.direction, savedRequirements)
    const round2Response = await send(`/investigation-cycles/${originalCycle.id}/rounds`, { direction: '元の調査を続行' })
    const { task: round2 } = await round2Response.json() as { task: AnalysisTaskRecord }
    complete(round2.id, 2, '元のRound 2')

    const changedDefinition = { objective: '更新した分析目的', prohibitedOperations: '更新した禁則事項' }
    assert.equal((await send('/project-definition', changedDefinition, 'PATCH')).status, 200)
    const branchPath = `/analysis-tasks/${round1.id}/branch`
    const branchResponse = await send(branchPath, { action: 'continue', direction: '別の調査方向' })
    assert.equal(branchResponse.status, 201)
    const branch = await branchResponse.json() as { task: AnalysisTaskRecord; cycle: InvestigationCycleRecord }
    assert.equal(branch.task.roundNumber, 2)
    assert.equal(branch.cycle.forkTaskId, round1.id)
    assert.match(branch.task.codexPrompt ?? '', /更新した分析目的/)
    assert.match(branch.task.codexPrompt ?? '', /更新した禁則事項/)
    assert.ok(branch.task.codexPrompt?.includes(projectApiUrl))
    assert.doesNotMatch(branch.task.codexPrompt ?? '', /元のRound 2/)
    const context = await (await fetch(`${base}/investigation-cycles/${branch.cycle.id}/context`)).json() as { rounds: Array<{ task: AnalysisTaskRecord }> }
    assert.deepEqual(context.rounds.map(({ task }) => task.id), [round1.id, branch.task.id])
    assert.deepEqual(database.listRounds(originalCycle.id).map((round) => round.taskId), [round1.id, round2.id])

    const failedReplay = await (await send(branchPath, { action: 'replay' })).json() as { task: AnalysisTaskRecord }
    database.updateTask(failedReplay.task.id, { status: 'failed', error: 'Codex App Server connection closed.' })
    const replayResponse = await send(`/analysis-tasks/${failedReplay.task.id}/branch`, { action: 'replay' })
    assert.equal(replayResponse.status, 201)
    const replay = await replayResponse.json() as { task: AnalysisTaskRecord; cycle: InvestigationCycleRecord }
    assert.equal(replay.task.roundNumber, 1)
    assert.equal(replay.task.description, savedRequirements)
    assert.deepEqual(database.listRoundHistory(replay.cycle.id).map((round) => round.taskId), [replay.task.id])
    assert.equal(database.getTask(failedReplay.task.id)?.status, 'failed')
    assert.equal(database.listPhaseItems(id, { limit: 10, offset: 0 }).items.length, 1)
    assert.equal(database.getTask(round1.id)?.status, 'completed')
    assert.equal(other.getProjectInitialTask(), undefined)
    assert.equal(other.getProjectDefinition(), undefined)
    assert.ok(!JSON.stringify(database.listTasks({ limit: 10, offset: 0 })).includes(testCredential))
    complete(branch.task.id, 2, '分岐Round 2')
    complete(replay.task.id, 2, '再実行Round 1')
    const summaryResponse = await send(`/analysis-tasks/${id}/complete-phase2`, { confirm: true })
    assert.equal(summaryResponse.status, 201)
    const summary = await summaryResponse.json() as { task: AnalysisTaskRecord }
    assert.equal(database.validateSummarySnapshotForTask(summary.task.id).valid, true)
    const summaryRefs = parsePhaseResult(summary.task.codexPrompt?.split('\n').at(-1) ?? '', 3).value?.summaryReferences
    assert.deepEqual(summaryRefs?.candidateIds, [candidate.id])
    assert.deepEqual([...(summaryRefs?.roundTaskIds ?? [])].sort(), [round1.id, round2.id, branch.task.id, failedReplay.task.id, replay.task.id].sort())
    assert.equal(database.validateSummaryReferencesForTask(summary.task.id, summaryRefs).valid, true)
    const reopened = new AnalysisDatabase(filename, { project: true })
    try {
      assert.deepEqual(reopened.getProjectDefinition(), changedDefinition)
      assert.deepEqual(reopened.listRoundHistory(branch.cycle.id).map((round) => round.taskId), [round1.id, branch.task.id])
    } finally { reopened.close() }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    other.close()
    database.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('phase result parser validates structured facts and selectors', () => {
  const valid = JSON.stringify({ dashboardPhaseResult: output(1, '候補A') })
  assert.equal(parsePhaseResult(valid, 1).value?.items[0]?.selector?.conditions[0]?.field, 'src_ip')
  const empty = output(1, '候補なし')
  empty.items = []
  assert.equal(parsePhaseResult(JSON.stringify({ dashboardPhaseResult: empty }), 1).value?.items.length, 0)
  const invalid = JSON.stringify({ dashboardPhaseResult: { ...output(1, '候補A'), items: [{ ...output(1, '候補A').items[0], selector: { spl: 'index=other | delete' } }] } })
  assert.match(parsePhaseResult(invalid, 1).error ?? '', /selector|項目/)

  const groupedEvidence = output(2, '相関発見')
  groupedEvidence.items[0]!.evidenceRefs = [
    { resultId: 10, relationship: 'direct', note: 'プロセス実行を確認', verificationGroup: 'execution-correlation', effect: 'supports' },
    { resultId: 11, relationship: 'supporting', note: '同時刻の外部通信を確認', verificationGroup: 'execution-correlation', requiredForConclusion: true, effect: 'supports' },
  ]
  const parsedEvidence = parsePhaseResult(JSON.stringify({ dashboardPhaseResult: groupedEvidence }), 2)
  assert.equal(parsedEvidence.value?.items[0]?.evidenceRefs?.[1]?.requiredForConclusion, true)
  assert.equal(parsedEvidence.value?.items[0]?.evidenceRefs?.[0]?.verificationGroup, 'execution-correlation')

  const invalidEffect = structuredClone(groupedEvidence)
  invalidEffect.items[0]!.evidenceRefs![0]!.effect = 'proves-absence' as 'supports'
  const invalidEffectResult = parsePhaseResult(JSON.stringify({ dashboardPhaseResult: invalidEffect }), 2)
  assert.equal(invalidEffectResult.failureStage, 'schema_validation')
  assert.equal(invalidEffectResult.path, 'dashboardPhaseResult.items[0].evidenceRefs')
})

test('phase result parser reports precise schema paths and accepts evidence-insufficient Phase 2 output', () => {
  const phase2 = output(2, '証拠不足')
  phase2.round = { ...phase2.round!, direction: '完全ハッシュ比較', newFindings: [], resolvedQuestions: [], suggestions: [{ id: 'hash-check', title: '完全ハッシュ確認', purpose: '内容変更を検証', reason: '現ログは途中切り詰め', expectedOutcome: '同一性の判定', relatedFindingTitles: [], resultIds: [], priority: 'high', logAvailability: 'unavailable' }] }
  phase2.items = []
  phase2.facts = ['検索したが完全ハッシュは記録されていない']
  phase2.unverified = ['内容変更は証拠不足で判定不能']
  assert.equal(parsePhaseResult(JSON.stringify({ dashboardPhaseResult: phase2 }), 2).value?.items.length, 0)

  const invalidAvailability = structuredClone(phase2) as PhaseOutput & { round: NonNullable<PhaseOutput['round']> }
  invalidAvailability.round.suggestions![0]!.logAvailability = 'confirmed' as 'available'
  const availabilityResult = parsePhaseResult(JSON.stringify({ dashboardPhaseResult: invalidAvailability }), 2)
  assert.equal(availabilityResult.failureStage, 'schema_validation')
  assert.equal(availabilityResult.path, 'dashboardPhaseResult.round.suggestions[0].logAvailability')

  const invalidDetails = output(2, '不正details')
  invalidDetails.items[0]!.details = { relatedEvents: ['有効'], classification: '判定不能' }
  const detailsResult = parsePhaseResult(JSON.stringify({ dashboardPhaseResult: invalidDetails }), 2)
  assert.equal(detailsResult.failureStage, 'schema_validation')
  assert.equal(detailsResult.path, 'dashboardPhaseResult.items[0].details.classification')

  const summaryItem = output(2, 'Phase 3評価')
  summaryItem.phase = 3
  summaryItem.round = undefined
  summaryItem.items[0]!.selector = undefined
  summaryItem.items[0]!.evidenceRefs = []
  summaryItem.items[0]!.details = { assessment: '固定スナップショットに基づく総合評価' }
  summaryItem.summaryReferences = { snapshotId: '11111111-1111-4111-8111-111111111111', candidateIds: [], roundTaskIds: [], resultIds: [] }
  assert.equal(parsePhaseResult(JSON.stringify({ dashboardPhaseResult: summaryItem }), 3).value?.items[0]?.details.assessment, '固定スナップショットに基づく総合評価')

  const missing = parsePhaseResult('構造化結果を出力できませんでした。', 2)
  assert.equal(missing.failureStage, 'missing_dashboard_result')
})

test('a verified Phase 1 search can complete with zero candidates without inventing items', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-zero-candidate-'))
  const database = new AnalysisDatabase(path.join(directory, 'zero.sqlite'))
  try {
    const task = database.createTask({ title: '候補0件', index: 'example', period: '過去24時間', source: 'codex_cli' })
    addVerifiedSearch(database, task.id)
    const empty = output(1, '候補なし')
    empty.items = []
    assert.equal(database.savePhaseOutput(task.id, empty), true)
    database.setFinalAnswer(task.id, JSON.stringify({ dashboardPhaseResult: empty }))
    database.updateTask(task.id, { status: 'completed' })
    assert.equal(database.listPhaseItems(task.id, { limit: 10, offset: 0 }).total, 0)
    assert.equal(database.getTask(task.id)?.status, 'completed')
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('completed status requires a saved structured result and repeated phase saves are idempotent', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-phase-idempotent-'))
  const database = new AnalysisDatabase(path.join(directory, 'idempotent.sqlite'))
  try {
    const task = database.createTask({ title: '冪等保存', index: 'example', period: '過去24時間', source: 'codex_cli' })
    addVerifiedSearch(database, task.id)
    assert.throws(() => database.updateTask(task.id, { status: 'completed' }), /dashboardPhaseResult/)

    const phaseOutput = output(1, '候補A')
    database.setFinalAnswer(task.id, JSON.stringify({ dashboardPhaseResult: phaseOutput }))
    assert.equal(database.savePhaseOutput(task.id, phaseOutput), true)
    const first = database.listPhaseItems(task.id, { limit: 10, offset: 0 }).items
    assert.equal(first.length, 1)

    assert.equal(database.savePhaseOutput(task.id, phaseOutput), true)
    const repeated = database.listPhaseItems(task.id, { limit: 10, offset: 0 }).items
    assert.deepEqual(repeated.map((item) => item.id), first.map((item) => item.id))

    const conflicting = { ...phaseOutput, summary: '競合する総評' }
    assert.equal(database.savePhaseOutput(task.id, conflicting), false)
    assert.match(database.validatePhaseOutputForTask(task.id, conflicting).error ?? '', /一致しません/)
    assert.equal(database.getTask(task.id)?.phaseSummary, phaseOutput.summary)
    database.updateTask(task.id, { status: 'completed' })
    assert.equal(database.getTask(task.id)?.status, 'completed')
  } finally {
    database.close()
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('legacy task rows are preserved when phase columns and tables are migrated', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-phase-migration-'))
  const filename = path.join(directory, 'legacy.sqlite')
  const legacy = new DatabaseSync(filename)
  try {
    legacy.exec(`CREATE TABLE analysis_tasks (id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT,index_name TEXT NOT NULL,period TEXT NOT NULL,source TEXT NOT NULL,status TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,started_at TEXT,completed_at TEXT);
      CREATE TABLE analysis_events (id INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL,type TEXT NOT NULL,title TEXT NOT NULL,detail TEXT NOT NULL,mcp_server TEXT,mcp_tool TEXT,status TEXT,metadata_json TEXT,created_at TEXT NOT NULL);
      CREATE TABLE analysis_results (id INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT NOT NULL,mcp_tool TEXT NOT NULL,spl TEXT NOT NULL,earliest_time TEXT,latest_time TEXT,result_json TEXT NOT NULL,evidence TEXT NOT NULL,summary TEXT,created_at TEXT NOT NULL);`)
    legacy.prepare(`INSERT INTO analysis_tasks (id,title,index_name,period,source,status,created_at,updated_at) VALUES ('legacy-1','既存タスク','example','過去24時間','codex_cli','completed','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`).run()
    legacy.close()
    const migrated = new AnalysisDatabase(filename)
    assert.equal(migrated.getTask('legacy-1')?.title, '既存タスク')
    assert.equal(migrated.getTask('legacy-1')?.phase, 1)
    assert.equal(migrated.getTask('legacy-1')?.phaseItemCount, 0)
    migrated.close()
  } finally {
    try { legacy.close() } catch { /* already closed */ }
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly. */ }
  }
})

test('candidate cycles support repeated rounds, hold/resume, explicit summary, deduplication, and reopen', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-phase-'))
  const filename = path.join(directory, 'phase.sqlite')
  const database = new AnalysisDatabase(filename)
  const server = createApp({ database }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const parent = database.createTask({ title: 'Phase 1', index: 'example', period: '過去24時間', source: 'codex_cli' })
    database.updateTask(parent.id, { status: 'running' })
    addVerifiedSearch(database, parent.id)
    const parentOutput = output(1, '候補A')
    assert.equal(database.savePhaseOutput(parent.id, parentOutput), true)
    database.setFinalAnswer(parent.id, JSON.stringify({ dashboardPhaseResult: parentOutput }))
    database.updateTask(parent.id, { status: 'completed' })
    const parentItem = database.listPhaseItems(parent.id, { limit: 10, offset: 0 }).items[0]!

    const invalid = await fetch(`${base}/api/analysis-tasks/${parent.id}/advance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemIds: ['not-an-id'] }) })
    assert.equal(invalid.status, 400)
    const phase2Response = await fetch(`${base}/api/analysis-tasks/${parent.id}/advance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemIds: [parentItem.id] }) })
    assert.equal(phase2Response.status, 201)
    const phase2Body = await phase2Response.json() as { tasks: Array<{ id: string; phase: number; parentTaskId: string; rootTaskId: string; cycleId: string; roundNumber: number; index: string; period: string; status: string; codexPrompt: string }>; cycles: Array<{ id: string }> }
    const firstTask = phase2Body.tasks[0]!
    const cycleId = phase2Body.cycles[0]!.id
    assert.equal(firstTask.phase, 2)
    assert.equal(firstTask.parentTaskId, parent.id)
    assert.equal(firstTask.rootTaskId, parent.id)
    assert.equal(firstTask.roundNumber, 1)
    assert.equal(firstTask.index, 'example')
    assert.equal(firstTask.period, '過去24時間')
    assert.equal(firstTask.status, 'queued')
    assert.match(firstTask.codexPrompt, new RegExp(`dashboard-phase-task:${firstTask.id}`))
    assert.match(firstTask.codexPrompt, /最小限かつ十分/)
    assert.match(firstTask.codexPrompt, /verificationGroup/)
    assert.match(firstTask.codexPrompt, /件数に固定上限を設けない/)
    assert.match(firstTask.codexPrompt, /0件結果.*不存在は断定できない/)
    const prematureSummary = await fetch(`${base}/api/analysis-tasks/${parent.id}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    assert.equal(prematureSummary.status, 409)
    assert.equal(database.getCycle(cycleId)?.status, 'active')
    const duplicate = await (await fetch(`${base}/api/analysis-tasks/${parent.id}/advance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemIds: [parentItem.id] }) })).json() as { tasks: Array<{ id: string }> }
    assert.equal(duplicate.tasks[0]?.id, firstTask.id)
    assert.equal(database.listCycles(parent.id).length, 1)
    const next = await (await fetch(`${base}/api/phase-tasks/next`)).json() as { task: { id: string } }
    assert.equal(next.task.id, firstTask.id)

    const attached = database.attachCodexTurn(firstTask.id, 'session', 'thread-2', 'turn-2')!
    assert.equal(attached.status, 'running')
    addVerifiedSearch(database, attached.id)
    database.addResult(attached.id, { mcpTool: 'splunk_run_query', spl: 'index=example | stats count by dest_ip', result: [{ dest_ip: '192.0.2.20', count: 3 }], evidence: '同じRoundで実行したが発見事項の根拠には未指定' })
    const attachedOutput = output(2, '対象A')
    const attachedResultId = database.listResults(attached.id)[0]!.id
    attachedOutput.items[0]!.evidenceRefs = [{ resultId: attachedResultId, relationship: 'direct', note: '件数集計が発見を直接裏付ける' }]
    attachedOutput.round = { ...attachedOutput.round!, direction: '選択候補の初回詳細分析', newFindings: ['集中を新規確認'], resolvedQuestions: ['通信件数'], suggestions: [{ id: 'correlate', title: '外部通信との相関', purpose: '同時刻の外部通信を確認', reason: '因果関係が未確定', expectedOutcome: '関連通信の有無', relatedFindingTitles: ['対象A'], resultIds: [attachedResultId], priority: 'high', logAvailability: 'available' }] }
    const foreignEvidence = structuredClone(attachedOutput)
    foreignEvidence.items[0]!.evidenceRefs = [{ resultId: attachedResultId + 999_999, relationship: 'direct' }]
    assert.equal(database.savePhaseOutput(attached.id, foreignEvidence), false)
    assert.match(database.validatePhaseOutputForTask(attached.id, foreignEvidence).error ?? '', /同じタスク/)
    assert.equal(database.validatePhaseOutputForTask(attached.id, foreignEvidence).code, 'evidence_reference_mismatch')
    assert.equal(database.savePhaseOutput(attached.id, attachedOutput), true)
    database.setFinalAnswer(attached.id, JSON.stringify({ dashboardPhaseResult: attachedOutput }))
    database.updateTask(attached.id, { status: 'completed' })
    assert.equal(database.listRounds(cycleId).length, 1)
    const roundReportResponse = await fetch(`${base}/api/analysis-tasks/${attached.id}/report.md`)
    assert.equal(roundReportResponse.status, 200)
    const roundReport = await roundReportResponse.text()
    assert.match(roundReport, /Phase 2 \/ Round 1/)
    assert.match(roundReport, /stats count by src_ip/)
    assert.match(roundReport, /stats count by dest_ip/)
    const checkpointResponse = await fetch(`${base}/api/investigation-cycles/${cycleId}/rounds/1/summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    assert.equal(checkpointResponse.status, 201)
    const checkpointBody = await checkpointResponse.json() as {
      task: { id: string; snapshotId: string }
      snapshot: {
        id: string
        payload: { cycles: Array<{ candidate: { id: string; resultIds: number[] }; rounds: Array<{ task?: { id: string; results: Array<{ id: number }> } }> }> }
      }
    }
    assert.equal(database.validateSummarySnapshotForTask(checkpointBody.task.id).valid, true)
    const immediateReportResponse = await fetch(`${base}/api/analysis-tasks/${checkpointBody.task.id}/report.md`)
    assert.equal(immediateReportResponse.status, 200)
    const immediateReport = await immediateReportResponse.text()
    assert.match(immediateReport, /AIによる統合総評は実行待ち/)
    assert.match(immediateReport, /stats count by src_ip/)
    assert.doesNotMatch(immediateReport, /stats count by dest_ip/)
    const checkpointResultIds = checkpointBody.snapshot.payload.cycles.flatMap((entry) => entry.rounds.flatMap((round) => round.task?.results.map((result) => result.id) ?? []))
    assert.deepEqual(checkpointResultIds, [attachedResultId])
    const checkpointReferences = {
      snapshotId: checkpointBody.snapshot.id,
      candidateIds: checkpointBody.snapshot.payload.cycles.map((entry) => entry.candidate.id),
      roundTaskIds: checkpointBody.snapshot.payload.cycles.flatMap((entry) => entry.rounds.flatMap((round) => round.task ? [round.task.id] : [])),
      resultIds: checkpointBody.snapshot.payload.cycles.flatMap((entry) => [...entry.candidate.resultIds, ...entry.rounds.flatMap((round) => round.task?.results.map((result) => result.id) ?? [])]),
    }
    const checkpointOutput: PhaseOutput = { phase: 3, summary: 'Round 1までの中間総評', facts: ['通信集中を確認'], inferences: ['相関の可能性'], unverified: ['端末側は未確認'], items: [], summaryReferences: checkpointReferences }
    database.setFinalAnswer(checkpointBody.task.id, JSON.stringify({ dashboardPhaseResult: checkpointOutput }))
    assert.equal(database.savePhaseOutput(checkpointBody.task.id, checkpointOutput), true)
    database.updateTask(checkpointBody.task.id, { status: 'completed' })
    const reportResponse = await fetch(`${base}/api/analysis-tasks/${checkpointBody.task.id}/report.md`)
    assert.equal(reportResponse.status, 200)
    const report = await reportResponse.text()
    assert.match(report, /Round 1までの中間総評/)
    assert.match(report, /stats count by src_ip/)
    assert.doesNotMatch(report, /stats count by dest_ip/)
    assert.match(buildMarkdownSummary(database.getTask(checkpointBody.task.id)!, database.getSummarySnapshot(checkpointBody.snapshot.id)!), /直接根拠/)
    assert.deepEqual(database.listPhaseItems(attached.id, { limit: 10, offset: 0 }).items[0]?.resultIds, [attachedResultId])
    const searchDetailResponse = await fetch(`${base}/api/analysis-tasks/${attached.id}/searches/${attachedResultId}`)
    assert.equal(searchDetailResponse.status, 200)
    const searchDetail = await searchDetailResponse.json() as { search: { splNumber: string; resultId: number }; relatedFindings: Array<{ title: string }> }
    assert.match(searchDetail.search.splNumber, /^#SPL-/)
    assert.equal(searchDetail.search.resultId, attachedResultId)
    assert.equal(searchDetail.relatedFindings[0]?.title, '対象A')
    const noDirection = await fetch(`${base}/api/investigation-cycles/${cycleId}/rounds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(noDirection.status, 400)
    assert.equal(database.listRounds(cycleId).length, 1)
    const secondResponse = await fetch(`${base}/api/investigation-cycles/${cycleId}/rounds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ direction: '成功可能性を重点確認', suggestionIds: ['correlate'] }) })
    assert.equal(secondResponse.status, 201)
    const second = await secondResponse.json() as { task: { id: string; roundNumber: number } }
    assert.equal(second.task.roundNumber, 2)
    assert.match(database.getTask(second.task.id)?.codexPrompt ?? '', /成功可能性を重点確認/)
    assert.deepEqual(database.listRounds(cycleId)[1]?.selectedSuggestionIds, ['correlate'])
    assert.equal((await fetch(`${base}/api/investigation-cycles/${cycleId}/rounds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ direction: '重複要求', suggestionIds: [] }) })).status, 409)
    const secondTask = database.attachCodexTurn(second.task.id, 'session', 'thread-3', 'turn-3')!
    addVerifiedSearch(database, secondTask.id)
    const secondOutput = output(2, '対象A Round 2')
    database.savePhaseOutput(secondTask.id, secondOutput)
    database.setFinalAnswer(secondTask.id, JSON.stringify({ dashboardPhaseResult: secondOutput }))
    database.updateTask(secondTask.id, { status: 'completed' })
    assert.equal(database.listRounds(cycleId).length, 2)
    assert.equal(database.listRounds(cycleId)[0]?.findings[0], '集中を確認')
    const context = await (await fetch(`${base}/api/investigation-cycles/${cycleId}/context`)).json() as { rounds: Array<{ results: unknown[] }> }
    assert.equal(context.rounds.length, 2)
    assert.equal(context.rounds[1]?.results.length, 1)

    const held = await fetch(`${base}/api/investigation-cycles/${cycleId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'hold' }) })
    assert.equal(held.status, 200)
    assert.equal(database.getCycle(cycleId)?.status, 'held')
    const longDirection = `保留後の追加観点:${'端末ログと通信の相関を確認。'.repeat(120)}`
    const resumed = await (await fetch(`${base}/api/investigation-cycles/${cycleId}/rounds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ direction: longDirection, suggestionIds: [] }) })).json() as { task: { id: string; roundNumber: number } }
    assert.equal(resumed.task.roundNumber, 3)
    assert.match(database.getTask(resumed.task.id)?.codexPrompt ?? '', /保留後の追加観点/)
    const thirdTask = database.attachCodexTurn(resumed.task.id, 'session', 'thread-4', 'turn-4')!
    addVerifiedSearch(database, thirdTask.id)
    const thirdOutput = output(2, '対象A Round 3')
    database.savePhaseOutput(thirdTask.id, thirdOutput)
    database.setFinalAnswer(thirdTask.id, JSON.stringify({ dashboardPhaseResult: thirdOutput }))
    database.updateTask(thirdTask.id, { status: 'completed' })
    assert.equal((await fetch(`${base}/api/investigation-cycles/${cycleId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'finish' }) })).status, 400)
    assert.equal((await fetch(`${base}/api/analysis-tasks/${parent.id}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: false }) })).status, 400)
    assert.equal((await fetch(`${base}/api/analysis-tasks/${parent.id}/summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: false }) })).status, 400)
    const summaryResponse = await fetch(`${base}/api/analysis-tasks/${parent.id}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })
    assert.equal(summaryResponse.status, 201)
    const summaryText = await summaryResponse.text()
    const summary = JSON.parse(summaryText) as { task: { id: string; phase: number; snapshotId: string } }
    assert.equal(summary.task.phase, 3)
    assert.match(database.getTask(summary.task.id)?.codexPrompt ?? '', /Phase 3構造化結果の厳格な制約/)
    assert.match(database.getTask(summary.task.id)?.codexPrompt ?? '', /assessment、communicationTrend/)
    assert.equal(database.getCycle(cycleId)?.status, 'summarizing')
    assert.ok(database.getSummarySnapshot(summary.task.snapshotId))
    const snapshotApi = await fetch(`${base}/api/summary-snapshots/${summary.task.snapshotId}`)
    assert.equal(snapshotApi.status, 200)
    const duplicateSummary = await (await fetch(`${base}/api/analysis-tasks/${parent.id}/summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })).json() as { task: { id: string }; duplicate: boolean }
    assert.equal(duplicateSummary.task.id, summary.task.id)
    assert.equal(duplicateSummary.duplicate, true)
    const duplicateCombined = await (await fetch(`${base}/api/analysis-tasks/${parent.id}/complete-phase2`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) })).json() as { task: { id: string }; duplicate: boolean }
    assert.equal(duplicateCombined.task.id, summary.task.id)
    assert.equal(duplicateCombined.duplicate, true)

    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    database.close()
    const reopened = new AnalysisDatabase(filename)
    assert.equal(reopened.getTask(summary.task.id)?.rootTaskId, parent.id)
    assert.equal(reopened.listPhaseItems(parent.id, { limit: 10, offset: 0 }).total, 1)
    assert.equal(reopened.listRounds(cycleId).length, 3)
    assert.equal(reopened.getCycle(cycleId)?.status, 'summarizing')
    reopened.close()
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    try { database.close() } catch { /* already closed */ }
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* SQLite may retain WAL briefly on Windows. */ }
  }
})
