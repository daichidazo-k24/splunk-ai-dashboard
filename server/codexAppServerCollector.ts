import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { createInterface } from 'node:readline'
import type { AnalysisDatabase } from './database.js'
import type { RealtimeHub } from './realtimeHub.js'
import { sanitizeForStorage } from './sanitize.js'
import { isAllowedSplunkMcpTool, validateReadOnlySpl } from './splunkReadOnlyPolicy.js'
import { parsePhaseResult } from './phaseResult.js'
import type { WebSplunkSession } from './webSplunkSession.js'

type JsonObject = Record<string, unknown>
type RpcId = string | number

interface PendingRequest { method: string; params: JsonObject }
interface ThreadInfo { id: string; sessionId?: string; createdAt?: string }

export interface CollectorStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'listening' | 'connected' | 'error'
  listenUrl?: string
  targetUrl?: string
  clients: number
  lastError?: string
  lastEventAt?: string
  splunkMcp?: 'unknown' | 'starting' | 'ready' | 'failed' | 'cancelled'
  splunkMcpError?: string
}

export interface CollectorOptions {
  database: AnalysisDatabase
  hub: RealtimeHub
  targetUrl: string
  listenHost?: string
  listenPort?: number
  webSplunkSession?: WebSplunkSession
  resolveProjectWorker?(key: string): { database: AnalysisDatabase; hub: RealtimeHub; session: WebSplunkSession } | undefined
}

function objectValue(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function timestamp(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : new Date().toISOString()
}

function truncate(value: string, max: number): string { return value.length <= max ? value : `${value.slice(0, max)}\n[TRUNCATED]` }

function extractInputText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.map((item) => {
    const input = objectValue(item)
    return input?.type === 'text' ? stringValue(input.text) ?? '' : ''
  }).filter(Boolean).join('\n')
}

