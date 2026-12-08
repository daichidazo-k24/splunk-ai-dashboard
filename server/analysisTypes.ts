export const TASK_STATUSES = ['queued', 'running', 'cancelling', 'completed', 'failed', 'cancelled'] as const
export type AnalysisTaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_SOURCES = ['codex_cli', 'vscode', 'manual', 'dashboard'] as const
export type AnalysisTaskSource = (typeof TASK_SOURCES)[number]

export const ANALYSIS_PHASES = [1, 2, 3] as const
export type AnalysisPhase = (typeof ANALYSIS_PHASES)[number]
export const RECOMMENDATION_LEVELS = ['high', 'medium', 'low'] as const
export type RecommendationLevel = (typeof RECOMMENDATION_LEVELS)[number]
export const TASK_KINDS = ['initial', 'detail_round', 'final_summary'] as const
export type AnalysisTaskKind = (typeof TASK_KINDS)[number]
export const CYCLE_STATUSES = ['active', 'held', 'closed', 'summarizing', 'summarized'] as const
export type InvestigationCycleStatus = (typeof CYCLE_STATUSES)[number]
export const DECISION_ACTIONS = ['continue', 'hold', 'resume', 'finish', 'request_summary'] as const
export type InvestigationDecisionAction = (typeof DECISION_ACTIONS)[number]

export interface SelectionCondition {
  field: string
  operator: 'eq' | 'neq' | 'contains' | 'prefix' | 'exists' | 'gt' | 'gte' | 'lt' | 'lte'
  value?: string
}

export interface PhaseSelector { conditions: SelectionCondition[] }

export interface CandidateMetadata {
  sourceIps: string[]
  destinationIps: string[]
  startTime?: string
  endTime?: string
  uris: string[]
  httpMethods: string[]
  ports: number[]
  sourcetypes: string[]
  detectionReason: string
  confidence: RecommendationLevel
  confidenceReason: string
  additionalInformation: string[]
}

export interface RoundAnalysis {
  purpose: string
  direction?: string
  newFindings?: string[]
  findings: string[]
  hypotheses: string[]
  contradictions: string[]
  resolvedQuestions?: string[]
  unresolved: string[]
  recommendedNext: string[]
  suggestions?: InvestigationSuggestion[]
}

export type EvidenceRelationship = 'direct' | 'supporting'

export interface FindingEvidenceReference {
  resultId: number
  relationship: EvidenceRelationship
  note?: string
  verificationGroup?: string
  requiredForConclusion?: boolean
  effect?: 'supports' | 'contradicts' | 'limits'
}

export interface InvestigationSuggestion {
  id: string
  title: string
  purpose: string
  reason: string
  expectedOutcome: string
  relatedFindingTitles: string[]
  resultIds: number[]
  priority: RecommendationLevel
  logAvailability: 'available' | 'unconfirmed' | 'unavailable'
}

export interface SummaryReferences {
  snapshotId: string
  candidateIds: string[]
  roundTaskIds: string[]
  resultIds: number[]
}

export interface PhaseItemRecord {
  id: string
  taskId: string
  title: string
  overview: string
  eventCount?: number
  evidence: string[]
  recommendation: RecommendationLevel
  recommendationReason: string
  selector?: PhaseSelector
  facts: string[]
  inferences: string[]
  unverified: string[]
  details: Record<string, string | string[]>
  candidate?: CandidateMetadata
  evidenceRefs: FindingEvidenceReference[]
  resultIds: number[]
  selectedAt?: string
  investigationStatus: 'unselected' | InvestigationCycleStatus
  createdAt: string
}

export interface PhaseOutput {
  phase: AnalysisPhase
  summary: string
  facts: string[]
  inferences: string[]
  unverified: string[]
  items: Array<Omit<PhaseItemRecord, 'id' | 'taskId' | 'createdAt' | 'resultIds' | 'selectedAt' | 'investigationStatus' | 'evidenceRefs'> & { evidenceRefs?: FindingEvidenceReference[] }>
  round?: RoundAnalysis
  summaryReferences?: SummaryReferences
}

