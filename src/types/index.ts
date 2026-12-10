export type PageId = 'overview' | 'tasks' | 'analysis' | 'history'

export type TaskStatus = 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'queued'
export type AnalysisPhase = 1 | 2 | 3
export type RecommendationLevel = 'high' | 'medium' | 'low'
export type AnalysisTaskKind = 'initial' | 'detail_round' | 'final_summary'
export type InvestigationCycleStatus = 'active' | 'held' | 'closed' | 'summarizing' | 'summarized'

export interface PhaseSelectionCondition {
  field: string
  operator: 'eq' | 'neq' | 'contains' | 'prefix' | 'exists' | 'gt' | 'gte' | 'lt' | 'lte'
  value?: string
}

export interface PhaseItem {
  id: string
  taskId: string
  title: string
  overview: string
  eventCount?: number
  evidence: string[]
  evidenceRefs: Array<{ resultId: number; relationship: 'direct' | 'supporting'; note?: string; verificationGroup?: string; requiredForConclusion?: boolean; effect?: 'supports' | 'contradicts' | 'limits' }>
  recommendation: RecommendationLevel
  recommendationReason: string
  selector?: { conditions: PhaseSelectionCondition[] }
  facts: string[]
  inferences: string[]
  unverified: string[]
  details: Record<string, string | string[]>
  candidate?: {
    sourceIps: string[]; destinationIps: string[]; startTime?: string; endTime?: string; uris: string[]; httpMethods: string[]; ports: number[]; sourcetypes: string[]; detectionReason: string; confidence: RecommendationLevel; confidenceReason: string; additionalInformation: string[]
  }
  resultIds: number[]
  selectedAt?: string
  investigationStatus: 'unselected' | InvestigationCycleStatus
  createdAt: string
}

export interface AnalysisRound {
  id: string; cycleId: string; roundNumber: number; taskId: string; purpose: string; direction: string; selectedSuggestionIds: string[]; newFindings: string[]; findings: string[]; hypotheses: string[]; contradictions: string[]; resolvedQuestions: string[]; unresolved: string[]; recommendedNext: string[]; suggestions: InvestigationSuggestion[]; createdAt: string
}

export interface InvestigationSuggestion {
  id: string; title: string; purpose: string; reason: string; expectedOutcome: string; relatedFindingTitles: string[]; resultIds: number[]; priority: RecommendationLevel; logAvailability: 'available' | 'unconfirmed' | 'unavailable'
}

export interface InvestigationDecision {
  id: number; cycleId: string; action: 'continue' | 'hold' | 'resume' | 'finish' | 'request_summary'; taskId?: string; createdAt: string
}

export interface InvestigationCycle {
  parentCycleId?: string
  forkTaskId?: string
  forkThroughRound?: number
  id: string; rootTaskId: string; candidateId: string; status: InvestigationCycleStatus; currentRound: number; selectedAt: string; updatedAt: string; endedAt?: string; decisionAt?: string; summaryTaskId?: string; rounds?: AnalysisRound[]; decisions?: InvestigationDecision[]
}

export interface SummarySnapshot {
  id: string; rootTaskId: string; cycleIds: string[]; payload: unknown; fingerprint: string; createdAt: string
}

export type FailureStage =
  | 'prerequisite'
  | 'sdk_startup'
  | 'mcp_initialization'
  | 'mcp_authentication'
  | 'mcp_tls'
  | 'mcp_permission'
  | 'mcp_timeout'
  | 'mcp_tool'
  | 'no_mcp_call'
  | 'no_splunk_call'
  | 'no_search_result'
  | 'event_stream'

export type BackendConnectionStatus = 'checking' | 'online' | 'offline'

export type CodexConnectionStatus = 'verified' | 'unverified'

export type SplunkConnectionStatus = 'unavailable' | 'unverified' | 'connected'

export interface CodexCollectorStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'listening' | 'connected' | 'error'
  clients: number
  lastError?: string
  lastEventAt?: string
  splunkMcp?: 'unknown' | 'starting' | 'ready' | 'failed' | 'cancelled'
  splunkMcpError?: string
}

export interface Phase2AutoRunnerStatus {
  enabled: boolean
  state: 'disabled' | 'idle' | 'connecting' | 'running' | 'retry_wait' | 'error'
  currentTaskId?: string
  currentPhase?: AnalysisPhase
  attempt?: number
  lastError?: string
  nextRetryAt?: string
}

export type Severity = 'critical' | 'high' | 'medium' | 'low'

export type InvestigationStatus = 'unreviewed' | 'investigating' | 'action-required' | 'resolved'

