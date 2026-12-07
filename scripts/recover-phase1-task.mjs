#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { backup, DatabaseSync } from 'node:sqlite'
import { AnalysisDatabase } from '../server-dist/server/database.js'
import { parsePhaseResult } from '../server-dist/server/phaseResult.js'
import { validateReadOnlySpl } from '../server-dist/server/splunkReadOnlyPolicy.js'

const allowedTaskId = '0ee4ae97-4917-4423-b46c-eb1200de3c51'
const requestedTaskId = process.argv[2] ?? allowedTaskId
if (requestedTaskId !== allowedTaskId) throw new Error(`この復旧スクリプトは対象タスク ${allowedTaskId} 以外には使用できません。`)

const databasePath = path.resolve('data', 'splunk-ai-dashboard.sqlite')
if (!fs.existsSync(databasePath)) throw new Error(`SQLiteが見つかりません: ${databasePath}`)

const backupDirectory = path.resolve('data', 'backups')
fs.mkdirSync(backupDirectory, { recursive: true })
const timestamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const backupPath = path.join(backupDirectory, `splunk-ai-dashboard-before-${allowedTaskId}-${timestamp}.sqlite`)

const backupSource = new DatabaseSync(databasePath, { readOnly: true })
try {
  await backup(backupSource, backupPath)
} finally {
  backupSource.close()
}

const backupSha256 = createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex')
const database = new AnalysisDatabase(databasePath)
try {
  const task = database.getTask(allowedTaskId)
  if (!task) throw new Error('対象タスクが存在しません。')
  if (task.phase !== 1 || task.taskKind !== 'initial') throw new Error('対象タスクがPhase 1初期調査タスクではありません。')
  if (!task.finalAnswer) throw new Error('保存済みfinalAnswerがありません。')

  const parsed = parsePhaseResult(task.finalAnswer, 1)
  if (!parsed.value) throw new Error(`finalAnswerの検証に失敗しました: ${parsed.error ?? '原因不明'}`)
  if (parsed.value.items.length !== 5) throw new Error(`検証済み候補数が想定と一致しません: ${parsed.value.items.length}`)
  if (parsed.value.summary.length !== 132) throw new Error(`検証済み総評の文字数が想定と一致しません: ${parsed.value.summary.length}`)

  const results = database.listResults(task.id)
  if (results.length !== 30) throw new Error(`保存済みMCP検索結果数が想定と一致しません: ${results.length}`)
  if (!database.hasCompletedMcpEvent(task.id, 'splunk_run_query')) throw new Error('splunk_run_queryのcompletedイベントがありません。')
  const rejected = database.listEvents(task.id).filter((event) => event.method === 'collector/result' && event.status === 'failed')
  if (rejected.length > 0) throw new Error(`拒否されたMCP検索結果が${rejected.length}件あります。`)
  for (const result of results) {
    if (result.mcpTool !== 'splunk_run_query') throw new Error(`結果ID ${result.id} のMCPツールがsplunk_run_queryではありません。`)
    const policy = validateReadOnlySpl(result.spl, [task.index])
    if (!policy.valid) throw new Error(`結果ID ${result.id} のSPLが読み取り専用ポリシーに適合しません: ${policy.error ?? '原因不明'}`)
  }

  const beforeItems = database.listPhaseItems(task.id, { limit: 100, offset: 0 }).items
  const saveValidation = database.validatePhaseOutputForTask(task.id, parsed.value)
  if (!saveValidation.valid) throw new Error(`フェーズ結果の保存前提条件を満たしません: ${saveValidation.error ?? '原因不明'}`)
  if (!database.savePhaseOutput(task.id, parsed.value)) throw new Error('savePhaseOutput()がフェーズ結果を保存できませんでした。')

  const completion = database.validateTaskCompletion(task.id)
  if (!completion.valid) throw new Error(`復旧後の完了条件を満たしません: ${completion.error ?? '原因不明'}`)
  const recoveredTask = database.getTask(task.id)
  const recoveredItems = database.listPhaseItems(task.id, { limit: 100, offset: 0 }).items
  if (!recoveredTask?.phaseSummary || recoveredItems.length !== 5) throw new Error('復旧後の候補または総評をSQLiteから取得できません。')

  database.addEvent(task.id, {
    type: 'recovery',
    title: 'Phase 1構造化結果を復旧',
    detail: '保存済みfinalAnswer、30件のMCP検索結果、読み取り専用SPL、保存前提条件を検証し、savePhaseOutput()で候補5件と総評を冪等保存しました。',
    status: 'completed',
    externalEventId: `recovery:${task.id}:phase-output:v1`,
    method: 'recovery/save-phase-output',
  })

  const finalValidation = database.validateTaskCompletion(task.id)
  if (!finalValidation.valid) throw new Error(`監査イベント記録後の完了条件を満たしません: ${finalValidation.error ?? '原因不明'}`)
  console.log(JSON.stringify({
    taskId: task.id,
    backupPath,
    backupSha256,
    parsed: { phase: parsed.value.phase, itemCount: parsed.value.items.length, summaryLength: parsed.value.summary.length },
    prerequisites: { resultCount: results.length, completedSplunkRunQuery: true, rejectedResultCount: rejected.length, readOnlyPolicyValidated: results.length },
    recovery: { beforeItemCount: beforeItems.length, afterItemCount: recoveredItems.length, itemIdsUnchanged: beforeItems.length > 0 && JSON.stringify(beforeItems.map((item) => item.id).sort()) === JSON.stringify(recoveredItems.map((item) => item.id).sort()), phaseSummaryLength: recoveredTask.phaseSummary.length },
    completion: finalValidation,
  }, null, 2))
} finally {
  database.close()
}