function extractIndex(value: string): string | undefined {
  return /\bindex\s*=\s*["']?([A-Za-z0-9_][A-Za-z0-9_.-]*)/i.exec(value)?.[1]
}

function extractPeriod(value: string): string | undefined {
  for (const period of ['過去6時間', '過去24時間', '過去48時間', '過去7日間', '過去30日間']) if (value.includes(period)) return period
  return undefined
}

function extractDashboardTaskId(value: string): string | undefined {
  return /\[dashboard-phase-task:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\]/i.exec(value)?.[1]
}

function findNamedString(value: unknown, names: ReadonlySet<string>, depth = 0): string | undefined {
  if (depth > 8 || value === null || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    for (const item of value) { const found = findNamedString(item, names, depth + 1); if (found) return found }
    return undefined
  }
  for (const [key, child] of Object.entries(value as JsonObject)) {
    if (names.has(key.toLowerCase()) && typeof child === 'string' && child.trim()) return child.trim()
    const found = findNamedString(child, names, depth + 1)
    if (found) return found
  }
  return undefined
}

function findNamedNumber(value: unknown, names: ReadonlySet<string>, depth = 0): number | undefined {
  if (depth > 8 || value === null || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    for (const item of value) { const found = findNamedNumber(item, names, depth + 1); if (found !== undefined) return found }
    return undefined
  }
  for (const [key, child] of Object.entries(value as JsonObject)) {
    if (names.has(key.toLowerCase())) {
      const number = typeof child === 'number' ? child : typeof child === 'string' ? Number(child) : Number.NaN
      if (Number.isFinite(number)) return number
    }
    const found = findNamedNumber(child, names, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

function boundedMetadata(value: unknown): unknown {
  try { return Buffer.byteLength(JSON.stringify(value)) <= 64 * 1024 ? value : { omitted: true, reason: 'metadata_exceeds_64_kib' } }
  catch { return { omitted: true, reason: 'metadata_not_serializable' } }
}

function localWebSocketUrl(url: string): URL {
  const parsed = new URL(url)
  if (parsed.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new Error('App Server target must use ws:// on localhost.')
  return parsed
}

function threadInfo(value: JsonObject): ThreadInfo | undefined {
  const id = stringValue(value.id)
  if (!id) return undefined
  const createdAt = typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
    ? new Date(value.createdAt * 1000).toISOString()
    : undefined
  return { id, sessionId: stringValue(value.sessionId), createdAt }
}

export class CodexEventNormalizer {
  private readonly pending = new Map<RpcId, PendingRequest>()
  private readonly threads = new Map<string, ThreadInfo>()
  private readonly prompts = new Map<string, string>()
  private readonly secrets: string[]

  constructor(private readonly database: AnalysisDatabase, private readonly hub: RealtimeHub, additionalSecret?: string) {
    this.secrets = [process.env.SPLUNK_MCP_TOKEN, process.env.DASHBOARD_WRITE_TOKEN, additionalSecret].filter((value): value is string => Boolean(value))
  }

  handleClientMessage(message: unknown) {
    const envelope = objectValue(message)
    if (!envelope) return
    const method = stringValue(envelope.method)
    const id = envelope.id
    if (!method || (typeof id !== 'string' && typeof id !== 'number')) return
    const params = objectValue(envelope.params) ?? {}
    this.pending.set(id, { method, params })
    if (method === 'turn/start') {
      const threadId = stringValue(params.threadId)
      const prompt = extractInputText(params.input)
      if (threadId && prompt) this.prompts.set(`${threadId}:pending:${String(id)}`, prompt)
    }
  }

  handleServerMessage(message: unknown) {
    const envelope = objectValue(message)
    if (!envelope) return
    const id = envelope.id
    if ((typeof id === 'string' || typeof id === 'number') && this.pending.has(id)) this.handleResponse(id, envelope)
    const method = stringValue(envelope.method)
    if (method) this.handleNotification(method, objectValue(envelope.params) ?? {}, envelope.emittedAtMs)
  }

  private handleResponse(id: RpcId, envelope: JsonObject) {
    const request = this.pending.get(id)!
    this.pending.delete(id)
    const result = objectValue(envelope.result)
    if (!result || envelope.error) return
    if (request.method === 'thread/start' || request.method === 'thread/resume') {
      const thread = objectValue(result.thread)
      const info = thread ? threadInfo(thread) : undefined
      if (info) this.threads.set(info.id, info)
      return
    }
    if (request.method !== 'turn/start') return
    const threadId = stringValue(request.params.threadId)
    const turn = objectValue(result.turn)
    const turnId = stringValue(turn?.id)
    if (!threadId || !turnId) return
    const prompt = this.prompts.get(`${threadId}:pending:${String(id)}`) ?? extractInputText(request.params.input)
    this.prompts.delete(`${threadId}:pending:${String(id)}`)
    if (prompt) this.prompts.set(`${threadId}:${turnId}`, prompt)
    const task = this.ensureTask(threadId, turnId, prompt, timestamp(typeof turn?.startedAt === 'number' ? turn.startedAt * 1000 : undefined))
    this.addEvent(task.id, `${threadId}:${turnId}:turn/start:response`, 'turn_started', 'Codex分析を開始', 'PowerShell Codex CLIからターンが開始されました。', { turnId, method: 'turn/start' })
  }

  private handleNotification(method: string, params: JsonObject, emittedAtMs: unknown) {
    if (method === 'thread/started') {
      const thread = objectValue(params.thread)
      const info = thread ? threadInfo(thread) : undefined
      if (info) this.threads.set(info.id, info)
      return
    }
    const threadId = stringValue(params.threadId)
    if (!threadId) return
    if (method === 'turn/started' || method === 'turn/completed') {
      const turn = objectValue(params.turn)
      const turnId = stringValue(turn?.id)
      if (!turnId) return
      const task = this.ensureTask(threadId, turnId, undefined, timestamp(emittedAtMs))
      if (method === 'turn/started') {
        this.addEvent(task.id, `${threadId}:${turnId}:turn/started`, 'turn_started', 'Codexターン実行中', 'Codex App Serverからturn/startedを受信しました。', { turnId, method, createdAt: timestamp(emittedAtMs) })
      } else {
        const rawStatus = stringValue(turn?.status) ?? 'failed'
        if (['completed', 'failed', 'cancelled'].includes(task.status)) {
          this.addEvent(task.id, `${threadId}:${turnId}:turn/completed:${rawStatus}:ignored`, 'system', '重複したターン終了通知を無視', `確定済み状態 ${task.status} を保持しました。後着状態: ${rawStatus}`, { turnId, method, createdAt: timestamp(emittedAtMs) })
          this.hub.publish({ type: 'task_changed', taskId: task.id })
          return
        }
        const completion = this.database.validateTaskCompletion(task.id)
        const status = rawStatus === 'completed' && completion.valid ? 'completed' : rawStatus === 'interrupted' ? 'cancelled' : 'failed'
        const errorObject = objectValue(turn?.error)
        const phaseDiagnostic = this.database.listEvents(task.id).filter((event) => event.method === 'collector/phase-output' && event.status === 'failed').at(-1)
        const validationError = phaseDiagnostic ? `${phaseDiagnostic.title}: ${phaseDiagnostic.detail}` : completion.error
        const error = stringValue(errorObject?.message) ?? (rawStatus === 'completed' && !completion.valid ? validationError : undefined)
        this.database.updateTask(task.id, { status, error: error ?? null, completedAt: timestamp(typeof turn?.completedAt === 'number' ? turn.completedAt * 1000 : emittedAtMs) })
        const basis = completion.basis === 'verified_summary_snapshot' ? '固定スナップショットと構造化総評を検証' : completion.basis === 'verified_splunk_search' ? 'Splunk MCP検索結果と構造化分析結果を検証' : undefined
        this.addEvent(task.id, `${threadId}:${turnId}:turn/completed:${rawStatus}`, status === 'failed' ? 'error' : 'turn_completed', `Codexターン${status === 'completed' ? '完了' : status === 'cancelled' ? '中断' : '失敗'}`, error ?? basis ?? `状態: ${rawStatus}`, { turnId, method, createdAt: timestamp(emittedAtMs) })
      }
      this.hub.publish({ type: 'task_changed', taskId: task.id })
      return
    }
    if (method === 'item/started' || method === 'item/completed') {
      const turnId = stringValue(params.turnId)
      const item = objectValue(params.item)
      if (turnId && item) this.handleItem(method, threadId, turnId, item, timestamp(emittedAtMs ?? params.startedAtMs ?? params.completedAtMs))
      return
    }
    if (method === 'error') {
      const error = objectValue(params.error)
      const message = stringValue(error?.message) ?? 'Codex App Server error'
      const turnId = stringValue(params.turnId)
      if (!turnId) return
      const task = this.ensureTask(threadId, turnId)
      this.addEvent(task.id, `${threadId}:${turnId}:error:${String(emittedAtMs ?? 'unknown')}`, 'error', 'Codex実行エラー', message, { turnId, method, status: 'failed', createdAt: timestamp(emittedAtMs) })
    }
  }

  private handleItem(method: string, threadId: string, turnId: string, item: JsonObject, createdAt: string) {
    const itemId = stringValue(item.id) ?? 'unknown-item'
    const itemType = stringValue(item.type) ?? 'unknown'
    if (itemType === 'userMessage') {
      const prompt = extractInputText(item.content)
      if (prompt) this.prompts.set(`${threadId}:${turnId}`, prompt)
      const task = this.ensureTask(threadId, turnId, prompt, createdAt)
      this.addEvent(task.id, `${threadId}:${turnId}:${method}:${itemId}`, 'instruction', '分析指示を受信', truncate(prompt || 'テキスト指示は取得できませんでした。', 20_000), { turnId, itemId, method, createdAt })
      return
    }
    const task = this.ensureTask(threadId, turnId, undefined, createdAt)
    if (itemType === 'mcpToolCall') {
      this.handleMcpItem(task.id, method, threadId, turnId, itemId, item, createdAt)
      return
    }
    if (itemType === 'agentMessage' && method === 'item/completed') {
      const text = stringValue(item.text)
      const phase = stringValue(item.phase)
      if (!text) return
      if (phase === 'final_answer' || phase === undefined) {
        const finalAnswerLimit = 512 * 1024
        const outputBytes = Buffer.byteLength(text)
        const outputTruncated = outputBytes > finalAnswerLimit
        const safeText = sanitizeForStorage(truncate(text, finalAnswerLimit), this.secrets)
        this.database.setFinalAnswer(task.id, safeText)
        const parsed = outputTruncated ? { error: `最終回答が保存上限${finalAnswerLimit}バイトを超えました。`, failureStage: 'json_parse' as const } : parsePhaseResult(text, task.phase)
        if (outputTruncated) {
          this.addEvent(task.id, `${threadId}:${turnId}:phase-output:truncated`, 'error', '最終回答が保存上限を超過', parsed.error!, { turnId, itemId, method: 'collector/phase-output', status: 'failed', createdAt, metadata: { failureStage: 'output_truncated', outputBytes, storedBytes: Buffer.byteLength(safeText), outputTruncated: true } })
        } else if (parsed.value) {
          const safeOutput = sanitizeForStorage(parsed.value, this.secrets)
          const validation = this.database.validatePhaseOutputForTask(task.id, safeOutput)
          if (!validation.valid) {
            const evidenceMismatch = validation.code === 'evidence_reference_mismatch' || validation.code === 'suggestion_reference_mismatch'
            this.addEvent(task.id, `${threadId}:${turnId}:phase-output:rejected`, 'error', evidenceMismatch ? '根拠MCP検索結果IDが不整合' : 'フェーズ結果の保存前提条件が不成立', validation.error ?? 'フェーズ結果の保存前提条件を検証できません。', { turnId, itemId, method: 'collector/phase-output', status: 'failed', createdAt, metadata: { failureStage: evidenceMismatch ? 'evidence_validation' : 'completion_prerequisite', validationCode: validation.code, outputBytes, outputTruncated: false } })
          }
          else {
            try {
              const saved = this.database.savePhaseOutput(task.id, safeOutput)
              if (!saved) {
                const rejected = this.database.validatePhaseOutputForTask(task.id, safeOutput)
                this.addEvent(task.id, `${threadId}:${turnId}:phase-output:rejected`, 'error', 'フェーズ結果の保存確認に失敗', rejected.error ?? 'フェーズ結果の保存処理が完了しませんでした。', { turnId, itemId, method: 'collector/phase-output', status: 'failed', createdAt, metadata: { failureStage: 'sqlite_save_verification', validationCode: rejected.code, outputBytes, outputTruncated: false } })
              }
            } catch (error) {
              const reason = error instanceof Error ? error.message : '不明なSQLite保存エラー'
              this.addEvent(task.id, `${threadId}:${turnId}:phase-output:error`, 'error', 'フェーズ結果のSQLite保存中に例外', truncate(reason, 4_000), { turnId, itemId, method: 'collector/phase-output', status: 'failed', createdAt, metadata: { failureStage: 'sqlite_exception', outputBytes, outputTruncated: false } })
            }
          }
        } else {
          const title = parsed.failureStage === 'missing_dashboard_result' ? 'dashboardPhaseResultが最終回答に存在しません' : parsed.failureStage === 'json_parse' ? 'dashboardPhaseResultのJSON解析に失敗' : 'dashboardPhaseResultのスキーマ検証に失敗'
          const detail = `${parsed.path ? `${parsed.path}: ` : ''}${parsed.error ?? '構造化結果を検証できません。'}`
          this.addEvent(task.id, `${threadId}:${turnId}:phase-output:invalid`, 'error', title, detail, { turnId, itemId, method: 'collector/phase-output', status: 'failed', createdAt, metadata: { failureStage: parsed.failureStage, path: parsed.path, outputBytes, outputTruncated: false, markerPresent: text.includes('dashboardPhaseResult') } })
        }
      }
      this.addEvent(task.id, `${threadId}:${turnId}:${method}:${itemId}`, phase === 'final_answer' ? 'final_answer' : 'analysis', phase === 'final_answer' ? '最終回答' : 'Codex回答', truncate(text, 20_000), { turnId, itemId, method, createdAt })
      this.hub.publish({ type: 'task_changed', taskId: task.id })
    }
  }

  private handleMcpItem(taskId: string, method: string, threadId: string, turnId: string, itemId: string, item: JsonObject, createdAt: string) {
    const server = stringValue(item.server)
    const tool = stringValue(item.tool)
    if (server !== 'splunk' || !isAllowedSplunkMcpTool(tool)) {
      if (server === 'splunk') this.addEvent(taskId, `${threadId}:${turnId}:${method}:${itemId}`, 'security', '許可外Splunk MCPツールを検出', tool ?? 'ツール名なし', { turnId, itemId, method, status: 'failed', createdAt })
      return
    }
    const statusValue = stringValue(item.status) ?? (method === 'item/started' ? 'inProgress' : 'failed')
    const status = statusValue === 'inProgress' ? 'in_progress' : statusValue === 'completed' ? 'completed' : 'failed'
    const safeArguments = sanitizeForStorage(item.arguments, this.secrets)
    const spl = findNamedString(safeArguments, new Set(['query', 'spl', 'search', 'search_query']))
    const earliestTime = findNamedString(safeArguments, new Set(['earliest_time', 'earliesttime', 'earliest']))
    const latestTime = findNamedString(safeArguments, new Set(['latest_time', 'latesttime', 'latest']))
    const rowLimit = findNamedNumber(safeArguments, new Set(['row_limit', 'rowlimit', 'limit']))
    const error = stringValue(objectValue(item.error)?.message)
    const detail = spl ? `SPL: ${spl}${earliestTime || latestTime ? `\n期間: ${earliestTime ?? '未指定'} ～ ${latestTime ?? '未指定'}` : ''}` : `${tool} ${status}`
    this.addEvent(taskId, `${threadId}:${turnId}:${method}:${itemId}`, 'mcp_tool', status === 'in_progress' ? 'Splunk MCP検索開始' : status === 'completed' ? 'Splunk MCP検索完了' : 'Splunk MCP検索失敗', truncate(error ?? detail, 20_000), {
      turnId, itemId, method, mcpServer: server, mcpTool: tool, status, createdAt,
      metadata: boundedMetadata({ arguments: safeArguments, spl, earliestTime, latestTime, rowLimit, durationMs: item.durationMs, error }),
    })
    if (method !== 'item/completed' || status !== 'completed' || tool !== 'splunk_run_query' || !spl) return
    if (rowLimit !== undefined && (!Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 1_000)) { this.recordResultError(taskId, threadId, turnId, itemId, 'row_limitは1以上1000以下で指定してください。'); return }
    const index = extractIndex(spl)
    if (!index) { this.recordResultError(taskId, threadId, turnId, itemId, 'SPLに固定index指定がないため結果を保存しません。'); return }
    const current = this.database.getTask(taskId)
    if (current && current.index !== '未確認' && current.index.toLowerCase() !== index.toLowerCase()) { this.recordResultError(taskId, threadId, turnId, itemId, `タスク対象外のインデックスは検索できません: ${index}`); return }
    if (current?.index === '未確認') this.database.updateTask(taskId, { index })
    const policy = validateReadOnlySpl(spl, [current && current.index !== '未確認' ? current.index : index])
    if (!policy.valid) { this.recordResultError(taskId, threadId, turnId, itemId, policy.error); return }
    const rawResult = objectValue(item.result)
    const result = sanitizeForStorage(rawResult?.structuredContent ?? rawResult?.content ?? rawResult ?? null, this.secrets)
    try {
      if (Buffer.byteLength(JSON.stringify(result)) > 512 * 1024) { this.recordResultError(taskId, threadId, turnId, itemId, 'MCP検索結果が512 KiBを超えたため保存しません。'); return }
    } catch { this.recordResultError(taskId, threadId, turnId, itemId, 'MCP検索結果をJSONとして保存できません。'); return }
    this.database.addResult(taskId, {
      mcpTool: tool, spl, earliestTime, latestTime, result,
      evidence: `事実: Codex App ServerのmcpToolCall completedイベント（${server}/${tool}）から取得。推測: なし。未確認: イベントに含まれない検索条件。`,
      sourceItemId: `${threadId}:${turnId}:${itemId}`,
      createdAt,
    })
    this.hub.publish({ type: 'task_changed', taskId })
  }

  private recordResultError(taskId: string, threadId: string, turnId: string, itemId: string, message: string) {
    this.addEvent(taskId, `${threadId}:${turnId}:result-error:${itemId}`, 'error', 'MCP結果保存を拒否', message, { turnId, itemId, method: 'collector/result', status: 'failed' })
  }

  private ensureTask(threadId: string, turnId: string, prompt?: string, startedAt?: string) {
    const existing = this.database.getTaskByTurn(threadId, turnId)
    const pendingPrompt = [...this.prompts.entries()].reverse().find(([key]) => key.startsWith(`${threadId}:pending:`))?.[1]
    const instruction = prompt ?? this.prompts.get(`${threadId}:${turnId}`) ?? pendingPrompt ?? existing?.title ?? `Codex CLI turn ${turnId}`
    const thread = this.threads.get(threadId)
    const dashboardTaskId = extractDashboardTaskId(instruction)
    const attached = !existing && dashboardTaskId ? this.database.attachCodexTurn(dashboardTaskId, thread?.sessionId ?? threadId, threadId, turnId, startedAt) : undefined
    const task = attached ?? (existing?.source === 'dashboard' ? existing : this.database.upsertCodexTask({
      sessionId: thread?.sessionId ?? threadId,
      threadId,
      turnId,
      title: truncate(instruction.split(/\r?\n/, 1)[0] || `Codex CLI turn ${turnId}`, 200),
      description: truncate(instruction, 10_000),
      index: extractIndex(instruction) ?? existing?.index ?? '未確認',
      period: extractPeriod(instruction) ?? existing?.period ?? '未確認',
      startedAt,
    }))
    if (!existing && thread) {
      this.database.addEvent(task.id, {
        type: 'session_started',
        title: 'Codexセッションを検出',
        detail: 'PowerShell Codex CLIが接続したApp Serverスレッドの最初のターンです。',
        externalEventId: `${threadId}:thread/started`,
        turnId,
        method: 'thread/started',
        createdAt: thread.createdAt,
      })
      this.hub.publish({ type: 'task_changed', taskId: task.id })
    }
    return task
  }

  private addEvent(taskId: string, externalEventId: string, type: string, title: string, detail: string, options: { turnId: string; itemId?: string; method: string; mcpServer?: string; mcpTool?: string; status?: string; metadata?: unknown; createdAt?: string }) {
    this.database.addEvent(taskId, sanitizeForStorage({
      type, title, detail, mcpServer: options.mcpServer, mcpTool: options.mcpTool, status: options.status,
      metadata: options.metadata, externalEventId, turnId: options.turnId, itemId: options.itemId, method: options.method, createdAt: options.createdAt,
    }, this.secrets))
    this.hub.publish({ type: 'task_changed', taskId })
  }
}

export class CodexAppServerCollector {
  private server?: WebSocketServer
  private status: CollectorStatus

  constructor(private readonly options: CollectorOptions) {
    localWebSocketUrl(options.targetUrl)
    const host = options.listenHost ?? '127.0.0.1'
    if (!['127.0.0.1', '::1'].includes(host)) throw new Error('Collector must bind to a loopback address.')
    this.status = { enabled: true, state: 'starting', listenUrl: `ws://${host}:${options.listenPort ?? 4500}`, targetUrl: options.targetUrl, clients: 0, splunkMcp: 'unknown' }
  }

  getStatus(): CollectorStatus { return { ...this.status } }

  start() {
    if (this.server) return
    const host = this.options.listenHost ?? '127.0.0.1'
    const port = this.options.listenPort ?? 4500
    this.server = new WebSocketServer({ host, port })
    this.server.on('listening', () => {
      const address = this.server?.address()
      const actualPort = address && typeof address === 'object' ? address.port : port
      this.status = { ...this.status, state: 'listening', listenUrl: `ws://${host}:${actualPort}` }
      this.options.hub.publish({ type: 'collector_status' })
    })
    this.server.on('connection', (client, request) => {
      if (request.headers.origin) { client.close(1008); return }
      this.bridge(client, request.headers['x-dashboard-worker'])
    })
    this.server.on('error', (error) => { this.status = { ...this.status, state: 'error', lastError: error.message }; this.options.hub.publish({ type: 'collector_status' }) })
  }

  close(): Promise<void> {
    if (!this.server) return Promise.resolve()
    for (const client of this.server.clients) client.terminate()
    return new Promise((resolve) => this.server!.close(() => resolve()))
  }

  private bridge(client: WebSocket, workerKey?: string | string[]) {
    const project = typeof workerKey === 'string' ? this.options.resolveProjectWorker?.(workerKey) : undefined
    const session = project?.session ?? this.options.webSplunkSession
    const workerToken = session?.tokenForWorker(workerKey) ?? session?.token
    const normalizer = new CodexEventNormalizer(project?.database ?? this.options.database, project?.hub ?? this.options.hub, workerToken)
    const child = session?.openWorker(workerKey)
    if (child) {
      const lines = createInterface({ input: child.stdout })
      const disconnect = () => {
        lines.close()
        child.stdin.end()
        child.kill()
      }
      child.on('error', () => { if (client.readyState === WebSocket.OPEN) client.close(1011) })
      child.on('exit', () => { if (client.readyState === WebSocket.OPEN) client.close(1011) })
      child.stdin.on('error', () => { if (client.readyState === WebSocket.OPEN) client.close(1011) })
      client.on('error', () => client.terminate())
      client.once('close', disconnect)
      client.on('message', (data, binary) => {
        if (binary || child.stdin.destroyed) return
        try {
          const message: unknown = JSON.parse(data.toString())
          normalizer.handleClientMessage(message)
          child.stdin.write(`${JSON.stringify(message)}\n`)
        } catch { client.close(1007) }
      })
      lines.on('line', (line) => {
        try {
          const message: unknown = JSON.parse(line)
          normalizer.handleServerMessage(message)
          if (!project) this.handleServerDiagnostic(message, workerToken)
          if (client.readyState === WebSocket.OPEN) client.send(line)
        } catch { client.close(1011) }
      })
      return
    }
    if (project) { client.close(1008); return }
    const upstream = new WebSocket(this.options.targetUrl)
    const pending: Array<{ data: RawData; binary: boolean }> = []
    this.status = { ...this.status, clients: this.status.clients + 1 }
    const inspect = (data: RawData, handler: (value: unknown) => void) => {
      try { handler(JSON.parse(data.toString()) as unknown); this.status = { ...this.status, lastEventAt: new Date().toISOString() } } catch { /* Binary/non-JSON frames are forwarded without inspection. */ }
    }
    client.on('message', (data, binary) => {
      inspect(data, (value) => normalizer.handleClientMessage(value))
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary })
      else if (upstream.readyState === WebSocket.CONNECTING) pending.push({ data, binary })
    })
    upstream.on('open', () => {
      this.status = { ...this.status, state: 'connected', lastError: undefined }
      for (const frame of pending.splice(0)) upstream.send(frame.data, { binary: frame.binary })
      this.options.hub.publish({ type: 'collector_status' })
    })
    upstream.on('message', (data, binary) => {
      inspect(data, (value) => { normalizer.handleServerMessage(value); this.handleServerDiagnostic(value) })
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary })
    })
    const closeBoth = () => {
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close()
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close()
    }
    client.on('close', () => { this.status = { ...this.status, clients: Math.max(0, this.status.clients - 1), state: this.status.lastError ? 'error' : this.status.clients <= 1 ? 'listening' : this.status.state }; closeBoth(); this.options.hub.publish({ type: 'collector_status' }) })
    client.on('error', closeBoth)
    upstream.on('close', () => {
      if (client.readyState === WebSocket.OPEN) this.status = { ...this.status, state: 'error', lastError: 'Codex App Server connection closed.' }
      closeBoth()
    })
    upstream.on('error', (error) => { this.status = { ...this.status, state: 'error', lastError: error.message }; closeBoth(); this.options.hub.publish({ type: 'collector_status' }) })
  }

  private handleServerDiagnostic(message: unknown, workerToken?: string) {
    const envelope = objectValue(message)
    if (envelope?.method !== 'mcpServer/startupStatus/updated') return
    const params = objectValue(envelope.params)
    if (params?.name !== 'splunk') return
    const state = stringValue(params.status)
    if (!state || !['starting', 'ready', 'failed', 'cancelled'].includes(state)) return
    const error = stringValue(params.error)
    const safeError = error ? sanitizeForStorage(error, [process.env.SPLUNK_MCP_TOKEN ?? '', workerToken ?? '']) : undefined
    this.status = { ...this.status, splunkMcp: state as CollectorStatus['splunkMcp'], splunkMcpError: safeError }
    this.options.hub.publish({ type: 'collector_status' })
  }
}