export interface AnalysisTaskRecord {
  id: string
  title: string
  description?: string
  index: string
  period: string
  source: AnalysisTaskSource
  status: AnalysisTaskStatus
  error?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  sessionId?: string
  threadId?: string
  turnId?: string
  finalAnswer?: string
  phase: AnalysisPhase
  taskKind: AnalysisTaskKind
  parentTaskId?: string
  rootTaskId?: string
  cycleId?: string
  roundNumber?: number
  snapshotId?: string
  summaryReferences?: SummaryReferences
  inheritedSelection?: unknown
  phaseSummary?: string
  phaseFacts: string[]
  phaseInferences: string[]
  phaseUnverified: string[]
  codexPrompt?: string
  dispatchMode?: 'auto' | 'manual'
  dispatchAttempts: number
  dispatchNextAttemptAt?: string
  dispatchError?: string
  retryOfTaskId?: string
  retryRootTaskId?: string
  retryTargetTaskId?: string
  retryAttempt: number
  retryCount: number
  eventCount: number
  resultCount: number
  phaseItemCount: number
  lastMcpTool?: string
  lastSpl?: string
}

export interface SplunkSearchExecutionRecord {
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

export interface AnalysisEventRecord {
  id: number
  taskId: string
  type: string
  title: string
  detail: string
  mcpServer?: string
  mcpTool?: string
  status?: string
  metadata?: unknown
  externalEventId?: string
  turnId?: string
  itemId?: string
  method?: string
  createdAt: string
}

export interface AnalysisResultRecord {
  id: number
  taskId: string
  mcpTool: string
  spl: string
  earliestTime?: string
  latestTime?: string
  result: unknown
  evidence: string
  summary?: string
  sourceItemId?: string
  createdAt: string
}

export interface CreateTaskInput {
  title: string
  description?: string
  index: string
  period: string
  source: AnalysisTaskSource
}

export interface UpdateTaskInput {
  title?: string
  description?: string | null
  index?: string
  period?: string
  source?: AnalysisTaskSource
  status?: AnalysisTaskStatus
  error?: string | null
  startedAt?: string | null
  completedAt?: string | null
}

export interface CreateEventInput {
  type: string
  title: string
  detail: string
  mcpServer?: string
  mcpTool?: string
  status?: string
  metadata?: unknown
  externalEventId?: string
  turnId?: string
  itemId?: string
  method?: string
  createdAt?: string
}

export interface CreateResultInput {
  mcpTool: string
  spl: string
  earliestTime?: string
  latestTime?: string
  result: unknown
  evidence: string
  summary?: string
  sourceItemId?: string
  createdAt?: string
}

export interface CreateCodexTaskInput {
  sessionId: string
  threadId: string
  turnId: string
  title: string
  description?: string
  index: string
  period: string
  startedAt?: string
}

export interface CreatePhaseChildInput {
  id?: string
  parentTaskId: string
  rootTaskId: string
  phase: AnalysisPhase
  title: string
  description: string
  index: string
  period: string
  inheritedSelection: unknown
  codexPrompt: string
  taskKind?: AnalysisTaskKind
  cycleId?: string
  roundNumber?: number
  snapshotId?: string
}

export interface InvestigationCycleRecord {
  parentCycleId?: string
  forkTaskId?: string
  forkThroughRound?: number
  id: string
  rootTaskId: string
  candidateId: string
  status: InvestigationCycleStatus
  currentRound: number
  selectedAt: string
  updatedAt: string
  endedAt?: string
  decisionAt?: string
  summaryTaskId?: string
}

export interface AnalysisRoundRecord {
  id: string
  cycleId: string
  roundNumber: number
  taskId: string
  purpose: string
  direction: string
  selectedSuggestionIds: string[]
  newFindings: string[]
  findings: string[]
  hypotheses: string[]
  contradictions: string[]
  resolvedQuestions: string[]
  unresolved: string[]
  recommendedNext: string[]
  suggestions: InvestigationSuggestion[]
  createdAt: string
}

export interface InvestigationDecisionRecord {
  id: number
  cycleId: string
  action: InvestigationDecisionAction
  taskId?: string
  createdAt: string
}

export interface SummarySnapshotRecord {
  id: string
  rootTaskId: string
  cycleIds: string[]
  payload: unknown
  fingerprint: string
  createdAt: string
}

export interface CompletionValidation {
  valid: boolean
  error?: string
  basis?: 'verified_splunk_search' | 'verified_summary_snapshot'
  code?: 'evidence_reference_mismatch' | 'suggestion_reference_mismatch' | 'search_prerequisite' | 'summary_snapshot' | 'structured_result_missing' | 'structured_result_conflict'
}