export type AttackVerdict = 'confirmed' | 'suspicious' | 'not-confirmed'

export interface TaskEvent {
  id: string
  time: string
  type: 'system' | 'tool' | 'analysis' | 'error'
  title: string
  detail: string
  eventType?: string
  mcpServer?: string
  mcpTool?: string
  mcpStatus?: 'in_progress' | 'completed' | 'failed'
  mcpCallId?: string
  mcpStartedAt?: string
  mcpCompletedAt?: string
  mcpArguments?: unknown
  spl?: string
  mcpResult?: unknown
  mcpError?: string
  failureStage?: FailureStage
}

export interface McpCallDiagnostic {
  id: string
  server: string
  tool: string
  status: 'in_progress' | 'completed' | 'failed'
  startedAt: string
  completedAt?: string
  arguments: unknown
  spl?: string
  earliestTime?: string
  latestTime?: string
  result?: unknown
  error?: string
  failureStage?: FailureStage
}

export interface SplunkSearchData {
  tool: string
  spl: string
  earliestTime?: string
  latestTime?: string
  result: unknown
}

export interface ManagedAnalysisResult {
  id: string
  mcpTool: string
  spl: string
  earliestTime?: string
  latestTime?: string
  result: unknown
  evidence: string
  summary?: string
  createdAt: string
}

export interface SplunkSearchExecution {
  id: string
  splNumber: string
  taskId: string
  sequence: number
  status: 'in_progress' | 'completed' | 'failed'
  mcpTool: 'splunk_run_query'
  spl?: string
  index?: string
  earliestTime?: string
  latestTime?: string
  timeRangeFormat?: string
  timeZone?: string
  resultCount?: number
  resultId?: number
  eventId?: number
  error?: string
  masked: boolean
  createdAt: string
}

export interface AnalysisTask {
  id: string
  instruction: string
  description?: string
  index: string
  period: string
  status: TaskStatus
  progress?: number
  createdAt: string
  updatedAt?: string
  source?: 'codex_cli' | 'vscode' | 'manual' | 'dashboard'
  completedAt?: string
  cancelRequestedAt?: string
  cancelledAt?: string
  findings: number
  duration?: string
  events: TaskEvent[]
  isLocalMock?: boolean
  isLive?: boolean
  finalResponse?: string
  error?: string
  codexThreadId?: string
  codexSessionId?: string
  codexTurnId?: string
  activeMcpTool?: string
  lastMcpTool?: string
  splunkSearch?: SplunkSearchData
  results?: ManagedAnalysisResult[]
  mcpCalls?: McpCallDiagnostic[]
  failureStage?: FailureStage
  phase?: AnalysisPhase
  taskKind?: AnalysisTaskKind
  parentTaskId?: string
  rootTaskId?: string
  cycleId?: string
  roundNumber?: number
  snapshotId?: string
  summaryReferences?: { roundTaskIds: string[] }
  inheritedSelection?: unknown
  phaseSummary?: string
  phaseFacts?: string[]
  phaseInferences?: string[]
  phaseUnverified?: string[]
  phaseItems?: PhaseItem[]
  phaseItemTotal?: number
  dispatchMode?: 'auto' | 'manual'
  dispatchAttempts?: number
  dispatchNextAttemptAt?: string
  dispatchError?: string
  retryOfTaskId?: string
  retryRootTaskId?: string
  retryTargetTaskId?: string
  retryAttempt?: number
  retryCount?: number
  searches?: SplunkSearchExecution[]
}

export interface AttackCandidate {
  id: string
  technique: 'SQL Injection' | 'Cross-Site Scripting' | 'Path Traversal' | 'Command Injection' | 'Brute Force'
  sourceIp: string
  httpStatus: number
  timestamp: string
  endpoint: string
  method: 'GET' | 'POST'
  severity: Severity
  verdict: AttackVerdict
  investigationStatus: InvestigationStatus
  payload: string
  spl: string
  evidence: string[]
  decision: string
}

export interface HistoryItem {
  id: string
  analyzedAt: string
  instruction: string
  spl: string
  result: string
  findings: number
  status: InvestigationStatus
  duration: string
}

export interface TimeSeriesPoint {
  time: string
  candidates: number
  confirmed: number
}

export interface TechniqueStat {
  name: string
  count: number
  color: string
}

export interface DashboardData {
  tasks: AnalysisTask[]
  cycles: InvestigationCycle[]
  attacks: AttackCandidate[]
  history: HistoryItem[]
  attackTimeline: TimeSeriesPoint[]
  techniqueStats: TechniqueStat[]
}
