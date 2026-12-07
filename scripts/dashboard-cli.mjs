#!/usr/bin/env node
import fs from 'node:fs/promises'

const baseUrl = (process.env.DASHBOARD_API_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '')
const args = process.argv.slice(2)

function usage() {
  console.log(`Splunk AI Dashboard management CLI

Usage:
  node scripts/dashboard-cli.mjs task create --file <json-file|->
  node scripts/dashboard-cli.mjs task update <task-id> --file <json-file|->
  node scripts/dashboard-cli.mjs task list
  node scripts/dashboard-cli.mjs task show <task-id>
  node scripts/dashboard-cli.mjs event add <task-id> --file <json-file|->
  node scripts/dashboard-cli.mjs event list <task-id>
  node scripts/dashboard-cli.mjs result add <task-id> --file <json-file|->
  node scripts/dashboard-cli.mjs result list <task-id>

Environment:
  DASHBOARD_WRITE_TOKEN  Required for create/update/add operations
  DASHBOARD_API_URL      Default: http://127.0.0.1:3001

JSON examples are in docs/codex-analysis-workflow.md.`)
}

async function stdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function inputBody() {
  const index = args.indexOf('--file')
  if (index < 0 || !args[index + 1]) throw new Error('--file <json-file|-> を指定してください。')
  const source = args[index + 1]
  const raw = source === '-' ? await stdin() : await fs.readFile(source, 'utf8')
  try { return JSON.parse(raw) } catch { throw new Error('入力ファイルは有効なJSONではありません。') }
}

async function request(path, options = {}) {
  const write = options.method && options.method !== 'GET'
  const token = process.env.DASHBOARD_WRITE_TOKEN
  if (write && !token) throw new Error('DASHBOARD_WRITE_TOKENが未設定です。')
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(write ? { Authorization: `Bearer ${token}` } : {}) },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `API error ${response.status}`)
  return body
}

async function main() {
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) { usage(); return }
  const [resource, action, id] = args
  let output
  if (resource === 'task' && action === 'create') output = await request('/api/analysis-tasks', { method: 'POST', body: JSON.stringify(await inputBody()) })
  else if (resource === 'task' && action === 'update' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(await inputBody()) })
  else if (resource === 'task' && action === 'list') output = await request('/api/analysis-tasks')
  else if (resource === 'task' && action === 'show' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}`)
  else if (resource === 'event' && action === 'add' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}/events`, { method: 'POST', body: JSON.stringify(await inputBody()) })
  else if (resource === 'event' && action === 'list' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}/events`)
  else if (resource === 'result' && action === 'add' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}/results`, { method: 'POST', body: JSON.stringify(await inputBody()) })
  else if (resource === 'result' && action === 'list' && id) output = await request(`/api/analysis-tasks/${encodeURIComponent(id)}/results`)
  else throw new Error('コマンドが不正です。--helpで使用方法を確認してください。')
  console.log(JSON.stringify(output, null, 2))
}

main().catch((error) => { console.error(`dashboard-cli: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1 })
