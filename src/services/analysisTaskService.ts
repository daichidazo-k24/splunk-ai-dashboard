import type { CodexUsageWindow } from '../../shared/codexUsage'
import type { OpenProject, ProjectDefinition } from '../../shared/projects'
import type { AnalysisPhase, AnalysisRound, AnalysisTask, BackendConnectionStatus, CodexCollectorStatus, InvestigationCycle, InvestigationDecision, ManagedAnalysisResult, Phase2AutoRunnerStatus, PhaseItem, SplunkSearchExecution, SummarySnapshot, TaskEvent } from '../types'

function analysisApiBase() {
  const project = new URLSearchParams(window.location.search).get('project')
  return project ? `/api/projects/${encodeURIComponent(project)}/data` : '/api'
}

interface ApiTask {
  summaryReferences?: AnalysisTask['summaryReferences']
  id: string; title: string; description?: string; index: string; period: string; source: 'codex_cli' | 'vscode' | 'manual' | 'dashboard'; status: AnalysisTask['status']; error?: string; createdAt: string; updatedAt: string; startedAt?: string; completedAt?: string; sessionId?: string; threadId?: string; turnId?: string; finalAnswer?: string; phase: AnalysisPhase; taskKind: AnalysisTask['taskKind']; parentTaskId?: string; rootTaskId?: string; cycleId?: string; roundNumber?: number; snapshotId?: string; inheritedSelection?: unknown; phaseSummary?: string; phaseFacts: string[]; phaseInferences: string[]; phaseUnverified: string[]; dispatchMode?: 'auto' | 'manual'; dispatchAttempts: number; dispatchNextAttemptAt?: string; dispatchError?: string; retryOfTaskId?: string; retryRootTaskId?: string; retryTargetTaskId?: string; retryAttempt: number; retryCount: number; eventCount: number; resultCount: number; phaseItemCount: number; lastMcpTool?: string; lastSpl?: string
}

interface ApiEvent {
  id: number; taskId: string; type: string; title: string; detail: string; mcpServer?: string; mcpTool?: string; status?: string; metadata?: unknown; createdAt: string
}

interface ApiResult {
  id: number; taskId: string; mcpTool: string; spl: string; earliestTime?: string; latestTime?: string; result: unknown; evidence: string; summary?: string; createdAt: string
}

interface ErrorBody { error?: string }

function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return timestamp
  return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date).replaceAll('/', '-')
}

async function errorMessage(response: Response): Promise<string> {
  try { return ((await response.json()) as ErrorBody).error ?? `APIエラー (${response.status})` } catch { return `APIエラー (${response.status})` }
}

async function json<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } })
  if (!response.ok) throw new Error(await errorMessage(response))
  return response.json() as Promise<T>
}

function eventCategory(event: ApiEvent): TaskEvent['type'] {
  if (/error|fail/i.test(event.type) || event.status === 'failed') return 'error'
  if (event.mcpTool || /mcp|tool|splunk|search/i.test(event.type)) return 'tool'
  if (/analysis|finding|result/i.test(event.type)) return 'analysis'
  return 'system'
}

function countFindings(result: unknown): number {
  if (Array.isArray(result)) return result.length
  if (result && typeof result === 'object' && 'count' in result) {
    const count = Number((result as { count: unknown }).count)
    return Number.isFinite(count) ? count : 0
  }
  return 0
}

function mapTask(task: ApiTask, events: ApiEvent[], results: ApiResult[], phaseItems: PhaseItem[], searches: SplunkSearchExecution[]): AnalysisTask {
  const mappedResults: ManagedAnalysisResult[] = results.map((result) => ({ ...result, id: String(result.id) }))
  const latest = mappedResults.at(-1)
  return {
    id: task.id, instruction: task.title, description: task.description, index: task.index, period: task.period,
    source: task.source, status: task.status, createdAt: formatTimestamp(task.createdAt), updatedAt: formatTimestamp(task.updatedAt),
    completedAt: task.completedAt ? formatTimestamp(task.completedAt) : undefined, findings: mappedResults.reduce((sum, item) => sum + countFindings(item.result), 0),
    events: events.map((event) => ({ id: String(event.id), time: formatTimestamp(event.createdAt).slice(11), type: eventCategory(event), title: event.title, detail: event.detail, eventType: event.type, mcpServer: event.mcpServer, mcpTool: event.mcpTool, mcpStatus: event.status === 'completed' || event.status === 'failed' || event.status === 'in_progress' ? event.status : undefined, mcpArguments: event.metadata })),
    results: mappedResults, isLive: true, finalResponse: task.finalAnswer ?? latest?.summary, error: task.error, lastMcpTool: latest?.mcpTool ?? task.lastMcpTool,
    codexSessionId: task.sessionId, codexThreadId: task.threadId, codexTurnId: task.turnId,
    splunkSearch: latest ? { tool: latest.mcpTool, spl: latest.spl, earliestTime: latest.earliestTime, latestTime: latest.latestTime, result: latest.result } : undefined,
    phase: task.phase ?? 1, taskKind: task.taskKind, parentTaskId: task.parentTaskId, rootTaskId: task.rootTaskId, cycleId: task.cycleId, roundNumber: task.roundNumber, snapshotId: task.snapshotId, summaryReferences: task.summaryReferences, inheritedSelection: task.inheritedSelection,
    phaseSummary: task.phaseSummary, phaseFacts: task.phaseFacts ?? [], phaseInferences: task.phaseInferences ?? [], phaseUnverified: task.phaseUnverified ?? [],
    phaseItems, phaseItemTotal: task.phaseItemCount ?? 0,
    dispatchMode: task.dispatchMode, dispatchAttempts: task.dispatchAttempts, dispatchNextAttemptAt: task.dispatchNextAttemptAt, dispatchError: task.dispatchError,
    retryOfTaskId: task.retryOfTaskId, retryRootTaskId: task.retryRootTaskId, retryTargetTaskId: task.retryTargetTaskId, retryAttempt: task.retryAttempt, retryCount: task.retryCount, searches: searches.map((search) => ({ ...search, createdAt: formatTimestamp(search.createdAt) })),
  }
}

