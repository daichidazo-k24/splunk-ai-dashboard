import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { AnalysisEventRecord, AnalysisPhase, AnalysisResultRecord, AnalysisRoundRecord, AnalysisTaskRecord, CompletionValidation, CreateCodexTaskInput, CreateEventInput, CreatePhaseChildInput, CreateResultInput, CreateTaskInput, InvestigationCycleRecord, InvestigationCycleStatus, InvestigationDecisionAction, InvestigationDecisionRecord, PhaseItemRecord, PhaseOutput, SplunkSearchExecutionRecord, SummaryReferences, SummarySnapshotRecord, UpdateTaskInput } from './analysisTypes.js'
import { PHASE2_RETRY_RESULT_CONTRACT } from './phaseWorkflow.js'
import type { ProjectDefinition } from '../shared/projects.js'

interface DatabaseOptions { maxBytes?: number; project?: boolean }

interface TaskRow {
  id: string; title: string; description: string | null; index_name: string; period: string; source: AnalysisTaskRecord['source']; status: AnalysisTaskRecord['status']; error: string | null; created_at: string; updated_at: string; started_at: string | null; completed_at: string | null; session_id: string | null; thread_id: string | null; turn_id: string | null; final_answer: string | null; phase: number; task_kind: AnalysisTaskRecord['taskKind']; parent_task_id: string | null; root_task_id: string | null; cycle_id: string | null; round_number: number | null; snapshot_id: string | null; summary_references_json: string | null; inherited_selection_json: string | null; phase_summary: string | null; phase_facts_json: string | null; phase_inferences_json: string | null; phase_unverified_json: string | null; codex_prompt: string | null; dispatch_owner: string | null; dispatch_lease_until: string | null; dispatch_attempts: number; dispatch_next_attempt_at: string | null; dispatch_error: string | null; dispatch_mode: string | null; retry_of_task_id: string | null; retry_root_task_id: string | null; retry_attempt: number; retry_target_task_id: string | null; retry_count: number; event_count: number; result_count: number; phase_item_count: number; last_mcp_tool: string | null; last_spl: string | null
}

interface EventRow { id: number; task_id: string; type: string; title: string; detail: string; mcp_server: string | null; mcp_tool: string | null; status: string | null; metadata_json: string | null; external_event_id: string | null; turn_id: string | null; item_id: string | null; method: string | null; created_at: string }
interface ResultRow { id: number; task_id: string; mcp_tool: string; spl: string; earliest_time: string | null; latest_time: string | null; result_json: string; evidence: string; summary: string | null; source_item_id: string | null; created_at: string }
interface PhaseItemRow { id: string; task_id: string; title: string; overview: string; event_count: number | null; evidence_json: string; evidence_refs_json: string | null; recommendation: PhaseItemRecord['recommendation']; recommendation_reason: string; selector_json: string | null; facts_json: string; inferences_json: string; unverified_json: string; details_json: string; candidate_json: string | null; result_ids_json: string | null; selected_at: string | null; created_at: string; cycle_status: InvestigationCycleStatus | null }
interface CycleRow { id: string; root_task_id: string; candidate_id: string; status: InvestigationCycleStatus; current_round: number; selected_at: string; updated_at: string; ended_at: string | null; decision_at: string | null; summary_task_id: string | null; parent_cycle_id?: string; fork_task_id?: string; fork_through_round?: number }
interface RoundRow { id: string; cycle_id: string; round_number: number; task_id: string; purpose: string; direction: string | null; selected_suggestion_ids_json: string | null; new_findings_json: string | null; findings_json: string; hypotheses_json: string; contradictions_json: string; resolved_questions_json: string | null; unresolved_json: string; recommended_next_json: string; suggestions_json: string | null; created_at: string }
interface DecisionRow { id: number; cycle_id: string; action: InvestigationDecisionAction; task_id: string | null; created_at: string }
interface SnapshotRow { id: string; root_task_id: string; cycle_ids_json: string; payload_json: string; fingerprint: string; created_at: string }

function optional(value: string | null): string | undefined { return value ?? undefined }
function jsonValue<T>(value: string | null, fallback: T): T { if (!value) return fallback; try { return JSON.parse(value) as T } catch { return fallback } }
function objectValue(value: unknown): Record<string, unknown> | undefined { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined }
function roundDirection(task: AnalysisTaskRecord, round: NonNullable<PhaseOutput['round']>): string {
  const saved = task.roundNumber === 1 ? objectValue(task.inheritedSelection)?.direction : undefined
  return typeof saved === 'string' ? saved : round.direction ?? round.purpose
}
function taskFromRow(row: TaskRow): AnalysisTaskRecord { return { id: row.id, title: row.title, description: optional(row.description), index: row.index_name, period: row.period, source: row.source, status: row.status, error: optional(row.error), createdAt: row.created_at, updatedAt: row.updated_at, startedAt: optional(row.started_at), completedAt: optional(row.completed_at), sessionId: optional(row.session_id), threadId: optional(row.thread_id), turnId: optional(row.turn_id), finalAnswer: optional(row.final_answer), phase: ([1, 2, 3].includes(row.phase) ? row.phase : 1) as AnalysisPhase, taskKind: row.task_kind ?? (row.phase === 2 ? 'detail_round' : row.phase === 3 ? 'final_summary' : 'initial'), parentTaskId: optional(row.parent_task_id), rootTaskId: optional(row.root_task_id), cycleId: optional(row.cycle_id), roundNumber: row.round_number ?? undefined, snapshotId: optional(row.snapshot_id), summaryReferences: jsonValue(row.summary_references_json, undefined), inheritedSelection: jsonValue(row.inherited_selection_json, undefined), phaseSummary: optional(row.phase_summary), phaseFacts: jsonValue<string[]>(row.phase_facts_json, []), phaseInferences: jsonValue<string[]>(row.phase_inferences_json, []), phaseUnverified: jsonValue<string[]>(row.phase_unverified_json, []), codexPrompt: optional(row.codex_prompt), dispatchMode: row.dispatch_mode === 'auto' || row.dispatch_mode === 'manual' ? row.dispatch_mode : undefined, dispatchAttempts: row.dispatch_attempts ?? 0, dispatchNextAttemptAt: optional(row.dispatch_next_attempt_at), dispatchError: optional(row.dispatch_error), retryOfTaskId: optional(row.retry_of_task_id), retryRootTaskId: optional(row.retry_root_task_id), retryTargetTaskId: optional(row.retry_target_task_id), retryAttempt: row.retry_attempt ?? 0, retryCount: row.retry_count ?? 0, eventCount: row.event_count, resultCount: row.result_count, phaseItemCount: row.phase_item_count, lastMcpTool: optional(row.last_mcp_tool), lastSpl: optional(row.last_spl) } }
function eventFromRow(row: EventRow): AnalysisEventRecord { return { id: row.id, taskId: row.task_id, type: row.type, title: row.title, detail: row.detail, mcpServer: optional(row.mcp_server), mcpTool: optional(row.mcp_tool), status: optional(row.status), metadata: row.metadata_json ? JSON.parse(row.metadata_json) : undefined, externalEventId: optional(row.external_event_id), turnId: optional(row.turn_id), itemId: optional(row.item_id), method: optional(row.method), createdAt: row.created_at } }
function resultFromRow(row: ResultRow): AnalysisResultRecord { return { id: row.id, taskId: row.task_id, mcpTool: row.mcp_tool, spl: row.spl, earliestTime: optional(row.earliest_time), latestTime: optional(row.latest_time), result: JSON.parse(row.result_json), evidence: row.evidence, summary: optional(row.summary), sourceItemId: optional(row.source_item_id), createdAt: row.created_at } }
function phaseItemFromRow(row: PhaseItemRow): PhaseItemRecord { return { id: row.id, taskId: row.task_id, title: row.title, overview: row.overview, eventCount: row.event_count ?? undefined, evidence: jsonValue<string[]>(row.evidence_json, []), evidenceRefs: jsonValue(row.evidence_refs_json, []), recommendation: row.recommendation, recommendationReason: row.recommendation_reason, selector: jsonValue(row.selector_json, undefined), facts: jsonValue<string[]>(row.facts_json, []), inferences: jsonValue<string[]>(row.inferences_json, []), unverified: jsonValue<string[]>(row.unverified_json, []), details: jsonValue(row.details_json, {}), candidate: jsonValue(row.candidate_json, undefined), resultIds: jsonValue<number[]>(row.result_ids_json, []), selectedAt: optional(row.selected_at), investigationStatus: row.cycle_status ?? 'unselected', createdAt: row.created_at } }
function cycleFromRow(row: CycleRow): InvestigationCycleRecord { return { id: row.id, rootTaskId: row.root_task_id, candidateId: row.candidate_id, status: row.status, currentRound: row.current_round, selectedAt: row.selected_at, updatedAt: row.updated_at, endedAt: optional(row.ended_at), decisionAt: optional(row.decision_at), summaryTaskId: optional(row.summary_task_id), parentCycleId: row.parent_cycle_id ?? undefined, forkTaskId: row.fork_task_id ?? undefined, forkThroughRound: row.fork_through_round ?? undefined } }
function roundFromRow(row: RoundRow): AnalysisRoundRecord { return { id: row.id, cycleId: row.cycle_id, roundNumber: row.round_number, taskId: row.task_id, purpose: row.purpose, direction: row.direction ?? row.purpose, selectedSuggestionIds: jsonValue(row.selected_suggestion_ids_json, []), newFindings: jsonValue(row.new_findings_json, jsonValue(row.findings_json, [])), findings: jsonValue(row.findings_json, []), hypotheses: jsonValue(row.hypotheses_json, []), contradictions: jsonValue(row.contradictions_json, []), resolvedQuestions: jsonValue(row.resolved_questions_json, []), unresolved: jsonValue(row.unresolved_json, []), recommendedNext: jsonValue(row.recommended_next_json, []), suggestions: jsonValue(row.suggestions_json, []), createdAt: row.created_at } }
function decisionFromRow(row: DecisionRow): InvestigationDecisionRecord { return { id: row.id, cycleId: row.cycle_id, action: row.action, taskId: optional(row.task_id), createdAt: row.created_at } }
function snapshotFromRow(row: SnapshotRow): SummarySnapshotRecord { return { id: row.id, rootTaskId: row.root_task_id, cycleIds: jsonValue(row.cycle_ids_json, []), payload: jsonValue(row.payload_json, {}), fingerprint: row.fingerprint, createdAt: row.created_at } }

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, stableValue(child)]))
  }
  return value
}

function stableJson(value: unknown): string { return JSON.stringify(stableValue(value)) }

function comparablePhaseItem(item: PhaseOutput['items'][number] | PhaseItemRecord) {
  return {
    title: item.title, overview: item.overview, eventCount: item.eventCount,
    evidence: item.evidence, recommendation: item.recommendation, recommendationReason: item.recommendationReason,
    selector: item.selector, facts: item.facts, inferences: item.inferences, unverified: item.unverified,
    details: item.details, candidate: item.candidate,
    evidenceRefs: item.evidenceRefs ?? [],
  }
}

