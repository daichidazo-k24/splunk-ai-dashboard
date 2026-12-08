import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { AddressInfo } from 'node:net'
import { createApp } from './app.js'
import { AnalysisDatabase } from './database.js'
import type { PhaseOutput } from './analysisTypes.js'

const token = 'test-write-token'

test('authenticated management API persists tasks, events, and results across reopen', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'splunk-dashboard-'))
  const filename = path.join(directory, 'test.sqlite')
  const database = new AnalysisDatabase(filename)
  const server = createApp({ database, writeToken: token }).listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const write = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }

  try {
    const unauthorized = await fetch(`${base}/api/analysis-tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(unauthorized.status, 401)

    const invalid = await fetch(`${base}/api/analysis-tasks`, { method: 'POST', headers: write, body: JSON.stringify({ title: 'invalid', index: 'bad | delete', period: '過去24時間' }) })
    assert.equal(invalid.status, 400)

    const createdResponse = await fetch(`${base}/api/analysis-tasks`, { method: 'POST', headers: write, body: JSON.stringify({ title: 'example count', description: `read only ${token}`, index: 'example', period: '過去24時間', source: 'codex_cli' }) })
    assert.equal(createdResponse.status, 201)
    const createdText = await createdResponse.text()
    assert.equal(createdText.includes(token), false)
    const created = JSON.parse(createdText) as { task: { id: string; status: string } }
    assert.equal(created.task.status, 'queued')
    const id = created.task.id

    const prematureComplete = await fetch(`${base}/api/analysis-tasks/${id}`, { method: 'PATCH', headers: write, body: JSON.stringify({ status: 'completed' }) })
    assert.equal(prematureComplete.status, 409)
    const prematureResult = await fetch(`${base}/api/analysis-tasks/${id}/results`, { method: 'POST', headers: write, body: JSON.stringify({ mcpTool: 'splunk_run_query', spl: 'index=example | stats count', result: [], evidence: 'not yet verified' }) })
    assert.equal(prematureResult.status, 409)

    const running = await fetch(`${base}/api/analysis-tasks/${id}`, { method: 'PATCH', headers: write, body: JSON.stringify({ status: 'running' }) })
    assert.equal(running.status, 200)
    const deniedTool = await fetch(`${base}/api/analysis-tasks/${id}/events`, { method: 'POST', headers: write, body: JSON.stringify({ type: 'mcp_tool', title: 'modify', detail: 'must be denied', mcpServer: 'splunk', mcpTool: 'splunk_create_index', status: 'completed' }) })
    assert.equal(deniedTool.status, 400)
    const event = await fetch(`${base}/api/analysis-tasks/${id}/events`, { method: 'POST', headers: write, body: JSON.stringify({ type: 'mcp_tool', title: 'query', detail: `Authorization: Bearer ${token}`, mcpServer: 'splunk', mcpTool: 'splunk_run_query', status: 'completed', metadata: { api_token: 'secret-value' } }) })
    assert.equal(event.status, 201)
    const unsafeResult = await fetch(`${base}/api/analysis-tasks/${id}/results`, { method: 'POST', headers: write, body: JSON.stringify({ mcpTool: 'splunk_run_query', spl: 'index=example | delete', result: [], evidence: 'unsafe' }) })
    assert.equal(unsafeResult.status, 400)
    const result = await fetch(`${base}/api/analysis-tasks/${id}/results`, { method: 'POST', headers: write, body: JSON.stringify({ mcpTool: 'splunk_run_query', spl: 'index=example | stats count', earliestTime: '-24h', latestTime: 'now', result: [{ count: '3', token: 'secret-value' }], evidence: 'completed MCP result', summary: '3 events' }) })
    assert.equal(result.status, 201)
    const missingStructuredOutput = await fetch(`${base}/api/analysis-tasks/${id}`, { method: 'PATCH', headers: write, body: JSON.stringify({ status: 'completed' }) })
    assert.equal(missingStructuredOutput.status, 409)
    assert.match((await missingStructuredOutput.json() as { error: string }).error, /dashboardPhaseResult/)

    const phaseOutput: PhaseOutput = { phase: 1, summary: 'APIテスト総評', facts: ['3件を確認'], inferences: ['追加調査の可能性'], unverified: ['期間外'], items: [{ title: '候補A', overview: 'API経由で保存した検索結果に基づく候補', eventCount: 3, evidence: ['completed MCP result'], recommendation: 'medium', recommendationReason: '追加確認が必要', selector: { conditions: [{ field: 'src_ip', operator: 'eq', value: '192.0.2.10' }] }, facts: ['3件'], inferences: ['集中の可能性'], unverified: ['端末ログ'], details: { anomalyAssessment: '検索結果を要確認' }, candidate: { sourceIps: ['192.0.2.10'], destinationIps: [], uris: [], httpMethods: [], ports: [], sourcetypes: ['example'], detectionReason: '集計結果に基づく候補', confidence: 'medium', confidenceReason: '追加の相関確認が必要', additionalInformation: [] } }] }
    database.setFinalAnswer(id, JSON.stringify({ dashboardPhaseResult: phaseOutput }))
    assert.equal(database.savePhaseOutput(id, phaseOutput), true)
    const completed = await fetch(`${base}/api/analysis-tasks/${id}`, { method: 'PATCH', headers: write, body: JSON.stringify({ status: 'completed' }) })
    assert.equal(completed.status, 200)

    const reportResponse = await fetch(`${base}/api/analysis-tasks/${id}/report.md`)
    assert.equal(reportResponse.status, 200)
    assert.match(reportResponse.headers.get('content-disposition') ?? '', /attachment; filename="splunk-analysis-task-.*\.md"/)
    const report = await reportResponse.text()
    assert.match(report, /APIテスト総評/)
    assert.match(report, /候補A/)
    assert.match(report, /index=example \| stats count/)
    assert.match(report, /"count": "3"/)
    assert.equal(report.includes('secret-value') || report.includes(token), false)

    const events = await (await fetch(`${base}/api/analysis-tasks/${id}/events`)).json() as { events: unknown[] }
    const results = await (await fetch(`${base}/api/analysis-tasks/${id}/results`)).json() as { results: Array<{ spl: string }> }
    assert.equal(events.events.length, 1)
    assert.equal(results.results[0]?.spl, 'index=example | stats count')
    assert.equal(JSON.stringify({ events, results }).includes('secret-value'), false)
    assert.equal(JSON.stringify({ events, results }).includes(token), false)

    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    database.close()
    const reopened = new AnalysisDatabase(filename)
    assert.equal(reopened.getTask(id)?.status, 'completed')
    assert.equal(reopened.listEvents(id).length, 1)
    assert.deepEqual(reopened.listResults(id)[0]?.result, [{ count: '3', token: '[REDACTED]' }])
    reopened.close()
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    try { database.close() } catch { /* already closed */ }
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows can retain a short-lived SQLite/WAL handle after close. Test data is
      // isolated under the OS temp directory; cleanup failure must not mask assertions.
    }
  }
})