export async function getManagementHealth(): Promise<{ backend: BackendConnectionStatus; storage?: string; writeAuthConfigured?: boolean; message?: string; codexCollector?: CodexCollectorStatus; phase2AutoRunner?: Phase2AutoRunnerStatus }> {
  try {
    const body = await json<{ storage?: { type: string; persistence: string }; writeAuthConfigured?: boolean; message?: string; codexCollector?: CodexCollectorStatus; phase2AutoRunner?: Phase2AutoRunnerStatus }>(`${analysisApiBase()}/health`)
    return { backend: 'online', storage: body.storage ? `${body.storage.type} / ${body.storage.persistence}` : undefined, writeAuthConfigured: body.writeAuthConfigured, message: body.message, codexCollector: body.codexCollector, phase2AutoRunner: body.phase2AutoRunner }
  } catch (error) {
    return { backend: 'offline', message: error instanceof Error ? error.message : '管理APIへ接続できません。' }
  }
}

export function subscribeAnalysisTasks(onChange: () => void): () => void {
  const source = new EventSource(`${analysisApiBase()}/analysis-tasks/stream`)
  source.addEventListener('analysis-task', onChange)
  return () => source.close()
}

export async function getCodexUsage(): Promise<CodexUsageWindow[]> {
  const { windows } = await json<{ windows: CodexUsageWindow[] }>(`${analysisApiBase()}/codex-usage`)
  return windows
}

export async function createProject(input: ProjectDefinition & { name: string; token: string; index: string }) {
  return (await json<{ project: OpenProject }>('/api/projects/create', { method: 'POST', body: JSON.stringify(input) })).project
}

export async function openProject() {
  return (await json<{ project: OpenProject | null }>('/api/projects/open', { method: 'POST', body: '{}' })).project
}

export async function getOpenProject(id: string) {
  return (await json<{ project: OpenProject }>(`/api/projects/${encodeURIComponent(id)}`)).project
}

export async function getProjectDefinition() {
  return json<{ definition: ProjectDefinition; tokenReady: boolean }>(`${analysisApiBase()}/project-definition`)
}

export async function updateProjectDefinition(definition: ProjectDefinition) {
  return (await json<{ definition: ProjectDefinition }>(`${analysisApiBase()}/project-definition`, { method: 'PATCH', body: JSON.stringify(definition) })).definition
}

export async function setProjectToken(token: string) {
  return json<{ tokenReady: boolean }>(`${analysisApiBase()}/project-token`, { method: 'POST', body: JSON.stringify({ token }) })
}

export async function branchFromHistory(taskId: string, input: { action: 'replay' } | { action: 'continue'; direction: string }) {
  return json<{ cycle: InvestigationCycle; task: ApiTask }>(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(taskId)}/branch`, { method: 'POST', body: JSON.stringify(input) })
}

export async function listAllPhaseItems(taskId: string, base = analysisApiBase()): Promise<PhaseItem[]> {
  const items: PhaseItem[] = []
  for (;;) {
    const page = await listPhaseItems(taskId, 100, items.length, base)
    items.push(...page.items)
    if (page.items.length === 0 || items.length >= page.total) return items
  }
}

export async function listAnalysisTasks(): Promise<AnalysisTask[]> {
  const base = analysisApiBase()
  const tasks: ApiTask[] = []
  for (;;) {
    const page = await json<{ tasks: ApiTask[]; total: number }>(`${base}/analysis-tasks?limit=200&offset=${tasks.length}`)
    tasks.push(...page.tasks)
    if (tasks.length >= page.total) break
  }
  return Promise.all(tasks.map(async (task) => {
    const [{ events }, { results }, { searches }, phaseItems] = await Promise.all([
      json<{ events: ApiEvent[] }>(`${base}/analysis-tasks/${encodeURIComponent(task.id)}/events`),
      json<{ results: ApiResult[] }>(`${base}/analysis-tasks/${encodeURIComponent(task.id)}/results`),
      json<{ searches: SplunkSearchExecution[] }>(`${base}/analysis-tasks/${encodeURIComponent(task.id)}/searches`),
      task.phaseItemCount > 0 ? listAllPhaseItems(task.id, base) : Promise.resolve([] as PhaseItem[]),
    ])
    return mapTask(task, events, results, phaseItems, searches)
  }))
}

export async function listPhaseItems(taskId: string, limit: number, offset: number, base = analysisApiBase()): Promise<{ items: PhaseItem[]; total: number }> {
  return json<{ items: PhaseItem[]; total: number }>(`${base}/analysis-tasks/${encodeURIComponent(taskId)}/phase-items?limit=${limit}&offset=${offset}`)
}

export async function advanceAnalysisPhase(taskId: string, itemIds: string[], direction?: string): Promise<{ cycles: InvestigationCycle[]; tasks: ApiTask[] }> {
  return json<{ cycles: InvestigationCycle[]; tasks: ApiTask[] }>(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(taskId)}/advance`, { method: 'POST', body: JSON.stringify({ itemIds, direction: direction || undefined }) })
}

