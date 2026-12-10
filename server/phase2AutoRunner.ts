import { randomUUID } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import type { CodexUsageWindow } from '../shared/codexUsage.js'
import type { AnalysisPhase, AnalysisTaskRecord } from './analysisTypes.js'
import type { AnalysisDatabase } from './database.js'
import type { RealtimeHub } from './realtimeHub.js'
import { sanitizeForStorage } from './sanitize.js'

type JsonObject = Record<string, unknown>

export interface Phase2AutoRunnerStatus {
  enabled: boolean
  state: 'disabled' | 'idle' | 'connecting' | 'running' | 'retry_wait' | 'error'
  currentTaskId?: string
  currentPhase?: AnalysisPhase
  attempt?: number
  lastError?: string
  nextRetryAt?: string
}

export interface Phase2AutoRunnerControl {
  getStatus(): Phase2AutoRunnerStatus
  setEnabled(enabled: boolean): Phase2AutoRunnerStatus
  checkSplunkConnection(workerKey: string): Promise<void>
  wake(): void
  enqueueWebInitial?(taskId: string): void
  cancelTask(taskId: string): Promise<AnalysisTaskRecord>
}

interface RunnerOptions {
  database: AnalysisDatabase
  hub: RealtimeHub
  collectorUrl: string
  projectRoot: string
  enabledByDefault?: boolean
  pollMs?: number
  leaseMs?: number
  requestTimeoutMs?: number
  turnTimeoutMs?: number
  retryDelaysMs?: number[]
  webSplunkSession?: { workerKey: string; token?: string }
  requireWebCredentials?: boolean
  failExhaustedPhase2?: boolean
}