function splIndex(spl: string | undefined): string | undefined {
  if (!spl) return undefined
  return /\bindex\s*=\s*["']?([A-Za-z0-9_][A-Za-z0-9_.-]*)/i.exec(spl)?.[1]
}

function storedResultCount(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length
  const object = objectValue(value)
  if (Array.isArray(object?.rows)) return object.rows.length
  if (Array.isArray(object?.results)) return object.results.length
  return undefined
}

function timeDescription(earliest?: string, latest?: string): { timeRangeFormat?: string; timeZone?: string } {
  const values = [earliest, latest].filter((value): value is string => Boolean(value))
  if (values.length === 0) return {}
  if (values.every((value) => /^(?:now|[-+]\d+[smhdwmony])(?:@\w+)?$/i.test(value))) return { timeRangeFormat: 'Splunk relative time expression' }
  if (values.every((value) => /^\d+(?:\.\d+)?$/.test(value))) return { timeRangeFormat: 'Unix epoch' }
  if (values.every((value) => /^\d{4}-\d{2}-\d{2}T/.test(value))) {
    const zones = values.map((value) => /Z$/i.test(value) ? 'UTC' : /([+-]\d{2}:?\d{2})$/.exec(value)?.[1]).filter((value): value is string => Boolean(value))
    return { timeRangeFormat: 'ISO 8601', ...(zones.length === values.length && new Set(zones).size === 1 ? { timeZone: zones[0] } : {}) }
  }
  return { timeRangeFormat: 'Splunk time expression' }
}

function maskedText(value: string | undefined): boolean { return Boolean(value && /\[(?:REDACTED|MASKED)\]/i.test(value)) }

const TASK_SELECT = `SELECT t.*,
  (SELECT child.id FROM analysis_tasks child WHERE child.retry_of_task_id=t.id ORDER BY child.created_at,child.id LIMIT 1) retry_target_task_id,
  (SELECT COUNT(*) FROM analysis_tasks retry WHERE retry.retry_root_task_id=COALESCE(t.retry_root_task_id,t.id)) retry_count,
  (SELECT COUNT(*) FROM analysis_events e WHERE e.task_id=t.id) event_count,
  (SELECT COUNT(*) FROM analysis_results r WHERE r.task_id=t.id) result_count,
  (SELECT COUNT(*) FROM phase_items p WHERE p.task_id=t.id) phase_item_count,
  (SELECT r.mcp_tool FROM analysis_results r WHERE r.task_id=t.id ORDER BY r.id DESC LIMIT 1) last_mcp_tool,
  (SELECT r.spl FROM analysis_results r WHERE r.task_id=t.id ORDER BY r.id DESC LIMIT 1) last_spl
  FROM analysis_tasks t`

export class AnalysisDatabase {
  private readonly db: DatabaseSync
  private readonly maxBytes: number

  constructor(readonly filename: string, options: DatabaseOptions = {}) {
    this.maxBytes = options.maxBytes ?? 100 * 1024 * 1024
    fs.mkdirSync(path.dirname(filename), { recursive: true })
    this.db = new DatabaseSync(filename)
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS analysis_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, index_name TEXT NOT NULL, period TEXT NOT NULL,
        source TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        started_at TEXT, completed_at TEXT
      );
      CREATE TABLE IF NOT EXISTS analysis_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
        type TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, mcp_server TEXT, mcp_tool TEXT, status TEXT,
        metadata_json TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analysis_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
        mcp_tool TEXT NOT NULL, spl TEXT NOT NULL, earliest_time TEXT, latest_time TEXT, result_json TEXT NOT NULL,
        evidence TEXT NOT NULL, summary TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS phase_items (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES analysis_tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL, overview TEXT NOT NULL, event_count INTEGER, evidence_json TEXT NOT NULL,
        recommendation TEXT NOT NULL, recommendation_reason TEXT NOT NULL, selector_json TEXT,
        facts_json TEXT NOT NULL, inferences_json TEXT NOT NULL, unverified_json TEXT NOT NULL,
        details_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_updated ON analysis_tasks(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_events_task ON analysis_events(task_id, id);
      CREATE INDEX IF NOT EXISTS idx_results_task ON analysis_results(task_id, id);`)
    this.ensureColumn('analysis_tasks', 'session_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'thread_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'turn_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'final_answer', 'TEXT')
    this.ensureColumn('analysis_tasks', 'phase', 'INTEGER NOT NULL DEFAULT 1')
    this.ensureColumn('analysis_tasks', 'task_kind', "TEXT NOT NULL DEFAULT 'initial'")
    this.ensureColumn('analysis_tasks', 'parent_task_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'root_task_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'cycle_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'round_number', 'INTEGER')
    this.ensureColumn('analysis_tasks', 'snapshot_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'summary_references_json', 'TEXT')
    this.ensureColumn('analysis_tasks', 'inherited_selection_json', 'TEXT')
    this.ensureColumn('analysis_tasks', 'phase_summary', 'TEXT')
    this.ensureColumn('analysis_tasks', 'phase_facts_json', 'TEXT')
    this.ensureColumn('analysis_tasks', 'phase_inferences_json', 'TEXT')
    this.ensureColumn('analysis_tasks', 'phase_unverified_json', 'TEXT')
    this.ensureColumn('analysis_tasks', 'codex_prompt', 'TEXT')
    this.ensureColumn('analysis_tasks', 'dispatch_owner', 'TEXT')
    this.ensureColumn('analysis_tasks', 'dispatch_lease_until', 'TEXT')
    this.ensureColumn('analysis_tasks', 'dispatch_attempts', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('analysis_tasks', 'dispatch_next_attempt_at', 'TEXT')
    this.ensureColumn('analysis_tasks', 'dispatch_error', 'TEXT')
    this.ensureColumn('analysis_tasks', 'dispatch_mode', 'TEXT')
    this.ensureColumn('analysis_tasks', 'retry_of_task_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'retry_root_task_id', 'TEXT')
    this.ensureColumn('analysis_tasks', 'retry_attempt', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('analysis_events', 'external_event_id', 'TEXT')
    this.ensureColumn('analysis_events', 'turn_id', 'TEXT')
    this.ensureColumn('analysis_events', 'item_id', 'TEXT')
    this.ensureColumn('analysis_events', 'method', 'TEXT')
    this.ensureColumn('analysis_results', 'source_item_id', 'TEXT')
    this.ensureColumn('phase_items', 'candidate_json', 'TEXT')
    this.ensureColumn('phase_items', 'evidence_refs_json', 'TEXT')
    this.ensureColumn('phase_items', 'result_ids_json', 'TEXT')
    this.ensureColumn('phase_items', 'selected_at', 'TEXT')
    this.db.exec(`UPDATE analysis_tasks SET task_kind=CASE phase WHEN 2 THEN 'detail_round' WHEN 3 THEN 'final_summary' ELSE 'initial' END WHERE task_kind='initial' AND phase IN (2,3);
      CREATE TABLE IF NOT EXISTS investigation_cycles (
        id TEXT PRIMARY KEY, root_task_id TEXT NOT NULL REFERENCES analysis_tasks(id), candidate_id TEXT NOT NULL REFERENCES phase_items(id),
        status TEXT NOT NULL, current_round INTEGER NOT NULL DEFAULT 0, selected_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        ended_at TEXT, decision_at TEXT, summary_task_id TEXT REFERENCES analysis_tasks(id), UNIQUE(root_task_id,candidate_id)
      );
      CREATE TABLE IF NOT EXISTS analysis_rounds (
        id TEXT PRIMARY KEY, cycle_id TEXT NOT NULL REFERENCES investigation_cycles(id), round_number INTEGER NOT NULL,
        task_id TEXT NOT NULL UNIQUE REFERENCES analysis_tasks(id), purpose TEXT NOT NULL, findings_json TEXT NOT NULL,
        hypotheses_json TEXT NOT NULL, contradictions_json TEXT NOT NULL, unresolved_json TEXT NOT NULL,
        recommended_next_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(cycle_id,round_number)
      );
      CREATE TABLE IF NOT EXISTS investigation_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, cycle_id TEXT NOT NULL REFERENCES investigation_cycles(id),
        action TEXT NOT NULL, task_id TEXT REFERENCES analysis_tasks(id), created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS summary_snapshots (
        id TEXT PRIMARY KEY, root_task_id TEXT NOT NULL REFERENCES analysis_tasks(id), cycle_ids_json TEXT NOT NULL,
        payload_json TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dashboard_settings (
        key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL
      );`)
    this.ensureColumn('analysis_rounds', 'direction', 'TEXT')
    this.ensureColumn('analysis_rounds', 'selected_suggestion_ids_json', 'TEXT')
    this.ensureColumn('analysis_rounds', 'new_findings_json', 'TEXT')
    this.ensureColumn('analysis_rounds', 'resolved_questions_json', 'TEXT')
    this.ensureColumn('analysis_rounds', 'suggestions_json', 'TEXT')
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_codex_turn ON analysis_tasks(thread_id, turn_id) WHERE thread_id IS NOT NULL AND turn_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_external ON analysis_events(external_event_id) WHERE external_event_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_results_source_item ON analysis_results(source_item_id) WHERE source_item_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_retry_source ON analysis_tasks(retry_of_task_id) WHERE retry_of_task_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tasks_phase_parent ON analysis_tasks(parent_task_id, phase, created_at);
      CREATE INDEX IF NOT EXISTS idx_phase_items_task ON phase_items(task_id, created_at, id);
      CREATE INDEX IF NOT EXISTS idx_cycles_root ON investigation_cycles(root_task_id,status,updated_at);
      CREATE INDEX IF NOT EXISTS idx_rounds_cycle ON analysis_rounds(cycle_id,round_number);
      CREATE INDEX IF NOT EXISTS idx_decisions_cycle ON investigation_decisions(cycle_id,id);`)
    if (options.project) this.enableProjectBranches()
  }

  private enableProjectBranches() {
    this.db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
    try {
      const columns = this.db.prepare('PRAGMA table_info(investigation_cycles)').all()
      if (!columns.some((column) => column.name === 'parent_cycle_id')) {
        this.db.exec(`
          CREATE TABLE investigation_cycles_new (
            id TEXT PRIMARY KEY, root_task_id TEXT NOT NULL REFERENCES analysis_tasks(id),
            candidate_id TEXT NOT NULL REFERENCES phase_items(id), status TEXT NOT NULL,
            current_round INTEGER NOT NULL DEFAULT 0, selected_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            ended_at TEXT, decision_at TEXT, summary_task_id TEXT REFERENCES analysis_tasks(id),
            parent_cycle_id TEXT REFERENCES investigation_cycles(id), fork_task_id TEXT REFERENCES analysis_tasks(id),
            fork_through_round INTEGER
          );
          INSERT INTO investigation_cycles_new (id,root_task_id,candidate_id,status,current_round,selected_at,updated_at,ended_at,decision_at,summary_task_id)
            SELECT id,root_task_id,candidate_id,status,current_round,selected_at,updated_at,ended_at,decision_at,summary_task_id FROM investigation_cycles;
          DROP TABLE investigation_cycles;
          ALTER TABLE investigation_cycles_new RENAME TO investigation_cycles;
          CREATE INDEX idx_cycles_root ON investigation_cycles(root_task_id,status,updated_at);
          CREATE UNIQUE INDEX idx_original_candidate_cycle ON investigation_cycles(root_task_id,candidate_id) WHERE parent_cycle_id IS NULL;
        `)
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    finally { this.db.exec('PRAGMA foreign_keys=ON') }
  }

  private ensureColumn(table: string, column: string, definition: string) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>
    if (!columns.some((item) => item.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }

  close() { this.db.close() }

  getProjectDefinition(): ProjectDefinition | undefined {
    const row = this.db.prepare("SELECT value_json FROM dashboard_settings WHERE key='project_definition'").get() as { value_json: string } | undefined
    return row ? jsonValue<ProjectDefinition | undefined>(row.value_json, undefined) : undefined
  }

  setProjectDefinition(definition: ProjectDefinition) {
    this.db.prepare(`INSERT INTO dashboard_settings (key,value_json,updated_at) VALUES ('project_definition',?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
      .run(JSON.stringify(definition), new Date().toISOString())
  }

  getProjectInitialTask(): AnalysisTaskRecord | undefined {
    const row = this.db.prepare(`${TASK_SELECT} WHERE t.phase=1
      ORDER BY EXISTS(SELECT 1 FROM investigation_cycles c WHERE c.root_task_id=t.id) DESC,
        (t.status='completed') DESC, t.created_at DESC LIMIT 1`).get() as TaskRow | undefined
    return row ? taskFromRow(row) : undefined
  }

  recordInterruptedProjectTasks() {
    const now = new Date().toISOString()
    const interruption = 'アプリ終了時に分析が中断されました。詳細分析はHistoryから手動で再実行できます。'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`UPDATE investigation_cycles SET status='closed',updated_at=? WHERE status='summarizing'
        AND summary_task_id IN (SELECT id FROM analysis_tasks WHERE source='dashboard' AND status IN ('queued','running','cancelling'))`).run(now)
      this.db.prepare(`UPDATE analysis_tasks SET status='failed',
        error=CASE WHEN status='queued' AND dispatch_next_attempt_at IS NULL THEN COALESCE(dispatch_error,?) ELSE ? END,
        completed_at=?,updated_at=?,dispatch_owner=NULL,
        dispatch_lease_until=NULL,dispatch_next_attempt_at=NULL WHERE source='dashboard' AND status IN ('queued','running','cancelling')`)
        .run(interruption, interruption, now, now)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  storageBytes(): number {
    return [this.filename, `${this.filename}-wal`, `${this.filename}-shm`].reduce((total, file) => total + (fs.existsSync(file) ? fs.statSync(file).size : 0), 0)
  }

  private assertCapacity(additionalBytes = 0) {
    if (this.storageBytes() + additionalBytes >= this.maxBytes) throw new Error('DATABASE_CAPACITY_EXCEEDED')
  }

  createTask(input: CreateTaskInput, queuedInitial?: { id: string; prompt: string; prohibitedOperations?: string; projectDefinition?: ProjectDefinition }): AnalysisTaskRecord {
    const restrictions = queuedInitial?.prohibitedOperations ? JSON.stringify({ prohibitedOperations: queuedInitial.prohibitedOperations }) : null
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)) + Buffer.byteLength(queuedInitial?.prompt ?? '') + Buffer.byteLength(restrictions ?? ''))
    const now = new Date().toISOString()
    const id = queuedInitial?.id ?? randomUUID()
    const insert = () => this.db.prepare('INSERT INTO analysis_tasks (id,title,description,index_name,period,source,status,created_at,updated_at,codex_prompt,inherited_selection_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.title, input.description ?? null, input.index, input.period, input.source, 'queued', now, now, queuedInitial?.prompt ?? null, restrictions)
    if (queuedInitial?.projectDefinition) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        if (this.getProjectInitialTask()) throw new Error('このプロジェクトには初期分析があります。')
        insert()
        this.setProjectDefinition(queuedInitial.projectDefinition)
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
    } else insert()
    return this.getTask(id)!
  }

  createPhaseChild(input: CreatePhaseChildInput): AnalysisTaskRecord {
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)))
    const now = new Date().toISOString()
    const id = input.id ?? randomUUID()
    this.db.prepare(`INSERT INTO analysis_tasks
      (id,title,description,index_name,period,source,status,created_at,updated_at,phase,task_kind,parent_task_id,root_task_id,cycle_id,round_number,snapshot_id,inherited_selection_json,codex_prompt)
      VALUES (?,?,?,?,?,'dashboard','queued',?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, input.title, input.description, input.index, input.period, now, now, input.phase, input.taskKind ?? (input.phase === 2 ? 'detail_round' : input.phase === 3 ? 'final_summary' : 'initial'), input.parentTaskId, input.rootTaskId, input.cycleId ?? null, input.roundNumber ?? null, input.snapshotId ?? null, JSON.stringify(input.inheritedSelection), input.codexPrompt)
    return this.getTask(id)!
  }

  createPhase2Retry(sourceTaskId: string): { task: AnalysisTaskRecord; created: boolean } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const source = this.getTask(sourceTaskId)
      if (!source || source.phase !== 2 || source.taskKind !== 'detail_round') throw new Error('RETRY_SOURCE_NOT_FOUND')
      if (source.status !== 'failed') throw new Error('RETRY_SOURCE_NOT_FAILED')
      if (!source.cycleId || !source.roundNumber || !source.codexPrompt) throw new Error('RETRY_SOURCE_INVALID')
      const existingRow = this.db.prepare('SELECT id FROM analysis_tasks WHERE retry_of_task_id=?').get(source.id) as { id: string } | undefined
      if (existingRow) { this.db.exec('COMMIT'); return { task: this.getTask(existingRow.id)!, created: false } }
      const round = this.db.prepare('SELECT task_id FROM analysis_rounds WHERE cycle_id=? AND round_number=?').get(source.cycleId, source.roundNumber) as { task_id: string } | undefined
      if (!round || round.task_id !== source.id) throw new Error('RETRY_ROUND_MISMATCH')
      const cycle = this.getCycle(source.cycleId)
      if (!cycle || !['active', 'held'].includes(cycle.status)) throw new Error('RETRY_CYCLE_CLOSED')
      if (this.hasActiveRound(source.cycleId)) throw new Error('ACTIVE_ROUND_EXISTS')
      const id = randomUUID()
      const marker = `[dashboard-phase-task:${source.id}]`
      if (!source.codexPrompt.includes(marker)) throw new Error('RETRY_PROMPT_INVALID')
      const attempt = source.retryAttempt + 1
      const now = new Date().toISOString()
      const prompt = `${source.codexPrompt.replace(marker, `[dashboard-phase-task:${id}]`)}\n${PHASE2_RETRY_RESULT_CONTRACT}`
      this.assertCapacity(Buffer.byteLength(prompt) + Buffer.byteLength(JSON.stringify(source.inheritedSelection)))
      this.db.prepare(`INSERT INTO analysis_tasks
        (id,title,description,index_name,period,source,status,created_at,updated_at,phase,task_kind,parent_task_id,root_task_id,cycle_id,round_number,inherited_selection_json,codex_prompt,retry_of_task_id,retry_root_task_id,retry_attempt)
        VALUES (?,?,?,?,?,'dashboard','queued',?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, `${source.title}（再実行 ${attempt}）`.slice(0, 200), source.description ?? '失敗したPhase 2実行の再試行です。', source.index, source.period, now, now, 2, 'detail_round', source.parentTaskId ?? source.rootTaskId ?? source.id, source.rootTaskId ?? source.id, source.cycleId, source.roundNumber, JSON.stringify(source.inheritedSelection), prompt, source.id, source.retryRootTaskId ?? source.id, attempt)
      const changed = this.db.prepare("UPDATE analysis_rounds SET task_id=?,new_findings_json='[]',findings_json='[]',hypotheses_json='[]',contradictions_json='[]',resolved_questions_json='[]',unresolved_json='[]',recommended_next_json='[]',suggestions_json='[]' WHERE cycle_id=? AND round_number=? AND task_id=?").run(id, source.cycleId, source.roundNumber, source.id)
      if (changed.changes !== 1) throw new Error('RETRY_ROUND_MISMATCH')
      this.db.prepare("UPDATE investigation_cycles SET status='active',decision_at=?,updated_at=? WHERE id=?").run(now, now, source.cycleId)
      this.db.prepare(`INSERT INTO analysis_events (task_id,type,title,detail,status,method,created_at) VALUES (?,'retry_created','Phase 2再実行タスクを作成',?,'completed','dashboard/retry',?)`)
        .run(id, `再実行元タスク: ${source.id}\n元の状態: failed\n失敗理由: ${source.error ?? '未取得'}`, now)
      this.db.exec('COMMIT')
      return { task: this.getTask(id)!, created: true }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  createPhase3Retry(sourceTaskId: string, resultContract: string, makePrompt?: (root: AnalysisTaskRecord, snapshot: SummarySnapshotRecord, id: string) => string): { task: AnalysisTaskRecord; created: boolean } {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const source = this.getTask(sourceTaskId)
      if (!source || source.phase !== 3 || source.taskKind !== 'final_summary') throw new Error('SUMMARY_RETRY_SOURCE_NOT_FOUND')
      if (source.status !== 'failed') throw new Error('SUMMARY_RETRY_SOURCE_NOT_FAILED')
      const selection = objectValue(source.inheritedSelection)
      if (!source.rootTaskId || !source.snapshotId || !source.codexPrompt || selection?.scope === 'round_checkpoint') throw new Error('SUMMARY_RETRY_SOURCE_INVALID')
      const snapshot = this.getSummarySnapshot(source.snapshotId)
      if (!snapshot || snapshot.rootTaskId !== source.rootTaskId) throw new Error('SUMMARY_RETRY_SNAPSHOT_INVALID')
      const existingRow = this.db.prepare('SELECT id FROM analysis_tasks WHERE retry_of_task_id=?').get(source.id) as { id: string } | undefined
      if (existingRow) { this.db.exec('COMMIT'); return { task: this.getTask(existingRow.id)!, created: false } }
      const cycles = snapshot.cycleIds.map((cycleId) => this.getCycle(cycleId))
      const ownedCycles = cycles.filter((cycle) => cycle?.summaryTaskId === source.id)
      if (!ownedCycles.length || ownedCycles.some((cycle) => cycle?.status !== 'closed') ||
          cycles.some((cycle) => !cycle || cycle.rootTaskId !== source.rootTaskId || (cycle.summaryTaskId !== source.id && cycle.status !== 'summarized'))) throw new Error('SUMMARY_RETRY_SUPERSEDED')
      const id = randomUUID()
      const marker = `[dashboard-phase-task:${source.id}]`
      if (!source.codexPrompt.includes(marker)) throw new Error('SUMMARY_RETRY_PROMPT_INVALID')
      const attempt = source.retryAttempt + 1
      const now = new Date().toISOString()
      const replacedPrompt = source.codexPrompt.replace(marker, `[dashboard-phase-task:${id}]`)
      const root = this.getTask(source.rootTaskId)
      const prompt = makePrompt && root ? makePrompt(root, snapshot, id)
        : replacedPrompt.includes('Phase 3構造化結果の厳格な制約:') ? replacedPrompt : `${replacedPrompt}\n${resultContract}`
      this.assertCapacity(Buffer.byteLength(prompt) + Buffer.byteLength(JSON.stringify(source.inheritedSelection)))
      this.db.prepare(`INSERT INTO analysis_tasks
        (id,title,description,index_name,period,source,status,created_at,updated_at,phase,task_kind,parent_task_id,root_task_id,snapshot_id,inherited_selection_json,codex_prompt,retry_of_task_id,retry_root_task_id,retry_attempt)
        VALUES (?,?,?,?,?,'dashboard','queued',?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, `${source.title}（再実行 ${attempt}）`.slice(0, 200), source.description ?? '失敗したPhase 3総評の再試行です。', source.index, source.period, now, now, 3, 'final_summary', source.parentTaskId ?? source.rootTaskId, source.rootTaskId, source.snapshotId, JSON.stringify(source.inheritedSelection), prompt, source.id, source.retryRootTaskId ?? source.id, attempt)
      for (const cycleId of ownedCycles.map((cycle) => cycle!.id)) {
        const changed = this.db.prepare("UPDATE investigation_cycles SET status='summarizing',summary_task_id=?,updated_at=? WHERE id=? AND status='closed' AND summary_task_id=?").run(id, now, cycleId, source.id)
        if (changed.changes !== 1) throw new Error('SUMMARY_RETRY_SUPERSEDED')
        this.db.prepare(`INSERT INTO investigation_decisions (cycle_id,action,task_id,created_at) VALUES (?,'request_summary',?,?)`).run(cycleId, id, now)
      }
      this.db.prepare(`INSERT INTO analysis_events (task_id,type,title,detail,status,method,created_at) VALUES (?,'retry_created','Phase 3総評の再実行タスクを作成',?,'completed','dashboard/retry-summary',?)`)
        .run(id, `再実行元タスク: ${source.id}\n固定スナップショット: ${source.snapshotId}\n失敗理由: ${source.error ?? '未取得'}`, now)
      this.db.exec('COMMIT')
      return { task: this.getTask(id)!, created: true }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  getTask(id: string): AnalysisTaskRecord | undefined {
    const row = this.db.prepare(`${TASK_SELECT} WHERE t.id=?`).get(id) as TaskRow | undefined
    return row ? taskFromRow(row) : undefined
  }

  getTaskByTurn(threadId: string, turnId: string): AnalysisTaskRecord | undefined {
    const row = this.db.prepare(`${TASK_SELECT} WHERE t.thread_id=? AND t.turn_id=?`).get(threadId, turnId) as TaskRow | undefined
    return row ? taskFromRow(row) : undefined
  }

  claimNextQueuedPhaseTaskForManual(autoPhase2Enabled: boolean, autoPhase3Enabled = false, leaseMs = 120_000, now = new Date()): AnalysisTaskRecord | undefined {
    const nowText = now.toISOString()
    const leaseUntil = new Date(now.getTime() + leaseMs).toISOString()
    const owner = `manual-${randomUUID()}`
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare(`SELECT id FROM analysis_tasks WHERE status='queued' AND phase IN (2,3) AND codex_prompt IS NOT NULL
        AND thread_id IS NULL AND turn_id IS NULL AND (dispatch_owner IS NULL OR dispatch_lease_until<=?)
        AND ((phase=2 AND (?=0 OR (dispatch_error IS NOT NULL AND dispatch_next_attempt_at IS NULL)))
          OR (phase=3 AND (?=0 OR (dispatch_error IS NOT NULL AND dispatch_next_attempt_at IS NULL))))
        ORDER BY CASE phase WHEN 3 THEN 0 ELSE 1 END,created_at,id LIMIT 1`).get(nowText, autoPhase2Enabled ? 1 : 0, autoPhase3Enabled ? 1 : 0) as { id: string } | undefined
      if (!row) { this.db.exec('COMMIT'); return undefined }
      const changed = this.db.prepare(`UPDATE analysis_tasks SET dispatch_owner=?,dispatch_lease_until=?,dispatch_mode='manual',updated_at=?
        WHERE id=? AND status='queued' AND (dispatch_owner IS NULL OR dispatch_lease_until<=?)`).run(owner, leaseUntil, nowText, row.id, nowText)
      this.db.exec('COMMIT')
      return changed.changes === 1 ? this.getTask(row.id) : undefined
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  claimNextQueuedAutomaticPhaseTask(owner: string, leaseMs: number, maxAttempts: number, autoPhase2Enabled: boolean, now = new Date(), webInitialIds: readonly string[] = []): AnalysisTaskRecord | undefined {
    const nowText = now.toISOString()
    const leaseUntil = new Date(now.getTime() + leaseMs).toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const initialIds = JSON.stringify(webInitialIds)
      const active = this.db.prepare(`SELECT 1 found FROM analysis_tasks WHERE (phase IN (2,3) OR id IN (SELECT value FROM json_each(?)))
        AND (status IN ('running','cancelling') OR (status='queued' AND dispatch_owner IS NOT NULL AND dispatch_lease_until>?)) LIMIT 1`).get(initialIds, nowText)
      if (active) { this.db.exec('COMMIT'); return undefined }
      const row = this.db.prepare(`SELECT id FROM analysis_tasks WHERE status='queued' AND codex_prompt IS NOT NULL AND thread_id IS NULL AND turn_id IS NULL
        AND (phase=3 OR (phase=2 AND ?=1) OR (phase=1 AND id IN (SELECT value FROM json_each(?))))
        AND dispatch_attempts<? AND (dispatch_next_attempt_at IS NULL OR dispatch_next_attempt_at<=?)
        AND (dispatch_owner IS NULL OR dispatch_lease_until<=?) ORDER BY CASE phase WHEN 3 THEN 0 ELSE 1 END,created_at,id LIMIT 1`).get(autoPhase2Enabled ? 1 : 0, initialIds, maxAttempts, nowText, nowText) as { id: string } | undefined
      if (!row) { this.db.exec('COMMIT'); return undefined }
      const changed = this.db.prepare(`UPDATE analysis_tasks SET dispatch_owner=?,dispatch_lease_until=?,dispatch_attempts=dispatch_attempts+1,dispatch_error=NULL,dispatch_mode='auto',updated_at=?
        WHERE id=? AND status='queued' AND (dispatch_owner IS NULL OR dispatch_lease_until<=?)`).run(owner, leaseUntil, nowText, row.id, nowText)
      this.db.exec('COMMIT')
      return changed.changes === 1 ? this.getTask(row.id) : undefined
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  claimNextQueuedPhase2Task(owner: string, leaseMs: number, maxAttempts: number, now = new Date()): AnalysisTaskRecord | undefined {
    return this.claimNextQueuedAutomaticPhaseTask(owner, leaseMs, maxAttempts, true, now)
  }

  recordAutoDispatchFailure(taskId: string, owner: string, error: string, nextAttemptAt?: string, terminal = false): AnalysisTaskRecord | undefined {
    const now = new Date().toISOString()
    const message = error.slice(0, 4_000)
    this.db.prepare(`UPDATE analysis_tasks SET dispatch_owner=NULL,dispatch_lease_until=NULL,dispatch_error=?,dispatch_next_attempt_at=?,updated_at=?,
      status=COALESCE(?,status),error=COALESCE(?,error),completed_at=COALESCE(?,completed_at)
      WHERE id=? AND status='queued' AND dispatch_owner=?`)
      .run(message, nextAttemptAt ?? null, now, terminal ? 'failed' : null, terminal ? message : null, terminal ? now : null, taskId, owner)
    return this.getTask(taskId)
  }

  resetQueuedPhase2DispatchFailures() {
    const now = new Date().toISOString()
    this.db.prepare(`UPDATE analysis_tasks SET dispatch_attempts=0,dispatch_next_attempt_at=NULL,dispatch_error=NULL,dispatch_owner=NULL,dispatch_lease_until=NULL,updated_at=?
      WHERE status='queued' AND phase=2 AND thread_id IS NULL AND turn_id IS NULL`).run(now)
  }

  cancelQueuedPhase2Task(taskId: string): AnalysisTaskRecord | undefined {
    const now = new Date().toISOString()
    const changed = this.db.prepare(`UPDATE analysis_tasks SET status='cancelled',completed_at=?,updated_at=?,dispatch_owner=NULL,dispatch_lease_until=NULL,dispatch_next_attempt_at=NULL
      WHERE id=? AND phase=2 AND status='queued'`).run(now, now, taskId)
    return changed.changes === 1 ? this.getTask(taskId) : undefined
  }

  failRunningAutoPhaseTask(taskId: string, error: string): AnalysisTaskRecord | undefined {
    const now = new Date().toISOString()
    const changed = this.db.prepare(`UPDATE analysis_tasks SET status='failed',error=?,completed_at=COALESCE(completed_at,?),updated_at=?
      WHERE id=? AND dispatch_mode='auto' AND status IN ('running','cancelling')`).run(error.slice(0, 4_000), now, now, taskId)
    if (changed.changes !== 1) return undefined
    const updated = this.getTask(taskId)
    if (updated?.taskKind === 'final_summary') this.db.prepare("UPDATE investigation_cycles SET status='closed',updated_at=? WHERE summary_task_id=? AND status='summarizing'").run(now, taskId)
    return updated
  }

  getAutoPhase2Enabled(defaultValue = true): boolean {
    const row = this.db.prepare("SELECT value_json FROM dashboard_settings WHERE key='phase2_auto_run_enabled'").get() as { value_json: string } | undefined
    if (row) return jsonValue(row.value_json, defaultValue)
    const now = new Date().toISOString()
    this.db.prepare("INSERT INTO dashboard_settings (key,value_json,updated_at) VALUES ('phase2_auto_run_enabled',?,?)").run(JSON.stringify(defaultValue), now)
    return defaultValue
  }

  setAutoPhase2Enabled(enabled: boolean): boolean {
    const now = new Date().toISOString()
    this.db.prepare(`INSERT INTO dashboard_settings (key,value_json,updated_at) VALUES ('phase2_auto_run_enabled',?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).run(JSON.stringify(enabled), now)
    if (enabled) this.resetQueuedPhase2DispatchFailures()
    return enabled
  }

  attachCodexTurn(taskId: string, sessionId: string, threadId: string, turnId: string, startedAt?: string): AnalysisTaskRecord | undefined {
    const task = this.getTask(taskId)
    if (!task || task.status !== 'queued' || task.threadId || task.turnId) return undefined
    if (task.phase === 1 && (task.source !== 'dashboard' || task.dispatchMode !== 'auto' || !task.codexPrompt)) return undefined
    const now = new Date().toISOString()
    const changed = this.db.prepare(`UPDATE analysis_tasks SET session_id=?,thread_id=?,turn_id=?,status='running',started_at=?,updated_at=?,dispatch_mode=COALESCE(dispatch_mode,CASE WHEN dispatch_owner IS NULL THEN 'manual' ELSE 'auto' END),dispatch_owner=NULL,dispatch_lease_until=NULL,dispatch_next_attempt_at=NULL,dispatch_error=NULL WHERE id=? AND status='queued' AND thread_id IS NULL AND turn_id IS NULL`)
      .run(sessionId, threadId, turnId, startedAt ?? now, now, taskId)
    return changed.changes === 1 ? this.getTask(taskId) : undefined
  }

  upsertCodexTask(input: CreateCodexTaskInput): AnalysisTaskRecord {
    const existing = this.getTaskByTurn(input.threadId, input.turnId)
    const now = new Date().toISOString()
    if (existing) {
      this.db.prepare(`UPDATE analysis_tasks SET title=?, description=COALESCE(?,description), index_name=?, period=?, session_id=?, status=CASE WHEN status='queued' THEN 'running' ELSE status END, started_at=COALESCE(started_at,?), updated_at=? WHERE id=?`)
        .run(input.title, input.description ?? null, input.index, input.period, input.sessionId, input.startedAt ?? now, now, existing.id)
      return this.getTask(existing.id)!
    }
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)))
    const id = randomUUID()
    this.db.prepare(`INSERT INTO analysis_tasks (id,title,description,index_name,period,source,status,created_at,updated_at,started_at,session_id,thread_id,turn_id) VALUES (?,?,?,?,?,'codex_cli','running',?,?,?,?,?,?)`)
      .run(id, input.title, input.description ?? null, input.index, input.period, input.startedAt ?? now, now, input.startedAt ?? now, input.sessionId, input.threadId, input.turnId)
    return this.getTask(id)!
  }

  listTasks(options: { limit: number; offset: number; status?: string; query?: string }): { tasks: AnalysisTaskRecord[]; total: number } {
    const where: string[] = []
    const params: (string | number)[] = []
    if (options.status) { where.push('t.status=?'); params.push(options.status) }
    if (options.query) { where.push('(t.title LIKE ? ESCAPE \'\\\' OR t.description LIKE ? ESCAPE \'\\\' OR t.id LIKE ? ESCAPE \'\\\')'); const q = `%${options.query.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`; params.push(q, q, q) }
    const condition = where.length ? ` WHERE ${where.join(' AND ')}` : ''
    const count = this.db.prepare(`SELECT COUNT(*) total FROM analysis_tasks t${condition}`).get(...params) as { total: number }
    const rows = this.db.prepare(`${TASK_SELECT}${condition} ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`).all(...params, options.limit, options.offset) as unknown as TaskRow[]
    return { tasks: rows.map(taskFromRow), total: count.total }
  }

  updateTask(id: string, input: UpdateTaskInput): AnalysisTaskRecord | undefined {
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)))
    if (!this.getTask(id)) return undefined
    if (input.status === 'completed') {
      const completion = this.validateTaskCompletion(id)
      if (!completion.valid) throw new Error(`TASK_COMPLETION_INVALID: ${completion.error ?? '完了条件を検証できません。'}`)
    }
    const columns: Record<keyof UpdateTaskInput, string> = { title: 'title', description: 'description', index: 'index_name', period: 'period', source: 'source', status: 'status', error: 'error', startedAt: 'started_at', completedAt: 'completed_at' }
    const sets: string[] = []
    const values: (string | null)[] = []
    for (const [key, value] of Object.entries(input) as [keyof UpdateTaskInput, string | null][]) { sets.push(`${columns[key]}=?`); values.push(value) }
    const now = new Date().toISOString()
    if (input.status === 'running' && input.startedAt === undefined) { sets.push('started_at=COALESCE(started_at,?)'); values.push(now) }
    if (input.status && ['completed', 'failed', 'cancelled'].includes(input.status) && input.completedAt === undefined) { sets.push('completed_at=COALESCE(completed_at,?)'); values.push(now) }
    sets.push('updated_at=?'); values.push(now)
    this.db.prepare(`UPDATE analysis_tasks SET ${sets.join(',')} WHERE id=?`).run(...values, id)
    const updated = this.getTask(id)
    if (updated?.taskKind === 'final_summary' && input.status && ['completed', 'failed', 'cancelled'].includes(input.status)) {
      const cycleStatus = input.status === 'completed' ? 'summarized' : 'closed'
      this.db.prepare(`UPDATE investigation_cycles SET status=?,updated_at=? WHERE summary_task_id=? AND status='summarizing'`).run(cycleStatus, now, id)
    }
    return this.getTask(id)
  }

  addEvent(taskId: string, input: CreateEventInput): AnalysisEventRecord | undefined {
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)))
    if (!this.getTask(taskId)) return undefined
    const createdAt = input.createdAt ?? new Date().toISOString()
    if (input.externalEventId) {
      const existing = this.db.prepare('SELECT * FROM analysis_events WHERE external_event_id=?').get(input.externalEventId) as unknown as EventRow | undefined
      if (existing) return eventFromRow(existing)
    }
    const result = this.db.prepare('INSERT INTO analysis_events (task_id,type,title,detail,mcp_server,mcp_tool,status,metadata_json,external_event_id,turn_id,item_id,method,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(taskId, input.type, input.title, input.detail, input.mcpServer ?? null, input.mcpTool ?? null, input.status ?? null, input.metadata === undefined ? null : JSON.stringify(input.metadata), input.externalEventId ?? null, input.turnId ?? null, input.itemId ?? null, input.method ?? null, createdAt)
    this.db.prepare('UPDATE analysis_tasks SET updated_at=? WHERE id=?').run(new Date().toISOString(), taskId)
    return eventFromRow(this.db.prepare('SELECT * FROM analysis_events WHERE id=?').get(result.lastInsertRowid) as unknown as EventRow)
  }

  listEvents(taskId: string): AnalysisEventRecord[] {
    return (this.db.prepare('SELECT * FROM analysis_events WHERE task_id=? ORDER BY id').all(taskId) as unknown as EventRow[]).map(eventFromRow)
  }

  hasCompletedMcpEvent(taskId: string, tool: string): boolean {
    const row = this.db.prepare("SELECT 1 found FROM analysis_events WHERE task_id=? AND mcp_tool=? AND status='completed' LIMIT 1").get(taskId, tool) as { found: number } | undefined
    return Boolean(row)
  }

  addResult(taskId: string, input: CreateResultInput): AnalysisResultRecord | undefined {
    this.assertCapacity(Buffer.byteLength(JSON.stringify(input)))
    if (!this.getTask(taskId)) return undefined
    if (input.sourceItemId) {
      const existing = this.db.prepare('SELECT * FROM analysis_results WHERE source_item_id=?').get(input.sourceItemId) as unknown as ResultRow | undefined
      if (existing) return resultFromRow(existing)
    }
    const result = this.db.prepare('INSERT INTO analysis_results (task_id,mcp_tool,spl,earliest_time,latest_time,result_json,evidence,summary,source_item_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(taskId, input.mcpTool, input.spl, input.earliestTime ?? null, input.latestTime ?? null, JSON.stringify(input.result), input.evidence, input.summary ?? null, input.sourceItemId ?? null, input.createdAt ?? new Date().toISOString())
    this.db.prepare('UPDATE analysis_tasks SET updated_at=? WHERE id=?').run(new Date().toISOString(), taskId)
    return resultFromRow(this.db.prepare('SELECT * FROM analysis_results WHERE id=?').get(result.lastInsertRowid) as unknown as ResultRow)
  }

  listResults(taskId: string): AnalysisResultRecord[] {
    return (this.db.prepare('SELECT * FROM analysis_results WHERE task_id=? ORDER BY id').all(taskId) as unknown as ResultRow[]).map(resultFromRow)
  }

  listSplunkSearchExecutions(taskId: string): SplunkSearchExecutionRecord[] {
    const task = this.getTask(taskId)
    const numberFor = (resultId?: number, eventId?: number) => `#SPL-${taskId.slice(0, 8)}-${task?.roundNumber ? `R${String(task.roundNumber).padStart(2, '0')}-` : ''}${resultId ? String(resultId).padStart(6, '0') : `E${String(eventId ?? 0).padStart(6, '0')}`}`
    const allEvents = this.listEvents(taskId)
    const events = allEvents.filter((event) => event.mcpServer === 'splunk' && event.mcpTool === 'splunk_run_query')
    const results = this.listResults(taskId).filter((result) => result.mcpTool === 'splunk_run_query')
    const executions = new Map<string, SplunkSearchExecutionRecord>()
    const matchedResultIds = new Set<number>()
    for (const event of events) {
      const metadata = objectValue(event.metadata)
      const key = event.turnId && event.itemId ? `${event.turnId}:${event.itemId}` : `event:${event.id}`
      const existing = executions.get(key)
      const status = event.status === 'completed' || event.status === 'failed' ? event.status : 'in_progress'
      const spl = typeof metadata?.spl === 'string' ? metadata.spl : existing?.spl
      const earliestTime = typeof metadata?.earliestTime === 'string' ? metadata.earliestTime : existing?.earliestTime
      const latestTime = typeof metadata?.latestTime === 'string' ? metadata.latestTime : existing?.latestTime
      const result = event.turnId && event.itemId
        ? results.find((candidate) => candidate.sourceItemId?.endsWith(`:${event.turnId}:${event.itemId}`))
        : undefined
      if (result) matchedResultIds.add(result.id)
      const finalSpl = result?.spl ?? spl
      const finalEarliest = result?.earliestTime ?? earliestTime
      const finalLatest = result?.latestTime ?? latestTime
      const time = timeDescription(finalEarliest, finalLatest)
      executions.set(key, {
        id: key,
        splNumber: numberFor(result?.id, event.id),
        taskId,
        sequence: existing?.sequence ?? executions.size + 1,
        status: result ? 'completed' : status,
        mcpTool: 'splunk_run_query',
        spl: finalSpl,
        index: splIndex(finalSpl),
        earliestTime: finalEarliest,
        latestTime: finalLatest,
        timeRangeFormat: time.timeRangeFormat,
        timeZone: time.timeZone,
        resultCount: result ? storedResultCount(result.result) : existing?.resultCount,
        resultId: result?.id ?? existing?.resultId,
        eventId: event.id,
        error: typeof metadata?.error === 'string' ? metadata.error : status === 'failed' ? event.detail : existing?.error,
        masked: maskedText(finalSpl),
        createdAt: existing?.createdAt ?? event.createdAt,
      })
    }
    for (const rejection of allEvents.filter((event) => event.method === 'collector/result' && event.status === 'failed' && event.turnId && event.itemId)) {
      const key = `${rejection.turnId}:${rejection.itemId}`
      const existing = executions.get(key)
      if (existing) executions.set(key, { ...existing, status: 'failed', error: rejection.detail, eventId: rejection.id })
    }
    for (const result of results) {
      if (matchedResultIds.has(result.id)) continue
      const time = timeDescription(result.earliestTime, result.latestTime)
      executions.set(`result:${result.id}`, {
        id: `result:${result.id}`,
        splNumber: numberFor(result.id),
        taskId,
        sequence: executions.size + 1,
        status: 'completed',
        mcpTool: 'splunk_run_query',
        spl: result.spl,
        index: splIndex(result.spl),
        earliestTime: result.earliestTime,
        latestTime: result.latestTime,
        timeRangeFormat: time.timeRangeFormat,
        timeZone: time.timeZone,
        resultCount: storedResultCount(result.result),
        resultId: result.id,
        masked: maskedText(result.spl),
        createdAt: result.createdAt,
      })
    }
    return [...executions.values()].sort((left, right) => left.sequence - right.sequence).map((execution, index) => ({ ...execution, sequence: index + 1 }))
  }

  listPhaseItems(taskId: string, options: { limit: number; offset: number }): { items: PhaseItemRecord[]; total: number } {
    const count = this.db.prepare('SELECT COUNT(*) total FROM phase_items WHERE task_id=?').get(taskId) as { total: number }
    const rows = this.db.prepare(`SELECT p.*,(SELECT c.status FROM investigation_cycles c WHERE c.candidate_id=p.id ORDER BY c.updated_at DESC,c.id LIMIT 1) cycle_status FROM phase_items p WHERE p.task_id=? ORDER BY p.created_at,p.id LIMIT ? OFFSET ?`).all(taskId, options.limit, options.offset) as unknown as PhaseItemRow[]
    return { items: rows.map(phaseItemFromRow), total: count.total }
  }

  getPhaseItemsByIds(taskId: string, ids: readonly string[]): PhaseItemRecord[] {
    if (ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(',')
    const rows = this.db.prepare(`SELECT p.*,(SELECT c.status FROM investigation_cycles c WHERE c.candidate_id=p.id ORDER BY c.updated_at DESC,c.id LIMIT 1) cycle_status FROM phase_items p WHERE p.task_id=? AND p.id IN (${placeholders})`).all(taskId, ...ids) as unknown as PhaseItemRow[]
    const byId = new Map(rows.map((row) => [row.id, phaseItemFromRow(row)]))
    return ids.map((id) => byId.get(id)).filter((item): item is PhaseItemRecord => Boolean(item))
  }

  private hasRejectedMcpResult(taskId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 found FROM analysis_events WHERE task_id=? AND method='collector/result' AND status='failed' LIMIT 1").get(taskId))
  }

  private validateSearchPrerequisites(task: AnalysisTaskRecord): CompletionValidation {
    if (this.hasRejectedMcpResult(task.id)) return { valid: false, error: '読み取り専用ポリシーまたはMCP結果検証で拒否された検索があります。' }
    if (!this.hasCompletedMcpEvent(task.id, 'splunk_run_query') || task.resultCount === 0) return { valid: false, error: '完了済みのsplunk_run_query結果を確認できません。' }
    if (task.phase === 2) {
      if (!task.cycleId || !task.roundNumber) return { valid: false, error: 'Phase 2タスクに調査サイクルIDまたはラウンド番号がありません。' }
      const round = this.db.prepare('SELECT cycle_id,round_number,task_id FROM analysis_rounds WHERE task_id=?').get(task.id) as { cycle_id: string; round_number: number; task_id: string } | undefined
      if (!round || round.cycle_id !== task.cycleId || round.round_number !== task.roundNumber) return { valid: false, error: 'Phase 2タスクと調査サイクル・ラウンドの対応が一致しません。' }
    }
    return { valid: true, basis: 'verified_splunk_search' }
  }

  validateSummarySnapshotForTask(taskId: string): CompletionValidation {
    const task = this.getTask(taskId)
    if (!task || task.phase !== 3 || task.taskKind !== 'final_summary') return { valid: false, error: 'Phase 3総評タスクではありません。' }
    if (!task.snapshotId || !task.rootTaskId) return { valid: false, error: 'Phase 3タスクにsummary_snapshot_idまたはルートタスクIDがありません。' }
    const snapshot = this.getSummarySnapshot(task.snapshotId)
    if (!snapshot) return { valid: false, error: '総評スナップショットが存在しません。' }
    if (snapshot.rootTaskId !== task.rootTaskId) return { valid: false, error: '総評スナップショットが別のルートタスクに属しています。' }
    const root = this.getTask(snapshot.rootTaskId)
    if (!root || root.phase !== 1) return { valid: false, error: 'スナップショットのPhase 1ルートタスクを参照できません。' }
    const serialized = JSON.stringify(snapshot.payload)
    if (createHash('sha256').update(serialized).digest('hex') !== snapshot.fingerprint) return { valid: false, error: '総評スナップショットのフィンガープリントが一致しません。' }
    const payload = objectValue(snapshot.payload)
    const payloadRoot = objectValue(payload?.rootTask)
    const payloadCycles = payload?.cycles
    const payloadScope = objectValue(payload?.scope)
    const checkpointCycleId = payloadScope?.type === 'round_checkpoint' && typeof payloadScope.cycleId === 'string' ? payloadScope.cycleId : undefined
    const checkpointRound = payloadScope?.type === 'round_checkpoint' && typeof payloadScope.throughRoundNumber === 'number' ? payloadScope.throughRoundNumber : undefined
    if (payloadRoot?.id !== root.id || !Array.isArray(payloadCycles)) return { valid: false, error: '総評スナップショットのルート情報が不正です。' }
    const expectedCycleIds = new Set(snapshot.cycleIds)
    const seenCycleIds = new Set<string>()
    let explicitApproval = false
    let referencedResultCount = 0
    for (const rawEntry of payloadCycles) {
      const entry = objectValue(rawEntry)
      const cycleValue = objectValue(entry?.cycle)
      const cycleId = typeof cycleValue?.id === 'string' ? cycleValue.id : undefined
      const candidateValue = objectValue(entry?.candidate)
      if (!cycleId || !expectedCycleIds.has(cycleId) || seenCycleIds.has(cycleId)) return { valid: false, error: 'スナップショットの調査サイクル構成が一致しません。' }
      seenCycleIds.add(cycleId)
      const cycle = this.getCycle(cycleId)
      if (!cycle || cycle.rootTaskId !== root.id || cycle.candidateId !== candidateValue?.id) return { valid: false, error: 'スナップショットの候補と調査サイクルを参照できません。' }
      const candidate = this.getPhaseItemsByIds(root.id, [cycle.candidateId])[0]
      if (!candidate) return { valid: false, error: 'スナップショットのPhase 1候補を参照できません。' }
      const candidateResultIds = Array.isArray(candidateValue?.resultIds) ? candidateValue.resultIds : []
      const rootResultIds = new Set(this.listResults(root.id).map((result) => result.id))
      if (candidateResultIds.some((id) => typeof id !== 'number' || !rootResultIds.has(id))) return { valid: false, error: 'Phase 1候補のMCP結果参照が破損しています。' }
      referencedResultCount += candidateResultIds.length
      const payloadRounds = entry?.rounds
      if (!Array.isArray(payloadRounds)) return { valid: false, error: 'スナップショットのラウンド一覧が不正です。' }
      const actualRounds = new Map(this.listRoundHistory(cycleId).map((round) => [round.id, round]))
      for (const rawRound of payloadRounds) {
        const roundValue = objectValue(rawRound)
        const roundId = typeof roundValue?.id === 'string' ? roundValue.id : undefined
        const actualRound = roundId ? actualRounds.get(roundId) : undefined
        const roundTaskValue = objectValue(roundValue?.task)
        if (!actualRound || actualRound.taskId !== roundValue?.taskId || actualRound.roundNumber !== roundValue?.roundNumber || roundTaskValue?.id !== actualRound.taskId) return { valid: false, error: 'スナップショットのPhase 2ラウンド参照が一致しません。' }
        const roundTask = this.getTask(actualRound.taskId)
        if (!roundTask || roundTask.phase !== 2 || roundTask.cycleId !== actualRound.cycleId || roundTask.roundNumber !== actualRound.roundNumber) return { valid: false, error: 'Phase 2ラウンドの実行タスクを参照できません。' }
        const payloadResults = roundTaskValue?.results
        if (!Array.isArray(payloadResults)) return { valid: false, error: 'Phase 2ラウンドのMCP結果参照が不正です。' }
        const storedResults = new Map(this.listResults(roundTask.id).map((result) => [result.id, result]))
        for (const rawResult of payloadResults) {
          const resultValue = objectValue(rawResult)
          const resultId = typeof resultValue?.id === 'number' ? resultValue.id : undefined
          const stored = resultId === undefined ? undefined : storedResults.get(resultId)
          if (!stored || stored.spl !== resultValue?.spl || stored.evidence !== resultValue?.evidence || JSON.stringify(stored.result).slice(0, 10_000) !== resultValue?.resultExcerpt) return { valid: false, error: 'スナップショットの保存済みMCP結果または証拠が一致しません。' }
          referencedResultCount += 1
        }
      }
      const decisions = this.listDecisions(cycleId)
      if (decisions.some((decision) => decision.action === 'finish' && Date.parse(decision.createdAt) <= Date.parse(snapshot.createdAt)) && decisions.some((decision) => decision.action === 'request_summary' && decision.taskId === task.id) && cycle.summaryTaskId === task.id) explicitApproval = true
      if (checkpointCycleId === cycleId && checkpointRound !== undefined && payloadRounds.every((entry) => Number(objectValue(entry)?.roundNumber) <= checkpointRound) && decisions.some((decision) => decision.action === 'request_summary' && decision.taskId === task.id)) explicitApproval = true
    }
    if (seenCycleIds.size !== expectedCycleIds.size) return { valid: false, error: 'スナップショットの対象サイクルに不足があります。' }
    if (!explicitApproval) return { valid: false, error: 'ユーザーの調査終了・総評開始判断を確認できません。' }
    if (referencedResultCount === 0) return { valid: false, error: 'スナップショットから保存済みのPhase 1・2検索結果を参照できません。' }
    if (this.hasRejectedMcpResult(task.id)) return { valid: false, error: 'Phase 3で実行された新規検索が読み取り専用ポリシーまたはMCP結果検証で拒否されました。' }
    return { valid: true, basis: 'verified_summary_snapshot' }
  }

  validateSummaryReferencesForTask(taskId: string, references: SummaryReferences | undefined): CompletionValidation {
    const task = this.getTask(taskId)
    if (!task?.snapshotId || !references || references.snapshotId !== task.snapshotId) return { valid: false, error: '総評のsummaryReferencesがタスクの固定スナップショットと一致しません。' }
    const snapshot = this.getSummarySnapshot(task.snapshotId)
    const payload = objectValue(snapshot?.payload)
    if (!snapshot || !Array.isArray(payload?.cycles)) return { valid: false, error: 'summaryReferencesの検証対象スナップショットを取得できません。' }
    const candidateIds: string[] = []
    const roundTaskIds: string[] = []
    const resultIds: number[] = []
    for (const rawEntry of payload.cycles) {
      const entry = objectValue(rawEntry)
      const candidate = objectValue(entry?.candidate)
      if (typeof candidate?.id === 'string') candidateIds.push(candidate.id)
      if (Array.isArray(candidate?.resultIds)) for (const value of candidate.resultIds) if (typeof value === 'number') resultIds.push(value)
      if (!Array.isArray(entry?.rounds)) continue
      for (const rawRound of entry.rounds) {
        const round = objectValue(rawRound)
        const roundTask = objectValue(round?.task)
        if (typeof roundTask?.id === 'string') roundTaskIds.push(roundTask.id)
        if (Array.isArray(roundTask?.results)) for (const rawResult of roundTask.results) {
          const result = objectValue(rawResult)
          if (typeof result?.id === 'number') resultIds.push(result.id)
        }
      }
    }
    const equalSet = <T>(actual: readonly T[], expected: readonly T[]) => {
      const required = new Set(expected)
      const received = new Set(actual)
      return received.size === required.size && [...received].every((value) => required.has(value))
    }
    if (!equalSet(references.candidateIds, candidateIds) || !equalSet(references.roundTaskIds, roundTaskIds) || !equalSet(references.resultIds, resultIds)) return { valid: false, error: '総評が参照する候補・ラウンド・証拠が固定スナップショットと一致しません。' }
    return { valid: true, basis: 'verified_summary_snapshot' }
  }

  validateTaskCompletion(taskId: string): CompletionValidation {
    const task = this.getTask(taskId)
    if (!task) return { valid: false, error: '分析タスクが存在しません。' }
    if (task.phase === 3) {
      const snapshot = this.validateSummarySnapshotForTask(taskId)
      if (!snapshot.valid) return snapshot
      if (!task.finalAnswer || !task.phaseSummary) return { valid: false, error: 'Phase 3に対応する検証済みdashboardPhaseResultが保存されていません。' }
      return this.validateSummaryReferencesForTask(taskId, task.summaryReferences)
    }
    const search = this.validateSearchPrerequisites(task)
    if (!search.valid) return search
    if (!task.finalAnswer || !task.phaseSummary) return { valid: false, error: `Phase ${task.phase}に対応する検証済みdashboardPhaseResultが保存されていません。`, code: 'structured_result_missing' }
    if (task.phase === 1) {
      const items = this.listPhaseItems(task.id, { limit: 101, offset: 0 })
      if (items.total > 100) return { valid: false, error: 'Phase 1候補件数が保存上限を超えています。' }
      if (items.items.some((item) => item.resultIds.length === 0 || item.resultIds.some((id) => !this.listResults(task.id).some((result) => result.id === id)))) return { valid: false, error: 'Phase 1候補とMCP検索結果の対応を検証できません。' }
    }
    return search
  }

  private phaseOutputMatches(task: AnalysisTaskRecord, output: PhaseOutput): boolean {
    if (task.phaseSummary !== output.summary || stableJson(task.phaseFacts) !== stableJson(output.facts) || stableJson(task.phaseInferences) !== stableJson(output.inferences) || stableJson(task.phaseUnverified) !== stableJson(output.unverified)) return false
    if (stableJson(task.summaryReferences) !== stableJson(output.summaryReferences)) return false
    const storedItems = this.listPhaseItems(task.id, { limit: 101, offset: 0 }).items.map(comparablePhaseItem).map(stableJson).sort()
    const incomingItems = output.items.map(comparablePhaseItem).map(stableJson).sort()
    if (stableJson(storedItems) !== stableJson(incomingItems)) return false
    if (task.phase !== 2) return output.round === undefined
    const storedRound = task.cycleId ? this.listRounds(task.cycleId).find((round) => round.taskId === task.id) : undefined
    if (!storedRound || !output.round) return false
    const comparableRound = { purpose: storedRound.purpose, direction: storedRound.direction, newFindings: storedRound.newFindings, findings: storedRound.findings, hypotheses: storedRound.hypotheses, contradictions: storedRound.contradictions, resolvedQuestions: storedRound.resolvedQuestions, unresolved: storedRound.unresolved, recommendedNext: storedRound.recommendedNext, suggestions: storedRound.suggestions }
    const incomingRound = { purpose: output.round.purpose, direction: roundDirection(task, output.round), newFindings: output.round.newFindings ?? output.round.findings, findings: output.round.findings, hypotheses: output.round.hypotheses, contradictions: output.round.contradictions, resolvedQuestions: output.round.resolvedQuestions ?? [], unresolved: output.round.unresolved, recommendedNext: output.round.recommendedNext, suggestions: output.round.suggestions ?? [] }
    return stableJson(comparableRound) === stableJson(incomingRound)
  }

  validatePhaseOutputForTask(taskId: string, output: PhaseOutput): CompletionValidation {
    const task = this.getTask(taskId)
    if (!task) return { valid: false, error: '分析タスクが存在しません。' }
    if (task.phase !== output.phase) return { valid: false, error: `dashboardPhaseResultのphase ${output.phase}がタスクのPhase ${task.phase}と一致しません。` }
    const prerequisite = task.phase === 3 ? this.validateSummarySnapshotForTask(taskId) : this.validateSearchPrerequisites(task)
    if (!prerequisite.valid) return prerequisite
    if (task.phase === 3) {
      const references = this.validateSummaryReferencesForTask(taskId, output.summaryReferences)
      if (!references.valid) return references
    }
    const currentResultIds = new Set(this.listResults(taskId).map((result) => result.id))
    for (const item of output.items) {
      if ((item.evidenceRefs ?? []).some((reference) => !currentResultIds.has(reference.resultId))) return { valid: false, error: `発見事項「${item.title}」が同じタスクに属さないMCP検索結果を参照しています。`, code: 'evidence_reference_mismatch' }
    }
    if (task.phase === 2 && output.round) {
      const allowedSuggestionResults = new Set(currentResultIds)
      if (task.cycleId) for (const round of this.listRoundHistory(task.cycleId)) for (const result of this.listResults(round.taskId)) allowedSuggestionResults.add(result.id)
      if ((output.round.suggestions ?? []).some((suggestion) => suggestion.resultIds.some((id) => !allowedSuggestionResults.has(id)))) return { valid: false, error: '追加調査候補が別の調査サイクルまたは存在しないMCP検索結果を参照しています。', code: 'suggestion_reference_mismatch' }
    }
    if (task.phaseSummary !== undefined && !this.phaseOutputMatches(task, output)) return { valid: false, error: '検証済みフェーズ結果が既に保存されており、再保存内容が一致しません。', code: 'structured_result_conflict' }
    return prerequisite
  }

  savePhaseOutput(taskId: string, output: PhaseOutput): boolean {
    const task = this.getTask(taskId)
    if (!task || !this.validatePhaseOutputForTask(taskId, output).valid) return false
    if (task.phaseSummary !== undefined) return true
    this.assertCapacity(Buffer.byteLength(JSON.stringify(output)))
    const now = new Date().toISOString()
    const resultIds = this.listResults(taskId).map((result) => result.id)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM phase_items WHERE task_id=?').run(taskId)
      const insert = this.db.prepare(`INSERT INTO phase_items
        (id,task_id,title,overview,event_count,evidence_json,evidence_refs_json,recommendation,recommendation_reason,selector_json,facts_json,inferences_json,unverified_json,details_json,candidate_json,result_ids_json,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const item of output.items) {
        const evidenceRefs = item.evidenceRefs ?? []
        const linkedResultIds = evidenceRefs.length > 0 ? [...new Set(evidenceRefs.map((reference) => reference.resultId))] : task.phase === 1 ? resultIds : []
        insert.run(randomUUID(), taskId, item.title, item.overview, item.eventCount ?? null, JSON.stringify(item.evidence), JSON.stringify(evidenceRefs), item.recommendation, item.recommendationReason, item.selector ? JSON.stringify(item.selector) : null, JSON.stringify(item.facts), JSON.stringify(item.inferences), JSON.stringify(item.unverified), JSON.stringify(item.details), item.candidate ? JSON.stringify(item.candidate) : null, JSON.stringify(linkedResultIds), now)
      }
      this.db.prepare('UPDATE analysis_tasks SET phase_summary=?,phase_facts_json=?,phase_inferences_json=?,phase_unverified_json=?,summary_references_json=?,updated_at=? WHERE id=?')
        .run(output.summary, JSON.stringify(output.facts), JSON.stringify(output.inferences), JSON.stringify(output.unverified), output.summaryReferences ? JSON.stringify(output.summaryReferences) : null, now, taskId)
      if (task.phase === 2 && task.cycleId && task.roundNumber && output.round) {
        this.db.prepare(`UPDATE analysis_rounds SET purpose=?,direction=?,new_findings_json=?,findings_json=?,hypotheses_json=?,contradictions_json=?,resolved_questions_json=?,unresolved_json=?,recommended_next_json=?,suggestions_json=? WHERE task_id=?`)
          .run(output.round.purpose, roundDirection(task, output.round), JSON.stringify(output.round.newFindings ?? output.round.findings), JSON.stringify(output.round.findings), JSON.stringify(output.round.hypotheses), JSON.stringify(output.round.contradictions), JSON.stringify(output.round.resolvedQuestions ?? []), JSON.stringify(output.round.unresolved), JSON.stringify(output.round.recommendedNext), JSON.stringify(output.round.suggestions ?? []), taskId)
      }
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getCycle(id: string): InvestigationCycleRecord | undefined {
    const row = this.db.prepare('SELECT * FROM investigation_cycles WHERE id=?').get(id) as unknown as CycleRow | undefined
    return row ? cycleFromRow(row) : undefined
  }

  listCycles(rootTaskId?: string): InvestigationCycleRecord[] {
    const rows = (rootTaskId
      ? this.db.prepare('SELECT * FROM investigation_cycles WHERE root_task_id=? ORDER BY selected_at,id').all(rootTaskId)
      : this.db.prepare('SELECT * FROM investigation_cycles ORDER BY updated_at DESC,id').all()) as unknown as CycleRow[]
    return rows.map(cycleFromRow)
  }

  listRounds(cycleId: string): AnalysisRoundRecord[] {
    return (this.db.prepare('SELECT * FROM analysis_rounds WHERE cycle_id=? ORDER BY round_number').all(cycleId) as unknown as RoundRow[]).map(roundFromRow)
  }

  listRoundHistory(cycleId: string): AnalysisRoundRecord[] {
    const rounds: AnalysisRoundRecord[][] = []
    const seen = new Set<string>()
    let cycle = this.getCycle(cycleId)
    let throughRound = Infinity
    while (cycle && !seen.has(cycle.id)) {
      seen.add(cycle.id)
      rounds.push(this.listRounds(cycle.id).filter((round) => round.roundNumber <= throughRound))
      throughRound = Math.min(throughRound, cycle.forkThroughRound ?? Infinity)
      cycle = cycle.parentCycleId ? this.getCycle(cycle.parentCycleId) : undefined
    }
    return rounds.reverse().flat()
  }

  createBranch(cycle: InvestigationCycleRecord, source: AnalysisTaskRecord, throughRound: number, taskInput: CreatePhaseChildInput, direction: string, suggestionIds: string[]) {
    const now = new Date().toISOString()
    const number = throughRound + 1
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO investigation_cycles (id,root_task_id,candidate_id,status,current_round,selected_at,updated_at,parent_cycle_id,fork_task_id,fork_through_round)
        VALUES (?,?,?,'active',?,?,?,?,?,?)`)
        .run(cycle.id, cycle.rootTaskId, cycle.candidateId, number, now, now, source.cycleId!, source.id, throughRound)
      const task = this.createPhaseChild({ ...taskInput, cycleId: cycle.id, roundNumber: number, taskKind: 'detail_round', phase: 2 })
      this.insertRound(cycle.id, number, task.id, direction.split('\n')[0] || '追加調査', direction, suggestionIds, now)
      this.db.prepare("INSERT INTO investigation_decisions (cycle_id,action,task_id,created_at) VALUES (?,'continue',?,?)").run(cycle.id, task.id, now)
      this.db.exec('COMMIT')
      return { cycle: this.getCycle(cycle.id)!, task }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  private insertRound(cycleId: string, number: number, taskId: string, purpose: string, direction: string, suggestionIds: string[], now: string) {
    this.db.prepare(`INSERT INTO analysis_rounds (id,cycle_id,round_number,task_id,purpose,direction,selected_suggestion_ids_json,new_findings_json,findings_json,hypotheses_json,contradictions_json,resolved_questions_json,unresolved_json,recommended_next_json,suggestions_json,created_at) VALUES (?,?,?,?,?,?,?,'[]','[]','[]','[]','[]','[]','[]','[]',?)`)
      .run(randomUUID(), cycleId, number, taskId, purpose, direction, JSON.stringify(suggestionIds), now)
  }

  listDecisions(cycleId: string): InvestigationDecisionRecord[] {
    return (this.db.prepare('SELECT * FROM investigation_decisions WHERE cycle_id=? ORDER BY id').all(cycleId) as unknown as DecisionRow[]).map(decisionFromRow)
  }

  hasActiveRound(cycleId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 found FROM analysis_tasks WHERE cycle_id=? AND status IN ('queued','running','cancelling') LIMIT 1").get(cycleId))
  }

  createCycleWithRound(input: { cycleId: string; candidateId: string; rootTaskId: string; task: CreatePhaseChildInput; purpose: string; direction?: string }): { cycle: InvestigationCycleRecord; task: AnalysisTaskRecord; created: boolean } {
    const existing = this.db.prepare('SELECT * FROM investigation_cycles WHERE root_task_id=? AND candidate_id=? ORDER BY selected_at,id LIMIT 1').get(input.rootTaskId, input.candidateId) as unknown as CycleRow | undefined
    if (existing) {
      const round = this.db.prepare('SELECT task_id FROM analysis_rounds WHERE cycle_id=? ORDER BY round_number LIMIT 1').get(existing.id) as { task_id: string } | undefined
      return { cycle: cycleFromRow(existing), task: this.getTask(round?.task_id ?? '')!, created: false }
    }
    const now = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO investigation_cycles (id,root_task_id,candidate_id,status,current_round,selected_at,updated_at) VALUES (?,?,?,'active',1,?,?)`)
        .run(input.cycleId, input.rootTaskId, input.candidateId, now, now)
      this.db.prepare('UPDATE phase_items SET selected_at=COALESCE(selected_at,?) WHERE id=?').run(now, input.candidateId)
      const task = this.createPhaseChild({ ...input.task, cycleId: input.cycleId, roundNumber: 1, taskKind: 'detail_round', phase: 2 })
      this.insertRound(input.cycleId, 1, task.id, input.purpose, input.direction ?? input.purpose, [], now)
      this.db.prepare(`INSERT INTO investigation_decisions (cycle_id,action,task_id,created_at) VALUES (?,'continue',?,?)`).run(input.cycleId, task.id, now)
      this.db.exec('COMMIT')
      return { cycle: this.getCycle(input.cycleId)!, task: this.getTask(task.id)!, created: true }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  createNextRound(cycleId: string, taskInput: CreatePhaseChildInput, purpose: string, direction: string, selectedSuggestionIds: string[]): { cycle: InvestigationCycleRecord; task: AnalysisTaskRecord } {
    const cycle = this.getCycle(cycleId)
    if (!cycle) throw new Error('CYCLE_NOT_FOUND')
    if (!['active', 'held'].includes(cycle.status)) throw new Error('CYCLE_NOT_OPEN')
    if (this.hasActiveRound(cycleId)) throw new Error('ACTIVE_ROUND_EXISTS')
    const roundNumber = cycle.currentRound + 1
    const now = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const task = this.createPhaseChild({ ...taskInput, cycleId, roundNumber, taskKind: 'detail_round', phase: 2 })
      this.insertRound(cycleId, roundNumber, task.id, purpose, direction, selectedSuggestionIds, now)
      const action: InvestigationDecisionAction = cycle.status === 'held' ? 'resume' : 'continue'
      this.db.prepare('INSERT INTO investigation_decisions (cycle_id,action,task_id,created_at) VALUES (?,?,?,?)').run(cycleId, action, task.id, now)
      this.db.prepare("UPDATE investigation_cycles SET status='active',current_round=?,decision_at=?,updated_at=? WHERE id=?").run(roundNumber, now, now, cycleId)
      this.db.exec('COMMIT')
      return { cycle: this.getCycle(cycleId)!, task: this.getTask(task.id)! }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  decideCycle(cycleId: string, action: 'hold' | 'finish'): InvestigationCycleRecord {
    const cycle = this.getCycle(cycleId)
    if (!cycle) throw new Error('CYCLE_NOT_FOUND')
    if (!['active', 'held'].includes(cycle.status)) throw new Error('CYCLE_NOT_OPEN')
    if (this.hasActiveRound(cycleId)) throw new Error('ACTIVE_ROUND_EXISTS')
    const now = new Date().toISOString()
    const status: InvestigationCycleStatus = action === 'hold' ? 'held' : 'closed'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('UPDATE investigation_cycles SET status=?,decision_at=?,ended_at=?,updated_at=? WHERE id=?')
        .run(status, now, action === 'finish' ? now : null, now, cycleId)
      this.db.prepare('INSERT INTO investigation_decisions (cycle_id,action,created_at) VALUES (?,?,?)').run(cycleId, action, now)
      this.db.exec('COMMIT')
      return this.getCycle(cycleId)!
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  createSummarySnapshot(rootTaskId: string, options?: { cycleId: string; throughRoundNumber: number }): SummarySnapshotRecord {
    const root = this.getTask(rootTaskId)
    if (!root) throw new Error('ROOT_NOT_FOUND')
    const allCycles = this.listCycles(rootTaskId)
    const cycles = options ? allCycles.filter((cycle) => cycle.id === options.cycleId) : allCycles
    if (options) {
      const cycle = cycles[0]
      const target = cycle ? this.listRoundHistory(cycle.id).find((round) => round.roundNumber === options.throughRoundNumber) : undefined
      const targetTask = target ? this.getTask(target.taskId) : undefined
      if (!cycle || cycle.rootTaskId !== rootTaskId || !target || targetTask?.status !== 'completed') throw new Error('ROUND_CHECKPOINT_NOT_READY')
    } else if (!cycles.some((cycle) => cycle.status === 'closed' || cycle.status === 'summarized')) throw new Error('NO_CLOSED_CYCLE')
    const payload = {
      scope: options ? { type: 'round_checkpoint', cycleId: options.cycleId, throughRoundNumber: options.throughRoundNumber } : { type: 'final' },
      rootTask: { id: root.id, index: root.index, period: root.period, summary: root.phaseSummary, facts: root.phaseFacts, inferences: root.phaseInferences, unverified: root.phaseUnverified },
      cycles: cycles.map((cycle) => {
        const candidate = this.getPhaseItemsByIds(rootTaskId, [cycle.candidateId])[0]
        const rounds = this.listRoundHistory(cycle.id).filter((round) => !options || round.roundNumber <= options.throughRoundNumber).map((round) => {
          const task = this.getTask(round.taskId)
          const findings = task ? this.listPhaseItems(task.id, { limit: 100, offset: 0 }).items : []
          const linkedResultIds = new Set(findings.flatMap((finding) => finding.evidenceRefs.map((reference) => reference.resultId)))
          return { ...round, task: task ? { id: task.id, status: task.status, summary: task.phaseSummary, facts: task.phaseFacts, inferences: task.phaseInferences, unverified: task.phaseUnverified, findings, results: this.listResults(task.id).filter((result) => linkedResultIds.has(result.id)).map((result) => ({ id: result.id, spl: result.spl, earliestTime: result.earliestTime, latestTime: result.latestTime, evidence: result.evidence, resultExcerpt: JSON.stringify(result.result).slice(0, 10_000) })) } : undefined }
        })
        return { cycle, candidate, rounds, decisions: this.listDecisions(cycle.id) }
      }),
    }
    const serialized = JSON.stringify(payload)
    if (Buffer.byteLength(serialized) > 512 * 1024) throw new Error('SNAPSHOT_TOO_LARGE')
    const fingerprint = createHash('sha256').update(serialized).digest('hex')
    const existing = this.db.prepare('SELECT * FROM summary_snapshots WHERE fingerprint=?').get(fingerprint) as unknown as SnapshotRow | undefined
    if (existing) return snapshotFromRow(existing)
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    this.db.prepare('INSERT INTO summary_snapshots (id,root_task_id,cycle_ids_json,payload_json,fingerprint,created_at) VALUES (?,?,?,?,?,?)')
      .run(id, rootTaskId, JSON.stringify(cycles.map((cycle) => cycle.id)), serialized, fingerprint, createdAt)
    return this.getSummarySnapshot(id)!
  }

  getSummarySnapshot(id: string): SummarySnapshotRecord | undefined {
    const row = this.db.prepare('SELECT * FROM summary_snapshots WHERE id=?').get(id) as unknown as SnapshotRow | undefined
    return row ? snapshotFromRow(row) : undefined
  }

  getTaskBySnapshot(snapshotId: string): AnalysisTaskRecord | undefined {
    const row = this.db.prepare(`${TASK_SELECT} WHERE t.snapshot_id=? ORDER BY t.created_at DESC LIMIT 1`).get(snapshotId) as TaskRow | undefined
    return row ? taskFromRow(row) : undefined
  }

  linkSummaryTask(snapshot: SummarySnapshotRecord, task: AnalysisTaskRecord) {
    const now = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const cycleId of snapshot.cycleIds) {
        const cycle = this.getCycle(cycleId)
        if (!cycle) continue
        this.db.prepare(`INSERT INTO investigation_decisions (cycle_id,action,task_id,created_at) VALUES (?,'request_summary',?,?)`).run(cycleId, task.id, now)
        if (cycle.status === 'closed') this.db.prepare("UPDATE investigation_cycles SET status='summarizing',summary_task_id=?,updated_at=? WHERE id=?").run(task.id, now, cycleId)
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  setFinalAnswer(taskId: string, finalAnswer: string): AnalysisTaskRecord | undefined {
    if (!this.getTask(taskId)) return undefined
    const now = new Date().toISOString()
    this.db.prepare('UPDATE analysis_tasks SET final_answer=?, updated_at=? WHERE id=?').run(finalAnswer, now, taskId)
    this.db.prepare('UPDATE analysis_results SET summary=COALESCE(summary,?) WHERE id=(SELECT id FROM analysis_results WHERE task_id=? ORDER BY id DESC LIMIT 1)').run(finalAnswer, taskId)
    return this.getTask(taskId)
  }
}
