import { isAnalysisPeriod, isSplunkIndex } from '../shared/taskOptions.js'
import { TASK_SOURCES, TASK_STATUSES } from './analysisTypes.js'
import type { CreateEventInput, CreateResultInput, CreateTaskInput, UpdateTaskInput } from './analysisTypes.js'
import type { AnalysisTaskSource, AnalysisTaskStatus } from './analysisTypes.js'
import { isAllowedSplunkMcpTool } from './splunkReadOnlyPolicy.js'

const MAX_RESULT_BYTES = 512 * 1024

type ValidationResult<T> = { value: T; error?: never } | { value?: never; error: string }

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown, name: string, max: number, required = true): ValidationResult<string | undefined> {
  if (value === undefined && !required) return { value: undefined }
  if (typeof value !== 'string') return { error: `${name}は文字列で指定してください。` }
  const trimmed = value.trim()
  if (required && !trimmed) return { error: `${name}は必須です。` }
  if (trimmed.length > max) return { error: `${name}は${max.toLocaleString()}文字以内で指定してください。` }
  return { value: trimmed || undefined }
}

function nullableText(value: unknown, name: string, max: number): ValidationResult<string | null | undefined> {
  if (value === undefined || value === null) return { value: value as null | undefined }
  return text(value, name, max, false) as ValidationResult<string | undefined>
}

function isoTimestamp(value: unknown, name: string): ValidationResult<string | undefined> {
  if (value === undefined) return { value: undefined }
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return { error: `${name}はISO 8601形式で指定してください。` }
  return { value: new Date(value).toISOString() }
}

function isTaskSource(value: unknown): value is AnalysisTaskSource {
  return typeof value === 'string' && TASK_SOURCES.some((item) => item === value)
}

function isTaskStatus(value: unknown): value is AnalysisTaskStatus {
  return typeof value === 'string' && TASK_STATUSES.some((item) => item === value)
}

export function parseCreateTask(value: unknown): ValidationResult<CreateTaskInput> {
  const body = objectValue(value)
  if (!body) return { error: 'JSONオブジェクトを送信してください。' }
  const title = text(body.title, 'title', 200)
  if (title.error) return { error: title.error }
  const description = text(body.description, 'description', 10_000, false)
  if (description.error) return { error: description.error }
  if (!isSplunkIndex(body.index)) return { error: 'indexが許可リストにありません。' }
  if (!isAnalysisPeriod(body.period)) return { error: 'periodが許可リストにありません。' }
  const source = body.source ?? 'codex_cli'
  if (!isTaskSource(source)) return { error: 'sourceが不正です。' }
  return { value: { title: title.value!, description: description.value, index: body.index, period: body.period, source } }
}

export function parseUpdateTask(value: unknown): ValidationResult<UpdateTaskInput> {
  const body = objectValue(value)
  if (!body) return { error: 'JSONオブジェクトを送信してください。' }
  const allowed = new Set(['title', 'description', 'index', 'period', 'source', 'status', 'error', 'startedAt', 'completedAt'])
  if (Object.keys(body).some((key) => !allowed.has(key))) return { error: '更新できないフィールドが含まれています。' }
  if (Object.keys(body).length === 0) return { error: '更新内容を1つ以上指定してください。' }
  const result: UpdateTaskInput = {}
  if ('title' in body) {
    const parsed = text(body.title, 'title', 200)
    if (parsed.error) return { error: parsed.error }
    result.title = parsed.value!
  }
  if ('description' in body) {
    const parsed = nullableText(body.description, 'description', 10_000)
    if (parsed.error) return { error: parsed.error }
    result.description = parsed.value ?? null
  }
  if ('index' in body) {
    if (!isSplunkIndex(body.index)) return { error: 'indexが許可リストにありません。' }
    result.index = body.index
  }
  if ('period' in body) {
    if (!isAnalysisPeriod(body.period)) return { error: 'periodが許可リストにありません。' }
    result.period = body.period
  }
  if ('source' in body) {
    if (!isTaskSource(body.source)) return { error: 'sourceが不正です。' }
    result.source = body.source
  }
  if ('status' in body) {
    if (!isTaskStatus(body.status)) return { error: 'statusが不正です。' }
    result.status = body.status
  }
  if ('error' in body) {
    const parsed = nullableText(body.error, 'error', 20_000)
    if (parsed.error) return { error: parsed.error }
    result.error = parsed.value ?? null
  }
  for (const field of ['startedAt', 'completedAt'] as const) {
    if (field in body) {
      if (body[field] === null) result[field] = null
      else {
        const parsed = isoTimestamp(body[field], field)
        if (parsed.error) return { error: parsed.error }
        result[field] = parsed.value
      }
    }
  }
  return { value: result }
}