interface PendingRequest {
  resolve: (value: JsonObject) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface NotificationWaiter {
  predicate: (message: JsonObject) => boolean
  resolve: (value: JsonObject) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

function objectValue(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function localWebSocketUrl(raw: string): string {
  const url = new URL(raw)
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Phase auto runner must connect to ws:// on localhost.')
  return url.toString()
}

class SplunkConnectionError extends Error {}

function splunkConnectionError(detail: string): SplunkConnectionError {
  if (/\b(?:401|unauthorized|invalid token|authentication required|reauthentication)\b/i.test(detail)) return new SplunkConnectionError('Splunk MCPの認証に失敗しました。接続先で有効なトークンを確認してください。')
  if (/\b(?:403|forbidden)\b/i.test(detail)) return new SplunkConnectionError('Splunk MCPが接続を拒否しました。トークンに付与された権限を確認してください。')
  if (/certificate|self.signed|CERT_|\bTLS\b/i.test(detail)) return new SplunkConnectionError('Splunk MCPのTLS接続に失敗しました。接続先の証明書設定を確認してください。')
  if (/econnrefused|enotfound|eai_again|network is unreachable/i.test(detail)) return new SplunkConnectionError('Splunk MCPの接続先に到達できません。サーバーと接続先の設定を確認してください。')
  if (/timed out|timeout/i.test(detail)) return new SplunkConnectionError('Splunk MCPの接続または検索ツールの取得がタイムアウトしました。')
  if (/ENOENT|(?:executable|program) not found|could not start process/i.test(detail)) return new SplunkConnectionError('Splunk MCPの起動コマンドを実行できません。CodexのMCP設定と実行ファイルを確認してください。')
  if (/channel closed|transport closed|connection closed|unexpected eof|broken pipe/i.test(detail)) return new SplunkConnectionError('検索ツールが公開される前にSplunk MCPとの接続が切れました。接続先とトークンを確認してください。')
  return new SplunkConnectionError('Splunk MCPへの接続または検索ツール一覧の取得に失敗しました。')
}

class AppServerRpcClient {
  private socket?: WebSocket
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private readonly waiters = new Set<NotificationWaiter>()
  private readonly recent: JsonObject[] = []
  private closedError?: Error

  constructor(private readonly url: string, private readonly requestTimeoutMs: number, private readonly workerKey?: string) {}

  async connect(): Promise<void> {
    if (this.socket) throw new Error('Codex App Server client is already connected.')
    const socket = new WebSocket(this.url, this.workerKey ? { headers: { 'x-dashboard-worker': this.workerKey } } : {})
    this.socket = socket
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.terminate(); reject(new Error('Codex App Server connection timed out.')) }, this.requestTimeoutMs)
      socket.once('open', () => { clearTimeout(timer); resolve() })
      socket.once('error', (error) => { clearTimeout(timer); reject(error) })
    })
    socket.on('message', (data) => this.handleMessage(data))
    socket.on('close', () => this.failAll(new Error('Codex App Server connection closed.')))
    socket.on('error', (error) => this.failAll(error))
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: { name: 'splunk_ai_dashboard', title: 'Splunk AI Dashboard', version: '1.0.0' } })
    this.notify('initialized', {})
  }

  async startThread(cwd: string, ephemeral: boolean): Promise<string> {
    const result = await this.request('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral })
    const threadId = stringValue(objectValue(result.thread)?.id)
    if (!threadId) throw new Error('thread/start response did not include a thread id.')
    return threadId
  }

  async waitForSplunkSearch(threadId: string): Promise<void> {
    // Inspect the catalog on the analysis thread so its MCP connection has time to initialize.
    const result = await this.request('mcpServerStatus/list', { threadId, serverName: 'splunk', detail: 'toolsAndAuthOnly' }, 60_000)
      .catch((error: unknown) => { throw splunkConnectionError(error instanceof Error ? error.message : '') })
    const server = (Array.isArray(result.data) ? result.data : []).map(objectValue).find((entry) => entry?.name === 'splunk')
    if (!server) throw new SplunkConnectionError('CodexのスレッドでSplunk MCPを確認できません。')
    if (server.runtimeStatus === 'authenticationRequired') throw splunkConnectionError('authentication required')
    if (server.runtimeStatus === 'failed' || server.toolsError) {
      const startupFailure = this.recent.findLast((event) => {
        const params = objectValue(event.params)
        return event.method === 'mcpServer/startupStatus/updated' && params?.name === 'splunk' && params.status === 'failed' && (!params.threadId || params.threadId === threadId)
      })
      const startup = objectValue(startupFailure?.params)
      throw splunkConnectionError([startup?.failureReason, startup?.error, server.toolsError].filter((entry) => typeof entry === 'string').join('\n'))
    }
    if (server.runtimeStatus && server.runtimeStatus !== 'connected') throw new SplunkConnectionError('Splunk MCPの接続準備が完了していません。')
    if (!objectValue(objectValue(server.tools)?.splunk_run_query)) throw new SplunkConnectionError('Splunk MCPでsplunk_run_queryを利用できません。Splunk MCPの設定とツールの公開状況を確認してください。')
  }

  request(method: string, params: JsonObject, timeoutMs = this.requestTimeoutMs): Promise<JsonObject> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return Promise.reject(this.closedError ?? new Error('Codex App Server is not connected.'))
    const id = this.nextId++
    return new Promise<JsonObject>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out.`)) }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket!.send(JSON.stringify({ method, id, params }))
    })
  }

  notify(method: string, params: JsonObject) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw this.closedError ?? new Error('Codex App Server is not connected.')
    this.socket.send(JSON.stringify({ method, params }))
  }

  waitFor(predicate: (message: JsonObject) => boolean, timeoutMs: number): Promise<JsonObject> {
    const existing = this.recent.find(predicate)
    if (existing) return Promise.resolve(existing)
    if (this.closedError) return Promise.reject(this.closedError)
    return new Promise((resolve, reject) => {
      const waiter: NotificationWaiter = { predicate, resolve, reject, timer: setTimeout(() => { this.waiters.delete(waiter); reject(new Error('Codex turn completion timed out.')) }, timeoutMs) }
      this.waiters.add(waiter)
    })
  }

  close() {
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) this.socket.close()
    this.failAll(new Error('Codex App Server client closed.'))
  }

  private handleMessage(data: RawData) {
    let message: JsonObject
    try { message = JSON.parse(data.toString()) as JsonObject } catch { return }
    const id = typeof message.id === 'number' ? message.id : undefined
    if (id !== undefined && !message.method) {
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id); clearTimeout(pending.timer)
      const rpcError = objectValue(message.error)
      if (rpcError) pending.reject(new Error(stringValue(rpcError.message) ?? 'Codex App Server request failed.'))
      else pending.resolve(objectValue(message.result) ?? {})
      return
    }
    if (id !== undefined && typeof message.method === 'string') {
      this.failAll(new Error(`Unattended execution received unsupported server request: ${message.method}`))
      return
    }
    if (typeof message.method !== 'string') return
    this.recent.push(message)
    if (this.recent.length > 100) this.recent.shift()
    for (const waiter of [...this.waiters]) {
      if (!waiter.predicate(message)) continue
      this.waiters.delete(waiter); clearTimeout(waiter.timer); waiter.resolve(message)
    }
  }

  private failAll(error: Error) {
    if (!this.closedError) this.closedError = error
    for (const [id, pending] of this.pending) { this.pending.delete(id); clearTimeout(pending.timer); pending.reject(error) }
    for (const waiter of this.waiters) { clearTimeout(waiter.timer); waiter.reject(error) }
    this.waiters.clear()
  }
}

export function createCodexUsageReader(url: string): () => Promise<CodexUsageWindow[]> {
  let cached: Promise<CodexUsageWindow[]> | undefined
  let expiresAt = 0

  async function read(): Promise<CodexUsageWindow[]> {
    let client: AppServerRpcClient | undefined
    try {
      client = new AppServerRpcClient(localWebSocketUrl(url), 2_000)
      await client.connect()
      await client.initialize()
      const result = await client.request('account/rateLimits/read', {})
      const limits = objectValue(objectValue(result.rateLimitsByLimitId)?.codex) ?? objectValue(result.rateLimits)
      return [limits?.primary, limits?.secondary].flatMap((value) => {
        const window = objectValue(value)
        const used = window?.usedPercent
        if (typeof used !== 'number' || !Number.isFinite(used)) return []
        const duration = window?.windowDurationMins
        return [{
          remainingPercent: Math.min(100, Math.max(0, 100 - Math.ceil(used))),
          durationMinutes: typeof duration === 'number' && duration > 0 ? duration : undefined,
        }]
      })
    } catch {
      return []
    } finally {
      client?.close()
    }
  }

  return () => {
    if (!cached || Date.now() >= expiresAt) {
      expiresAt = Date.now() + 30_000
      cached = read()
    }
    return cached
  }
}

export class Phase2AutoRunner implements Phase2AutoRunnerControl {
  private readonly owner = `phase-auto-${randomUUID()}`
  private readonly collectorUrl: string
  private readonly pollMs: number
  private readonly leaseMs: number
  private readonly requestTimeoutMs: number
  private readonly turnTimeoutMs: number
  private readonly retryDelaysMs: number[]
  private readonly secrets: string[]
  private readonly webInitialIds = new Set<string>()
  private timer?: NodeJS.Timeout
  private inFlight?: Promise<void>
  private stopped = true
  private pumping = false
  private checkingSplunk?: { taskId: string; client: AppServerRpcClient }
  private active?: { taskId: string; threadId: string; turnId: string; client: AppServerRpcClient }
  private status: Phase2AutoRunnerStatus

  constructor(private readonly options: RunnerOptions) {
    this.collectorUrl = localWebSocketUrl(options.collectorUrl)
    this.pollMs = options.pollMs ?? 1_000
    this.leaseMs = options.leaseMs ?? 120_000
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000
    this.turnTimeoutMs = options.turnTimeoutMs ?? 30 * 60_000
    this.retryDelaysMs = options.retryDelaysMs ?? [1_000, 5_000, 15_000]
    this.secrets = [process.env.SPLUNK_MCP_TOKEN, process.env.DASHBOARD_WRITE_TOKEN].filter((value): value is string => Boolean(value))
    const enabled = options.database.getAutoPhase2Enabled(options.enabledByDefault ?? true)
    this.status = { enabled, state: enabled ? 'idle' : 'disabled' }
  }

  getStatus(): Phase2AutoRunnerStatus { return { ...this.status } }

  async checkSplunkConnection(workerKey: string): Promise<void> {
    const client = new AppServerRpcClient(this.collectorUrl, this.requestTimeoutMs, workerKey)
    try {
      await client.connect()
      await client.initialize()
      const threadId = await client.startThread(this.options.projectRoot, true)
      await client.waitForSplunkSearch(threadId)
    } catch (error) {
      if (error instanceof SplunkConnectionError) throw error
      throw new Error('Splunk MCPの接続確認に使うCodex App Serverを起動できませんでした。', { cause: error })
    } finally { client.close() }
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.publishStatus(this.status.enabled ? { enabled: true, state: 'idle' } : { enabled: false, state: 'disabled' })
    this.wake()
  }

  setEnabled(enabled: boolean): Phase2AutoRunnerStatus {
    this.options.database.setAutoPhase2Enabled(enabled)
    const activeTask = this.active ? this.options.database.getTask(this.active.taskId) : undefined
    this.publishStatus(enabled
      ? { enabled: true, state: this.active ? 'running' : 'idle', currentTaskId: this.active?.taskId, currentPhase: activeTask?.phase }
      : { enabled: false, state: this.active ? 'running' : 'disabled', currentTaskId: this.active?.taskId, currentPhase: activeTask?.phase })
    this.wake()
    return this.getStatus()
  }

  wake() {
    if (this.stopped || this.pumping || this.active) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = undefined; this.runPump() }, 0)
  }

  async close(): Promise<void> {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    const active = this.active
    if (active) {
      try { await active.client.request('turn/interrupt', { threadId: active.threadId, turnId: active.turnId }, 5_000) } catch { /* Shutdown continues even if App Server is already unavailable. */ }
      active.client.close()
    } else this.checkingSplunk?.client.close()
    try { await this.inFlight } catch { /* The runner status and task event already contain the failure. */ }
  }

  async cancelTask(taskId: string): Promise<AnalysisTaskRecord> {
    const task = this.options.database.getTask(taskId)
    if (!task || task.phase !== 2) throw new Error('Phase 2タスクが見つかりません。')
    if (task.status === 'queued') {
      const cancelled = this.options.database.cancelQueuedPhase2Task(taskId)
      if (!cancelled) throw new Error('queuedタスクのキャンセルに失敗しました。')
      if (this.checkingSplunk?.taskId === taskId) this.checkingSplunk.client.close()
      this.options.database.addEvent(taskId, { type: 'auto_runner', title: 'Phase 2自動実行をキャンセル', detail: 'queued状態のためCodex turn開始前にキャンセルしました。', status: 'completed', method: 'auto-runner/cancel' })
      this.options.hub.publish({ type: 'task_changed', taskId }); this.wake()
      return this.options.database.getTask(taskId)!
    }
    if (!['running', 'cancelling'].includes(task.status) || !task.threadId || !task.turnId) throw new Error('このタスクはキャンセル可能な状態ではありません。')
    if (task.status !== 'cancelling') this.options.database.updateTask(taskId, { status: 'cancelling' })
    if (this.active?.taskId === taskId) await this.active.client.request('turn/interrupt', { threadId: task.threadId, turnId: task.turnId })
    else await this.interruptDetached(task.threadId, task.turnId)
    this.options.hub.publish({ type: 'task_changed', taskId })
    return this.options.database.getTask(taskId)!
  }

  enqueueWebInitial(taskId: string) {
    this.webInitialIds.add(taskId)
    this.wake()
  }

  private async pump() {
    if (this.stopped || this.pumping || this.active) return
    if (this.options.requireWebCredentials && !this.options.webSplunkSession?.token) return
    this.pumping = true
    try {
      const task = this.options.database.claimNextQueuedAutomaticPhaseTask(this.owner, this.leaseMs, this.retryDelaysMs.length + 1, this.status.enabled, new Date(), [...this.webInitialIds])
      if (!task) {
        if (this.status.state !== 'retry_wait' && this.status.state !== 'error') this.publishStatus({ enabled: this.status.enabled, state: this.status.enabled ? 'idle' : 'disabled' })
        this.schedule(this.pollMs)
        return
      }
      await this.execute(task)
    } finally {
      this.pumping = false
      if (!this.stopped && !this.active) this.schedule(this.pollMs)
    }
  }

  private async execute(task: AnalysisTaskRecord) {
    const workerToken = this.options.webSplunkSession?.token
    const attempt = task.dispatchAttempts
    const phaseLabel = `Phase ${task.phase}`
    this.publishStatus({ enabled: this.status.enabled, state: 'connecting', currentTaskId: task.id, currentPhase: task.phase, attempt })
    const client = new AppServerRpcClient(this.collectorUrl, this.requestTimeoutMs, this.options.webSplunkSession?.workerKey)
    try {
      await client.connect()
      await client.initialize()
      const threadId = await client.startThread(this.options.projectRoot, false)
      if (workerToken && task.phase !== 3) {
        this.checkingSplunk = { taskId: task.id, client }
        await client.waitForSplunkSearch(threadId)
        this.checkingSplunk = undefined
      }
      if (this.options.database.getTask(task.id)?.status !== 'queued') return
      const turnResult = await client.request('turn/start', { threadId, input: [{ type: 'text', text: task.codexPrompt }], cwd: this.options.projectRoot, approvalPolicy: 'never', turnTrigger: `splunk_ai_dashboard_auto_phase${task.phase}` })
      const turnId = stringValue(objectValue(turnResult.turn)?.id)
      if (!turnId) throw new Error('turn/start response did not include a turn id.')
      const attached = this.options.database.getTask(task.id)
      if (attached?.status !== 'running' || attached.threadId !== threadId || attached.turnId !== turnId) {
        try { await client.request('turn/interrupt', { threadId, turnId }, 5_000) } catch { /* Best effort for a duplicate/racing turn. */ }
        throw new Error(`Codex turn could not be atomically attached to the queued ${phaseLabel} task.`)
      }
      this.active = { taskId: task.id, threadId, turnId, client }
      this.publishStatus({ enabled: this.status.enabled, state: 'running', currentTaskId: task.id, currentPhase: task.phase, attempt })
      await client.waitFor((message) => {
        if (message.method !== 'turn/completed') return false
        const params = objectValue(message.params)
        const turn = objectValue(params?.turn)
        return params?.threadId === threadId && turn?.id === turnId
      }, this.turnTimeoutMs)
      const completed = this.options.database.getTask(task.id)
      if (completed?.status === 'running' || completed?.status === 'cancelling') throw new Error('turn/completed was received but the task terminal state was not persisted.')
      this.publishStatus({ enabled: this.status.enabled, state: this.status.enabled ? 'idle' : 'disabled' })
    } catch (error) {
      const message = this.safeError(error, `Codex App Server ${phaseLabel} auto-run failed.`, workerToken)
      const current = this.options.database.getTask(task.id)
      if (current?.status === 'running' || current?.status === 'cancelling') {
        this.options.database.failRunningAutoPhaseTask(task.id, message)
        this.options.database.addEvent(task.id, { type: 'error', title: `${phaseLabel}自動実行中に接続が切断`, detail: message, status: 'failed', method: 'auto-runner/turn' })
        this.options.hub.publish({ type: 'task_changed', taskId: task.id })
        this.publishStatus({ enabled: this.status.enabled, state: 'error', currentTaskId: task.id, currentPhase: task.phase, attempt, lastError: message })
      } else if (current?.status === 'queued') {
        const delay = this.retryDelaysMs[attempt - 1]
        const nextRetryAt = delay === undefined ? undefined : new Date(Date.now() + delay).toISOString()
        const terminal = !nextRetryAt && (task.phase === 1 || (task.phase === 2 && this.options.failExhaustedPhase2 === true))
        this.options.database.recordAutoDispatchFailure(task.id, this.owner, message, nextRetryAt, terminal)
        this.options.database.addEvent(task.id, { type: 'error', title: `${phaseLabel}自動実行の接続に失敗`, detail: nextRetryAt ? `${message}\n次回試行: ${nextRetryAt}` : message, status: 'failed', method: 'auto-runner/dispatch' })
        this.options.hub.publish({ type: 'task_changed', taskId: task.id })
        this.publishStatus({ enabled: this.status.enabled, state: nextRetryAt ? 'retry_wait' : 'error', currentTaskId: task.id, currentPhase: task.phase, attempt, lastError: message, nextRetryAt })
      }
    } finally {
      this.checkingSplunk = undefined
      if (this.active?.taskId === task.id) this.active = undefined
      if (this.options.database.getTask(task.id)?.status !== 'queued') this.webInitialIds.delete(task.id)
      client.close()
    }
  }

  private async interruptDetached(threadId: string, turnId: string) {
    const client = new AppServerRpcClient(this.collectorUrl, this.requestTimeoutMs, this.options.webSplunkSession?.workerKey)
    try {
      await client.connect(); await client.initialize()
      await client.request('thread/resume', { threadId, excludeTurns: true })
      await client.request('turn/interrupt', { threadId, turnId })
    } finally { client.close() }
  }

  private schedule(delay: number) {
    if (this.stopped || this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; this.runPump() }, delay)
  }

  private runPump() {
    const running = this.pump()
    this.inFlight = running
    void running.catch((error) => {
      const message = this.safeError(error, 'Phase auto runner failed.')
      this.publishStatus({ enabled: this.status.enabled, state: 'error', lastError: message })
    }).finally(() => { if (this.inFlight === running) this.inFlight = undefined })
  }

  private publishStatus(status: Phase2AutoRunnerStatus) {
    this.status = status
    this.options.hub.publish({ type: 'auto_runner_status' })
  }

  private safeError(error: unknown, fallback: string, workerToken?: string): string {
    const raw = error instanceof Error ? error.message : fallback
    return sanitizeForStorage(raw, [...this.secrets, workerToken ?? '', this.options.webSplunkSession?.token ?? '']).slice(0, 4_000)
  }
}