export async function listInvestigationCycles(rootTaskId?: string): Promise<InvestigationCycle[]> {
  const query = rootTaskId ? `?rootTaskId=${encodeURIComponent(rootTaskId)}` : ''
  return (await json<{ cycles: InvestigationCycle[] }>(`${analysisApiBase()}/investigation-cycles${query}`)).cycles
}

export async function getInvestigationCycle(id: string): Promise<{ cycle: InvestigationCycle; rounds: AnalysisRound[]; decisions: InvestigationDecision[] }> {
  return json(`${analysisApiBase()}/investigation-cycles/${encodeURIComponent(id)}`)
}

export async function createNextRound(id: string, input: { suggestionIds: string[]; direction: string }): Promise<{ cycle: InvestigationCycle; task: ApiTask }> {
  return json(`${analysisApiBase()}/investigation-cycles/${encodeURIComponent(id)}/rounds`, { method: 'POST', body: JSON.stringify(input) })
}

export async function decideInvestigationCycle(id: string, action: 'hold' | 'finish', confirm = false): Promise<{ cycle: InvestigationCycle }> {
  return json(`${analysisApiBase()}/investigation-cycles/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify({ action, ...(action === 'finish' ? { confirm } : {}) }) })
}

export async function requestFinalSummary(rootTaskId: string): Promise<{ task: ApiTask; duplicate: boolean }> {
  return json(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(rootTaskId)}/summary`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
}

export async function completePhase2AndRequestFinalSummary(rootTaskId: string): Promise<{ task: ApiTask; duplicate: boolean }> {
  return json(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(rootTaskId)}/complete-phase2`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
}

export async function requestRoundSummary(cycleId: string, roundNumber: number): Promise<{ task: ApiTask; duplicate: boolean }> {
  return json(`${analysisApiBase()}/investigation-cycles/${encodeURIComponent(cycleId)}/rounds/${roundNumber}/summary`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
}

export async function downloadAnalysisMarkdown(taskId: string): Promise<void> {
  const response = await fetch(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(taskId)}/report.md`, { headers: { Accept: 'text/markdown' } })
  if (!response.ok) throw new Error(await errorMessage(response))
  const blob = await response.blob()
  const disposition = response.headers.get('content-disposition') ?? ''
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `splunk-analysis-${taskId.slice(0, 8)}.md`
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url; anchor.download = filename; document.body.appendChild(anchor); anchor.click(); anchor.remove()
  URL.revokeObjectURL(url)
}

export async function getSummarySnapshot(id: string): Promise<SummarySnapshot> {
  return (await json<{ snapshot: SummarySnapshot }>(`${analysisApiBase()}/summary-snapshots/${encodeURIComponent(id)}`)).snapshot
}

export async function setPhase2AutoRun(enabled: boolean): Promise<Phase2AutoRunnerStatus> {
  return (await json<{ runner: Phase2AutoRunnerStatus }>(`${analysisApiBase()}/settings/phase2-auto-run`, { method: 'PATCH', body: JSON.stringify({ enabled }) })).runner
}

export async function cancelPhase2Task(id: string): Promise<ApiTask> {
  return (await json<{ task: ApiTask }>(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' })).task
}

export async function retryPhase2Task(id: string): Promise<{ task: ApiTask; source: ApiTask; created: boolean; runner: Phase2AutoRunnerStatus; collector?: CodexCollectorStatus; connectionWarning?: string }> {
  return json(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(id)}/retry`, { method: 'POST', body: '{}' })
}

export async function retryPhase3Summary(id: string): Promise<{ task: ApiTask; source: ApiTask; created: boolean; runner: Phase2AutoRunnerStatus; collector?: CodexCollectorStatus; connectionWarning?: string }> {
  return json(`${analysisApiBase()}/analysis-tasks/${encodeURIComponent(id)}/retry-summary`, { method: 'POST', body: '{}' })
}