export function parseCreateEvent(value: unknown): ValidationResult<CreateEventInput> {
  const body = objectValue(value)
  if (!body) return { error: 'JSONオブジェクトを送信してください。' }
  const type = text(body.type, 'type', 80)
  const title = text(body.title, 'title', 200)
  const detail = text(body.detail, 'detail', 20_000)
  if (type.error || title.error || detail.error) return { error: type.error ?? title.error ?? detail.error! }
  const optional: Record<string, string | undefined> = {}
  for (const [field, max] of [['mcpServer', 100], ['mcpTool', 200], ['status', 80]] as const) {
    const parsed = text(body[field], field, max, false)
    if (parsed.error) return { error: parsed.error }
    optional[field] = parsed.value
  }
  const createdAt = isoTimestamp(body.createdAt, 'createdAt')
  if (createdAt.error) return { error: createdAt.error }
  if (optional.mcpServer || optional.mcpTool) {
    if (optional.mcpServer !== 'splunk') return { error: 'MCPイベントのserverはsplunkだけを許可します。' }
    if (!isAllowedSplunkMcpTool(optional.mcpTool)) return { error: '許可リストにないSplunk MCPツールです。' }
    if (!['in_progress', 'completed', 'failed'].includes(optional.status ?? '')) return { error: 'MCPイベントにはin_progress、completed、failedのいずれかのstatusが必要です。' }
  }
  if (body.metadata !== undefined && Buffer.byteLength(JSON.stringify(body.metadata), 'utf8') > 64 * 1024) return { error: 'metadataは64 KiB以内で指定してください。' }
  return { value: { type: type.value!, title: title.value!, detail: detail.value!, ...optional, metadata: body.metadata, createdAt: createdAt.value } }
}

export function parseCreateResult(value: unknown): ValidationResult<CreateResultInput> {
  const body = objectValue(value)
  if (!body) return { error: 'JSONオブジェクトを送信してください。' }
  const mcpTool = text(body.mcpTool, 'mcpTool', 200)
  const spl = text(body.spl, 'spl', 20_000)
  const evidence = text(body.evidence, 'evidence', 50_000)
  const summary = text(body.summary, 'summary', 50_000, false)
  if (mcpTool.error || spl.error || evidence.error || summary.error) return { error: mcpTool.error ?? spl.error ?? evidence.error ?? summary.error! }
  if (mcpTool.value !== 'splunk_run_query') return { error: '分析結果を登録できるMCPツールはsplunk_run_queryだけです。' }
  if (body.result === undefined) return { error: 'resultは必須です。' }
  let serialized: string
  try { serialized = JSON.stringify(body.result) } catch { return { error: 'resultはJSONとして保存できる値にしてください。' } }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RESULT_BYTES) return { error: 'resultは512 KiB以内で指定してください。' }
  const earliest = text(body.earliestTime, 'earliestTime', 100, false)
  const latest = text(body.latestTime, 'latestTime', 100, false)
  const createdAt = isoTimestamp(body.createdAt, 'createdAt')
  if (earliest.error || latest.error || createdAt.error) return { error: earliest.error ?? latest.error ?? createdAt.error! }
  return { value: { mcpTool: mcpTool.value!, spl: spl.value!, evidence: evidence.value!, summary: summary.value, result: body.result, earliestTime: earliest.value, latestTime: latest.value, createdAt: createdAt.value } }
}

export function parsePhaseSelection(value: unknown): ValidationResult<{ itemIds: string[]; direction?: string }> {
  const body = objectValue(value)
  if (!body || Object.keys(body).some((key) => key !== 'itemIds' && key !== 'direction') || !Array.isArray(body.itemIds)) return { error: 'itemIds配列と、必要に応じて分析の方向性を指定してください。' }
  const direction = text(body.direction, '分析の方向性', 4000, false)
  if (direction.error) return { error: direction.error }
  if (direction.value?.includes('\0')) return { error: '分析の方向性の形式が不正です。' }
  if (body.itemIds.length < 1 || body.itemIds.length > 10) return { error: '選択できる項目は1件以上10件以下です。' }
  const ids: string[] = []
  for (const value of body.itemIds) {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) return { error: 'itemIdsに不正なIDが含まれています。' }
    if (!ids.includes(value)) ids.push(value)
  }
  return { value: { itemIds: ids, direction: direction.value } }
}
