import {
  CheckCircle2,
  CirclePause,
  Download,
  ChevronRight,
  RotateCcw,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { analysisLocationUrl, readDashboardLocation } from '../../shared/analysisRoute'
import type { CodexUsageWindow } from '../../shared/codexUsage'
import { ScreenFooter, ScreenHeading } from './Layout'
import { partitionEvidenceReferences, verificationEvidenceGroups } from '../../shared/evidencePresentation'
import {
  advanceAnalysisPhase,
  completePhase2AndRequestFinalSummary,
  createNextRound,
  decideInvestigationCycle,
  downloadAnalysisMarkdown,
  getInvestigationCycle,
  getSummarySnapshot,
  branchFromHistory,
  retryPhase3Summary,
} from '../services/analysisTaskService'
import type {
  AnalysisRound,
  AnalysisTask,
  InvestigationCycle,
  InvestigationDecision,
  PhaseItem,
  RecommendationLevel,
  SummarySnapshot,
} from '../types'
import { SplunkSearchHistory } from './SplunkSearchHistory'
import { TaskStatusBadge } from './StatusBadge'

const recommendationStyles: Record<RecommendationLevel, string> = {
  high: 'border-rose-400/20 bg-rose-400/[.06] text-rose-200',
  medium: 'border-amber-400/20 bg-amber-400/[.06] text-amber-200',
  low: 'border-slate-400/15 bg-slate-400/[.05] text-slate-300',
}

const recommendationLabels: Record<RecommendationLevel, string> = { high: '高', medium: '中', low: '低' }

const cycleStatusLabels: Record<InvestigationCycle['status'] | 'unselected', string> = {
  unselected: '未調査',
  active: '調査中',
  held: '保留中',
  closed: '調査終了',
  summarizing: '総評処理中',
  summarized: '総評完了',
}

const detailLabels: Record<string, string> = {
  assessment: '総合評価',
  communicationTrend: '通信傾向',
  anomalyAssessment: '異常性の評価',
  relatedEvents: '関連イベント',
  detailRecommendationReason: '推奨理由',
  attackAssessment: '攻撃・不審操作の成功可否',
  correlation: '証拠の相関',
  timeline: '主要な攻撃時系列',
  impact: '確認された被害・影響',
  webDefacementRelation: 'Web改ざんとの関係',
  recommendedActions: '追加の証拠・推奨調査',
}

interface CycleDetail { rounds: AnalysisRound[]; decisions: InvestigationDecision[] }
interface SnapshotPayload {
  scope?: { type?: string; cycleId?: string; throughRoundNumber?: number }
  cycles?: Array<{ cycle?: { id?: string; candidateId?: string }; candidate?: { id?: string; title?: string; overview?: string }; rounds?: unknown[] }>
}
interface ProvenancedValue { roundNumber: number; value: string }

function EvidenceList({ title, values, tone }: { title: string; values: string[]; tone: string }) {
  return <div><p className={`text-[11px] font-medium ${tone}`}>{title}</p><div className="mt-2 space-y-1.5">{values.length ? values.map((value, index) => <p key={`${index}-${value}`} className="text-[11px] leading-relaxed text-slate-400">• {value}</p>) : <p className="text-[11px] text-slate-700">なし</p>}</div></div>
}

function ProvenancedList({ title, values, tone }: { title: string; values: ProvenancedValue[]; tone: string }) {
  return <div className="rounded-xl border border-white/[.07] bg-black/10 p-4"><p className={`text-[11px] font-medium ${tone}`}>{title}</p><div className="mt-3 space-y-2">{values.length ? values.map((entry, index) => <div key={`${entry.roundNumber}-${index}-${entry.value}`} className="flex gap-2"><span className="code-chip h-fit shrink-0">R{entry.roundNumber}</span><p className="text-[11px] leading-relaxed text-slate-400">{entry.value}</p></div>) : <p className="text-[11px] text-slate-700">記録なし</p>}</div></div>
}

function EvidenceSearch({ reference, task }: { reference: PhaseItem['evidenceRefs'][number]; task: AnalysisTask }) {
  const search = task.searches?.find((entry) => entry.resultId === reference.resultId)
  if (!search) return <div className="rounded-lg border border-amber-400/15 bg-amber-400/[.035] p-3"><p className="text-[11px] font-medium text-amber-200">MCP result #{reference.resultId}</p><p className="mt-1 text-[10px] text-amber-100/55">根拠参照はありますが、対応する検索実行記録をこのタスクから取得できませんでした。</p></div>
  const description = reference.note ?? 'このSPLで確認できる内容は構造化データに記録されていません。'
  const effectLabel = reference.effect === 'contradicts' ? '判断を否定' : reference.effect === 'limits' ? '判断範囲を限定' : reference.effect === 'supports' ? '判断を裏付け' : '作用未記録'
  const relationshipLabel = reference.relationship === 'direct' ? '直接根拠' : reference.requiredForConclusion === true ? '補助根拠・検証に必須' : reference.requiredForConclusion === false ? '補助根拠・任意' : '補助根拠・必須性未記録'
  return <details className="rounded-lg border border-white/[.08] bg-black/15 p-3">
    <summary className="cursor-pointer list-none"><div className="flex flex-wrap items-center justify-between gap-2"><div><div className="flex flex-wrap items-center gap-2"><p className="font-mono text-[11px] font-semibold text-violet-200">{search.splNumber}</p><span className="code-chip">{relationshipLabel}</span><span className="code-chip">{effectLabel}</span></div><p className="mt-1 text-[10px] leading-relaxed text-slate-500">{description}</p></div><span className="code-chip">MCP result #{reference.resultId}</span></div></summary>
    <div className="mt-4 border-t border-white/[.06] pt-4"><SplunkSearchHistory searches={[search]} results={task.results ?? []} title="実行済みSPLと保存結果" /></div>
  </details>
}

function FindingEvidence({ finding, task }: { finding: PhaseItem; task: AnalysisTask }) {
  const { direct, requiredSupporting, optionalSupporting } = partitionEvidenceReferences(finding.evidenceRefs)
  const verificationGroups = verificationEvidenceGroups(finding.evidenceRefs)
  const legacySupportingCount = requiredSupporting.filter((reference) => reference.requiredForConclusion === undefined).length
  return <article className="rounded-xl border border-white/[.07] bg-white/[.018] p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h5 className="text-xs font-semibold text-slate-200">{finding.title}</h5><p className="mt-2 text-[11px] leading-relaxed text-slate-400">{finding.overview}</p></div><span className={`rounded border px-2 py-0.5 text-[9px] ${recommendationStyles[finding.recommendation]}`}>優先度 {recommendationLabels[finding.recommendation]}</span></div>
    <div className="mt-4 grid gap-4 border-t border-white/[.06] pt-4 lg:grid-cols-3"><EvidenceList title="事実" values={finding.facts} tone="text-emerald-300" /><EvidenceList title="推論" values={finding.inferences} tone="text-amber-300" /><EvidenceList title="未確認" values={finding.unverified} tone="text-slate-400" /></div>
    {verificationGroups.length > 0 ? <div className="mt-5"><div className="flex flex-wrap items-end justify-between gap-2"><div><p className="detail-label">結論を再検証する根拠SPL</p><p className="mt-1 text-[10px] leading-relaxed text-slate-600">固定件数ではなく、この結論の再現に必要と記録された実行済み検索を一組で表示します。</p></div><span className="code-chip">直接 {direct.length}件 / 検証表示する補助 {requiredSupporting.length}件</span></div>{legacySupportingCount > 0 && <p className="mt-3 rounded-lg border border-amber-400/15 bg-amber-400/[.03] p-3 text-[10px] leading-relaxed text-amber-100/60">既存データの補助根拠 {legacySupportingCount}件は必須性が未記録です。必要な根拠を欠落させないため、通常の検証セットに含めています。</p>}<div className="mt-3 space-y-3">{verificationGroups.map((group, groupIndex) => <section key={group.id} className="rounded-xl border border-sky-400/10 bg-sky-400/[.02] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] font-semibold text-sky-200">検証根拠セット {groupIndex + 1}</p>{group.id !== 'verification-set' && <span className="code-chip">{group.id}</span>}</div><div className="mt-3 space-y-2">{group.references.map((reference) => <EvidenceSearch key={`${group.id}-${reference.relationship}-${reference.resultId}`} reference={reference} task={task} />)}</div></section>)}</div>{direct.length === 0 && <p className="mt-3 rounded-lg border border-amber-400/15 bg-amber-400/[.035] p-3 text-[10px] text-amber-200">直接根拠はなく、検証表示する補助根拠だけで構成されています。確定事項として扱う前に内容を確認してください。</p>}</div> : <p className="mt-5 rounded-lg border border-amber-400/15 bg-amber-400/[.035] p-3 text-[11px] text-amber-200">根拠未確認：この発見事項には、結論を再検証できる根拠参照がありません。</p>}
    {optionalSupporting.length > 0 && <details className="mt-3 rounded-lg border border-white/[.07] p-3"><summary className="cursor-pointer text-[10px] font-medium text-slate-400">追加の補助根拠（任意と明示）{optionalSupporting.length}件</summary><div className="mt-3 space-y-2">{optionalSupporting.map((reference) => <EvidenceSearch key={`supporting-${reference.resultId}`} reference={reference} task={task} />)}</div></details>}
  </article>
}

function DetailsFields({ details }: { details: PhaseItem['details'] }) {
  const entries = Object.entries(details)
  if (!entries.length) return null
  return <details className="mt-4 rounded-lg border border-white/[.07] p-3" open><summary className="cursor-pointer text-[10px] font-medium text-slate-400">構造化された評価・時系列・影響</summary><div className="mt-3 grid gap-3 sm:grid-cols-2">{entries.map(([key, value]) => <div key={key} className="rounded-lg bg-black/15 p-3"><p className="detail-label">{detailLabels[key] ?? key}</p>{Array.isArray(value) ? <div className="mt-2 space-y-1">{value.length ? value.map((entry, index) => <p key={`${key}-${index}`} className="text-[10px] leading-relaxed text-slate-400">• {entry}</p>) : <p className="text-[10px] text-slate-700">なし</p>}</div> : <p className="mt-2 whitespace-pre-wrap text-[10px] leading-relaxed text-slate-400">{value}</p>}</div>)}</div></details>
}

function CurrentResults({ rounds, tasks, onRound }: { rounds: AnalysisRound[]; tasks: AnalysisTask[]; onRound: (roundNumber: number) => void }) {
  const taskFor = (round: AnalysisRound) => tasks.find((task) => task.id === round.taskId)
  const collect = (kind: 'facts' | 'inferences' | 'unverified'): ProvenancedValue[] => {
    const byText = new Map<string, ProvenancedValue>()
    for (const round of rounds) {
      const task = taskFor(round)
      const recorded = kind === 'facts' ? task?.phaseFacts : kind === 'inferences' ? task?.phaseInferences : task?.phaseUnverified
      const fallback = kind === 'facts' ? round.findings : kind === 'inferences' ? round.hypotheses : round.unresolved
      for (const value of recorded?.length ? recorded : fallback) byText.set(value, { roundNumber: round.roundNumber, value })
    }
    return [...byText.values()].sort((left, right) => right.roundNumber - left.roundNumber)
  }
  const corrections = rounds.flatMap((round) => [...round.contradictions, ...round.resolvedQuestions].map((value) => ({ roundNumber: round.roundNumber, value }))).sort((left, right) => right.roundNumber - left.roundNumber)
  const latestRound = rounds.at(-1)
  const latestTask = latestRound ? taskFor(latestRound) : undefined
  const latestValues = (kind: 'facts' | 'inferences' | 'unverified'): ProvenancedValue[] => {
    if (!latestRound) return []
    const recorded = kind === 'facts' ? latestTask?.phaseFacts : kind === 'inferences' ? latestTask?.phaseInferences : latestTask?.phaseUnverified
    const fallback = kind === 'facts' ? latestRound.findings : kind === 'inferences' ? latestRound.hypotheses : latestRound.unresolved
    return (recorded?.length ? recorded : fallback).map((value) => ({ roundNumber: latestRound.roundNumber, value }))
  }
  return <section className="panel p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="section-title">現在までの分析結果</h3><p className="section-description">保存済みの各Roundを分類別に表示。画面側で新しい結論は生成していません。</p></div><span className="code-chip">{rounds.length} Round</span></div>
    {corrections.length > 0 && <div className="mt-5 rounded-xl border border-amber-400/20 bg-amber-400/[.045] p-4"><p className="text-[11px] font-semibold text-amber-200">後続Roundの訂正・解消記録</p><p className="mt-1 text-[10px] leading-relaxed text-amber-100/55">旧判断との構造化リンクがないため自動で上書きせず、後続の訂正記録を優先して確認できるよう表示しています。</p><div className="mt-3 space-y-2">{corrections.map((entry, index) => <button type="button" key={`${entry.roundNumber}-${index}-${entry.value}`} onClick={() => onRound(entry.roundNumber)} className="flex w-full gap-2 rounded-lg border border-amber-400/10 bg-black/10 p-2.5 text-left transition-colors hover:border-amber-400/25"><span className="code-chip h-fit shrink-0">R{entry.roundNumber}</span><span className="text-[10px] leading-relaxed text-slate-400">{entry.value}</span></button>)}</div></div>}
    <p className="mt-5 text-[10px] font-medium text-slate-500">最新Round {latestRound?.roundNumber ?? 'なし'} の保存済み分類</p><div className="mt-3 grid gap-4 lg:grid-cols-3"><ProvenancedList title="最新Roundの事実" values={latestValues('facts')} tone="text-emerald-300" /><ProvenancedList title="最新Roundの推論" values={latestValues('inferences')} tone="text-amber-300" /><ProvenancedList title="最新Roundの未確認事項" values={latestValues('unverified')} tone="text-slate-400" /></div>
    {rounds.length > 1 && <details className="mt-5 rounded-xl border border-white/[.07] bg-black/10 p-4"><summary className="cursor-pointer text-[11px] font-medium text-slate-400">過去Roundの分類記録を確認</summary><p className="mt-2 text-[10px] leading-relaxed text-slate-600">訂正前・否定前の判断を含む履歴です。現在の確定事項としてではなく、上の訂正記録とRound番号を併せて確認してください。</p><div className="mt-4 grid gap-4 lg:grid-cols-3"><ProvenancedList title="事実として記録された履歴" values={collect('facts')} tone="text-emerald-300" /><ProvenancedList title="推論として記録された履歴" values={collect('inferences')} tone="text-amber-300" /><ProvenancedList title="未確認として記録された履歴" values={collect('unverified')} tone="text-slate-400" /></div></details>}
  </section>
}

function RoundList({ rounds, tasks, selectedRoundId, onSelect }: {
  rounds: AnalysisRound[]
  tasks: AnalysisTask[]
  selectedRoundId: string | undefined
  onSelect: (roundNumber: number) => void
}) {
  const tasksById = new Map(tasks.map((task) => [task.id, task]))
  return <nav aria-labelledby="round-list-heading" className="min-w-0">
    <h2 id="round-list-heading" className="field-label">ラウンド一覧 <span className="ml-auto tabular-nums">{rounds.length} 件</span></h2>
    <ol className="ruled-list">
      {[...rounds].reverse().map((round) => {
        const task = tasksById.get(round.taskId)
        const selected = selectedRoundId === round.id
        return <li key={round.id} className="ruled-entry">
          <button type="button" aria-pressed={selected} onClick={() => onSelect(round.roundNumber)} className="ruled-entry-heading">
            <span className="ruled-title">Round {round.roundNumber}</span>
            <span className="paper-label">{selected ? '表示中' : '結果を見る'}<ChevronRight size={14} aria-hidden="true" /></span>
          </button>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {task && <TaskStatusBadge status={task.status} />}
            <p className="min-w-0 break-words text-sm leading-6 text-[var(--text-secondary)]">{round.purpose}</p>
          </div>
        </li>
      })}
    </ol>
  </nav>
}

function RoundHighlights({ title, entries, tone }: { title: string; entries: string[]; tone: string }) {
  return <section className="border-t border-white/15 pt-3">
    <h4 className={`border-l-2 pl-2 text-sm font-semibold ${tone}`}>{title}</h4>
    {entries.length > 0 ? <ul className="mt-2 list-disc space-y-2 pl-4 text-sm leading-6 text-[var(--text-secondary)]">
      {entries.map((entry, index) => <li key={index} className="whitespace-pre-wrap break-words">{entry}</li>)}
    </ul> : <p className="mt-2 text-sm text-[var(--text-muted)]">記録なし</p>}
  </section>
}

function RoundResult({ round, task, busy, onRetry }: {
  round: AnalysisRound
  task?: AnalysisTask
  busy: boolean
  onRetry: (taskId: string) => void
}) {
  const findings = task?.phaseItems ?? []
  const searches = task?.searches ?? []
  const newFindings = round.newFindings.length ? round.newFindings : task?.phaseFacts?.length ? task.phaseFacts : round.findings
  return <section aria-label={`Round ${round.roundNumber} の結果と根拠`} className="min-w-0 space-y-3 md:pt-4">
    {task && <details className="result-disclosure">
      <summary>使用した SPL</summary>
      <div className="result-disclosure-body space-y-3">
        {findings.map((finding) => <FindingEvidence key={finding.id} finding={finding} task={task} />)}
        <details className="workspace-disclosure rounded-lg border border-white/15">
          <summary><ChevronRight size={16} /><span>実行した全検索</span><span className="ml-auto text-xs">{searches.length} 件</span></summary>
          <div className="border-t border-white/15 p-4"><SplunkSearchHistory searches={searches} results={task.results ?? []} title="このラウンドの検索履歴" /></div>
        </details>
      </div>
    </details>}
    <details open className="result-disclosure">
      <summary>結果</summary>
      <div className="result-disclosure-body space-y-4">
        <div>
          <h2 className="section-title">Round {round.roundNumber} の結果</h2>
          {round.direction && (round.direction !== round.purpose || (round.roundNumber === 1 && task?.description === round.direction)) && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-[var(--text-muted)]"><span className="mr-2 font-medium">ユーザー指定の方向性</span>{round.direction}</p>}
        </div>
        {task?.status === 'failed' && <section className="rounded-lg border border-rose-300/40 bg-rose-400/10 p-4">
          <h3 className="text-sm font-semibold text-rose-200">{task.dispatchError ? 'ラウンドの起動に失敗' : '失敗理由'}</h3>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-rose-100">{task.error ?? task.dispatchError ?? '失敗理由は記録されていません。'}</p>
          <button type="button" disabled={busy} onClick={() => onRetry(task.id)} className="secondary-button mt-3 disabled:opacity-40"><RotateCcw size={16} />このラウンドを再実行</button>
        </section>}
        {task?.phaseSummary && <section className="rounded-lg border-l-2 border-[var(--accent)] bg-white/5 p-3">
          <h3 className="text-sm font-semibold text-white">結果のまとめ</h3>
          <p className="mt-2 whitespace-pre-wrap break-words text-base leading-7">{task.phaseSummary}</p>
        </section>}
        <RoundHighlights title="確認できたこと" entries={newFindings} tone="border-emerald-300 text-emerald-200" />
        <RoundHighlights title="解消・訂正した点" entries={[...round.resolvedQuestions, ...round.contradictions]} tone="border-amber-300 text-amber-200" />
        <RoundHighlights title="未確認事項" entries={round.unresolved} tone="border-slate-400 text-slate-100" />
      </div>
    </details>
  </section>
}

function AnalysisTarget({ candidate, status, children }: {
  candidate: PhaseItem
  status: string
  children: React.ReactNode
}) {
  return <aside className="min-w-0 space-y-4 md:pt-3">
    <div>
      <p className="field-label mb-2">分析対象</p>
      <h2 className="target-title">{candidate.title}</h2>
      <div className="mt-3 flex flex-wrap items-center gap-2"><span className="paper-label">優先度 {recommendationLabels[candidate.recommendation]}</span><span className="text-sm text-[var(--text-secondary)]">{status}</span></div>
    </div>
    {children}
  </aside>
}

function AdditionalAnalysis({ candidate, cycle, latestRound, tasks, busy, onSubmit, onHold }: {
  candidate: PhaseItem
  cycle: InvestigationCycle
  latestRound?: AnalysisRound
  tasks: AnalysisTask[]
  busy: boolean
  onSubmit: (input: { suggestionIds: string[]; direction: string }) => void
  onHold: () => void
}) {
  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<string[]>([])
  const [direction, setDirection] = useState('')
  const active = tasks.some((task) => ['queued', 'running', 'cancelling'].includes(task.status))
  const canDecide = !active && (cycle.status === 'active' || cycle.status === 'held')
  const canSubmit = latestRound && canDecide && (selectedSuggestionIds.length > 0 || direction.trim().length > 0)
  const submitLabel = cycle.status === 'held' ? 'この方向性で調査を再開' : '次のラウンドを登録'
  return <form className="requirements-layout" onSubmit={(event) => {
    event.preventDefault()
    if (canSubmit && !busy) onSubmit({ suggestionIds: selectedSuggestionIds, direction: direction.trim() })
  }}>
    <div className="min-w-0 space-y-3">
      <section className="input-card">
        <label htmlFor="round-direction" className="input-card-title">要件 {latestRound && <span className="text-sm font-medium">Round {latestRound.roundNumber + 1}</span>}</label>
        <textarea id="round-direction" value={direction} maxLength={4000} onChange={(event) => setDirection(event.target.value)} className="input-card-body input-card-entry" rows={9} placeholder="次のラウンドで確認したい内容を入力" />
      </section>
      {latestRound && latestRound.suggestions.length > 0 && <details className="result-disclosure">
        <summary>追加調査の候補</summary>
        <div className="result-disclosure-body space-y-3">
          {latestRound.suggestions.map((suggestion) => <label key={suggestion.id} className="flex cursor-pointer gap-3 rounded-lg border border-white/15 p-3">
            <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={selectedSuggestionIds.includes(suggestion.id)} onChange={() => setSelectedSuggestionIds((current) => current.includes(suggestion.id) ? current.filter((id) => id !== suggestion.id) : [...current, suggestion.id])} />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">{suggestion.title}<span className="paper-label">優先度 {recommendationLabels[suggestion.priority]}</span><span className="code-chip">ログ {suggestion.logAvailability}</span></span>
              <span className="mt-1 block break-words text-sm text-[var(--text-secondary)]">{suggestion.purpose} · {suggestion.reason}</span>
            </span>
          </label>)}
        </div>
      </details>}
    </div>
    <AnalysisTarget candidate={candidate} status={cycleStatusLabels[cycle.status]}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !canSubmit} className="framed-button requirement-action" aria-label={submitLabel}>{busy ? '登録中…' : 'Go!!'}</button>
        {canDecide && cycle.status === 'active' && <button type="button" disabled={busy} onClick={onHold} className="secondary-button"><CirclePause size={16} />保留</button>}
      </div>
      {active && <p className="text-sm text-[var(--text-secondary)]">現在のラウンドが完了すると追加分析を登録できます。</p>}
      {!active && !latestRound && <p className="text-sm text-[var(--text-secondary)]">ラウンド結果はまだありません。</p>}
      {cycle.status === 'held' && <p className="text-sm text-[var(--text-secondary)]">要件を指定すると保留中の調査を再開できます。</p>}
    </AnalysisTarget>
  </form>
}

function SummaryDetail({ task, snapshot, candidate, cycleTasks }: { task: AnalysisTask; snapshot?: SummarySnapshot; candidate: PhaseItem; cycleTasks: AnalysisTask[] }) {
  const payload = snapshot?.payload as SnapshotPayload | undefined
  const snapshotCycles = payload?.cycles ?? []
  const candidateIncluded = snapshotCycles.some((entry) => entry.candidate?.id === candidate.id || entry.cycle?.candidateId === candidate.id)
  const candidateCount = new Set(snapshotCycles.map((entry, index) => entry.candidate?.id ?? entry.cycle?.candidateId ?? `unknown-${index}`)).size
  const findings = cycleTasks.flatMap((roundTask) => (roundTask.phaseItems ?? []).map((finding) => ({ finding, roundTask })))
  const conclusion = task.phaseSummary ?? task.finalResponse
  return <section aria-labelledby="report-output" className="min-w-0 max-w-5xl space-y-4">
    <h2 id="report-output" className="report-rule">結果の出力</h2>
    {candidateIncluded && conclusion && <p className="whitespace-pre-wrap break-words text-base leading-8 text-white sm:text-lg">{conclusion}</p>}
    {task.error && <p className="whitespace-pre-wrap break-words rounded-lg border border-rose-300/40 bg-rose-400/10 p-4 text-sm text-rose-100">{task.error}</p>}
    {!snapshot ? <p className="text-sm text-[var(--text-secondary)]">固定スナップショットの対象範囲を確認しています。</p>
      : !candidateIncluded ? <p className="text-sm text-amber-100">この候補は総評の対象に含まれていません。</p>
      : <p className="text-sm text-[var(--text-muted)]">{candidateCount} 候補・{snapshotCycles.length} 調査サイクルの総評</p>}
    {!conclusion && task.status === 'queued' && <p className="text-sm">総評の開始待ちです。</p>}
    {!conclusion && task.status === 'running' && <p className="text-sm">総評を処理中です。</p>}
    {!conclusion && task.status === 'completed' && <p className="text-sm">保存された総評の本文はありません。</p>}
    {candidateIncluded && <>
      <div className="grid gap-4 sm:grid-cols-3">
        <RoundHighlights title="確認された事実・影響" entries={task.phaseFacts ?? []} tone="border-emerald-300 text-emerald-200" />
        <RoundHighlights title="推論" entries={task.phaseInferences ?? []} tone="border-amber-300 text-amber-200" />
        <RoundHighlights title="未確認事項" entries={task.phaseUnverified ?? []} tone="border-slate-400 text-slate-100" />
      </div>
      {(task.phaseItems ?? []).map((item) => <article key={item.id} className="panel space-y-3 p-4">
        <h3 className="section-title">{item.title}</h3>
        <p className="break-words text-sm leading-6">{item.overview}</p>
        <div className="grid gap-3 sm:grid-cols-3"><EvidenceList title="事実" values={item.facts} tone="text-emerald-200" /><EvidenceList title="推論" values={item.inferences} tone="text-amber-200" /><EvidenceList title="未確認" values={item.unverified} tone="text-slate-200" /></div>
        <DetailsFields details={item.details} />
      </article>)}
      <details className="result-disclosure">
        <summary>総評の根拠 SPL</summary>
        <div className="result-disclosure-body space-y-3">
          {findings.length ? findings.map(({ finding, roundTask }) => <FindingEvidence key={`${roundTask.id}-${finding.id}`} finding={finding} task={roundTask} />) : <p className="text-sm text-[var(--text-secondary)]">参照可能な構造化根拠がありません。</p>}
        </div>
      </details>
    </>}
  </section>
}

export function PhaseWorkflow({ tasks, cycles, usage, onReturnToTasks, onGoHome }: {
  tasks: AnalysisTask[]
  cycles: InvestigationCycle[]
  usage: CodexUsageWindow[]
  onReturnToTasks: (id?: string) => void
  onGoHome: () => void
}) {
  const roots = useMemo(() => tasks.filter((task) => task.isLive && (task.phase ?? 1) === 1).sort((left, right) => right.createdAt.localeCompare(left.createdAt)), [tasks])
  const [location, setLocation] = useState(() => readDashboardLocation(window.location.href))
  const [details, setDetails] = useState<Record<string, CycleDetail>>({})
  const [snapshotState, setSnapshotState] = useState<{ snapshotId: string; snapshot?: SummarySnapshot }>({ snapshotId: '' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const root = location.rootId ? roots.find((task) => task.id === location.rootId) : roots[0]
  const items = root?.phaseItems ?? []
  const rootCycles = useMemo(() => root ? cycles.filter((cycle) => cycle.rootTaskId === root.id) : [], [cycles, root])
  const candidate = items.find((item) => item.id === location.candidateId)
  const candidateCycles = useMemo(() => candidate ? rootCycles.filter((cycle) => cycle.candidateId === candidate.id).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)) : [], [candidate, rootCycles])
  const selectedCycle = location.cycleId ? candidateCycles.find((cycle) => cycle.id === location.cycleId) : candidateCycles[0]
  const selectedDetail = selectedCycle ? details[selectedCycle.id] : undefined
  const sortedRounds = useMemo(() => [...(selectedDetail?.rounds ?? [])].sort((left, right) => left.roundNumber - right.roundNumber), [selectedDetail])
  const selectedRound = sortedRounds.find((round) => round.roundNumber === location.roundNumber) ?? sortedRounds.at(-1)
  const latestRound = sortedRounds.at(-1)
  const latestRoundTask = tasks.find((task) => task.id === latestRound?.taskId)
  const visibleRoundIds = new Set(sortedRounds.map((round) => round.taskId))
  const cycleTasks = selectedCycle ? tasks.filter((task) => task.phase === 2 && (task.cycleId === selectedCycle.id || visibleRoundIds.has(task.id))) : []
  const candidateCycleIds = new Set(candidateCycles.map((cycle) => cycle.id))
  const candidateCycleTasks = tasks.filter((task) => task.cycleId && candidateCycleIds.has(task.cycleId) && task.phase === 2)
  const selectedRoundTask = selectedRound ? tasks.find((task) => task.id === selectedRound.taskId) : undefined
  const summaryTask = root ? tasks.filter((task) => {
    const selection = task.inheritedSelection as { scope?: unknown } | undefined
    return task.rootTaskId === root.id && task.phase === 3 && selection?.scope !== 'round_checkpoint'
  }).sort((left, right) => right.createdAt.localeCompare(left.createdAt) || (right.retryAttempt ?? 0) - (left.retryAttempt ?? 0))[0] : undefined
  const summarySnapshot = snapshotState.snapshotId === summaryTask?.snapshotId ? snapshotState.snapshot : undefined

  function navigate(patch: Parameters<typeof analysisLocationUrl>[1], scrollToTop = true) {
    if (readDashboardLocation(window.location.href).page !== 'analysis') return
    const next = analysisLocationUrl(window.location.href, patch)
    window.history.pushState(null, '', next)
    setLocation(readDashboardLocation(next))
    setMessage('')
    if (scrollToTop) window.scrollTo({ top: 0 })
  }

  useEffect(() => {
    const syncLocation = () => {
      setLocation(readDashboardLocation(window.location.href))
      setMessage('')
    }
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])

  useEffect(() => {
    let active = true
    if (!rootCycles.length) return
    void Promise.all(rootCycles.map((cycle) => getInvestigationCycle(cycle.id))).then((values) => {
      if (active) setDetails(Object.fromEntries(values.map((value) => [value.cycle.id, { rounds: value.rounds, decisions: value.decisions }])))
    }).catch(() => { if (active) setDetails({}) })
    return () => { active = false }
  }, [rootCycles])

  useEffect(() => {
    let active = true
    if (!summaryTask?.snapshotId) return
    const snapshotId = summaryTask.snapshotId
    void getSummarySnapshot(snapshotId).then((snapshot) => { if (active) setSnapshotState({ snapshotId, snapshot }) }).catch(() => { if (active) setSnapshotState({ snapshotId }) })
    return () => { active = false }
  }, [summaryTask?.snapshotId])

  async function runAction(action: () => Promise<unknown>, success: string) {
    setBusy(true); setMessage('')
    try { await action(); setMessage(success) } catch (error) { setMessage(error instanceof Error ? error.message : '操作に失敗しました。') } finally { setBusy(false) }
  }

  async function startDetail(direction: string) {
    if (!root || !candidate) return
    await runAction(async () => {
      const result = await advanceAnalysisPhase(root.id, [candidate.id], direction)
      const createdCycle = result.cycles.find((cycle) => cycle.candidateId === candidate.id)
      if (createdCycle) navigate({ rootId: root.id, candidateId: candidate.id, cycleId: createdCycle.id, roundNumber: null, view: 'round' })
    }, 'Round 1 の詳細分析を登録しました。')
  }

  const goToTasks = () => onReturnToTasks(root?.id)
  if (!root || !candidate) return <div className="screen-page">
    <ScreenHeading title="分析要件" usage={usage} />
    <p className="text-base text-[var(--text-secondary)]">{location.candidateId ? '指定された候補を表示できません。' : 'タスク結果から詳細分析する候補を選んでください。'}</p>
    <ScreenFooter onBack={goToTasks} onHome={onGoHome} />
  </div>

  const phase2Active = tasks.some((task) => task.rootTaskId === root.id && task.phase === 2 && ['queued', 'running', 'cancelling'].includes(task.status))
  const hasOpenCycle = rootCycles.some((cycle) => cycle.status === 'active' || cycle.status === 'held' || !cycle.summaryTaskId)
  const canCompletePhase2 = rootCycles.length > 0 && !phase2Active && (!summaryTask || hasOpenCycle)
  const allRounds = Object.values(details).flatMap((detail) => detail.rounds)
  const globalLatestRound = [...allRounds].sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.roundNumber - left.roundNumber)[0]
  const isGlobalLatestRound = selectedRound?.id === globalLatestRound?.id

  function selectRound(roundNumber: number) {
    navigate({ cycleId: selectedCycle?.id, roundNumber, view: 'round' }, false)
  }

  function retryRound(taskId: string) {
    if (window.confirm('失敗したラウンドを再実行しますか？ これまでの結果は履歴に残ります。')) {
      void runAction(async () => {
        const result = await branchFromHistory(taskId, { action: 'replay' })
        navigate({ cycleId: result.cycle.id, roundNumber: null, view: 'round' })
      }, 'このラウンドの再実行を登録しました。')
    }
  }

  const finishAnalysis = async () => {
    if (!window.confirm(`「${root.instruction}」の全${rootCycles.length}調査サイクルを終了して、総評を作成しますか？`)) return
    await runAction(async () => {
      await completePhase2AndRequestFinalSummary(root.id)
      navigate({ view: 'report' })
    }, '総評の作成を受け付けました。')
  }

  const candidateData = candidate.candidate
  const currentStatus = selectedCycle?.status ?? 'unselected'
  const view = location.view ?? (selectedCycle ? 'round' : 'requirements')
  const canStartDetail = root.status === 'completed' && Boolean(candidate.selector)
  const title = view === 'report' ? `${candidate.title} 結果` : view === 'round' ? candidate.title : '分析要件'
  const status = view === 'report' ? summaryTask?.status : view === 'round' ? selectedRoundTask?.status : latestRoundTask?.status ?? root.status
  const goBack = view === 'report' || (view === 'requirements' && selectedCycle) ? () => navigate({ view: 'round' }) : goToTasks

  function retrySummary(taskId: string) {
    if (window.confirm('失敗した総評を、同じ固定スナップショットから再実行しますか？')) {
      void runAction(() => retryPhase3Summary(taskId), '総評の再実行を登録しました。')
    }
  }

  return <div className="screen-page">
    <ScreenHeading title={title} status={status && <TaskStatusBadge status={status} />} usage={usage} />
    {message && <p role="status" className="panel p-4 text-sm">{message}</p>}

    {view !== 'report' && candidateCycles.length > 1 && <div className="flex flex-wrap gap-2">
      {candidateCycles.map((cycle, index) => {
        const launchFailed = cycle.status === 'active' && tasks.some((task) => task.cycleId === cycle.id && task.roundNumber === cycle.currentRound && !task.retryTargetTaskId && task.status === 'failed' && task.dispatchError)
        return <button type="button" key={cycle.id} onClick={() => navigate({ cycleId: cycle.id, roundNumber: null, view: 'round' })} aria-pressed={selectedCycle?.id === cycle.id} className={selectedCycle?.id === cycle.id ? 'primary-button' : 'secondary-button'}>{cycle.parentCycleId ? `分岐 ${candidateCycles.length - index}` : '最初の分析'} · {launchFailed ? '起動失敗' : cycleStatusLabels[cycle.status]}</button>
      })}
    </div>}

    {view === 'requirements' && (selectedCycle
      ? <AdditionalAnalysis candidate={candidate} key={`${selectedCycle.id}-${latestRound?.id ?? 'pending'}`} cycle={selectedCycle} latestRound={latestRound} tasks={cycleTasks} busy={busy} onSubmit={(input) => void runAction(async () => {
          await createNextRound(selectedCycle.id, input)
          navigate({ cycleId: selectedCycle.id, roundNumber: null, view: 'round' })
        }, '追加分析をキューに登録しました。')} onHold={() => void runAction(() => decideInvestigationCycle(selectedCycle.id, 'hold'), 'この候補の調査を保留しました。')} />
      : <form key={candidate.id} className="requirements-layout" onSubmit={(event) => {
          event.preventDefault()
          if (!busy && canStartDetail) {
            const direction = String(new FormData(event.currentTarget).get('direction') ?? '').trim()
            void startDetail(direction)
          }
        }}>
          <div className="min-w-0 space-y-3">
            <section className="input-card">
              <h2 className="input-card-title">要件 <span className="text-sm font-medium">Round 1</span></h2>
              <div className="input-card-body initial-requirements">
                <p className="whitespace-pre-wrap break-words text-base leading-7">{candidateData?.detectionReason ?? candidate.overview}</p>
                <dl className="mt-4 grid gap-3 border-t border-black/20 pt-3 text-sm sm:grid-cols-2">
                  <div><dt className="font-semibold">送信元 / 宛先</dt><dd className="mt-1 break-words">{candidateData?.sourceIps.join(', ') || '未取得'} / {candidateData?.destinationIps.join(', ') || '未取得'}</dd></div>
                  <div><dt className="font-semibold">検出時間帯</dt><dd className="mt-1 break-words">{candidateData?.startTime ?? '未取得'} ～ {candidateData?.endTime ?? '未取得'}</dd></div>
                </dl>
                <label className="mt-5 block space-y-2 border-t border-black/20 pt-4">
                  <span className="field-label">重点的に分析してほしいこと <span className="font-normal">（任意）</span></span>
                  <textarea name="direction" maxLength={4000} rows={5} className="input-field" placeholder="例：短時間にアクセスが集中したURIと、その直後の通信の関連を確認する" />
                </label>
              </div>
            </section>
            <details className="result-disclosure"><summary>初期分析の根拠 SPL</summary><div className="result-disclosure-body"><FindingEvidence finding={candidate} task={root} /></div></details>
          </div>
          <AnalysisTarget candidate={candidate} status={cycleStatusLabels[currentStatus]}>
            <button type="submit" disabled={busy || !canStartDetail} className="framed-button requirement-action" aria-label="詳細分析を開始">{busy ? '登録中…' : 'Go!!'}</button>
            {!canStartDetail && <p className="text-sm text-amber-100">{!candidate.selector ? '検証済みの検索条件がありません。' : '初期分析が完了すると開始できます。'}</p>}
          </AnalysisTarget>
        </form>
    )}

    {view === 'round' && (selectedRound
      ? <div className="space-y-4">
          <div className="result-layout">
            <RoundList rounds={sortedRounds} tasks={cycleTasks} selectedRoundId={selectedRound.id} onSelect={selectRound} />
            <RoundResult key={selectedRound.id} round={selectedRound} task={selectedRoundTask} busy={busy} onRetry={retryRound} />
          </div>
          <details className="workspace-disclosure">
            <summary><ChevronRight size={16} /><span>これまでの分析結果</span></summary>
            <div className="result-disclosure-body"><CurrentResults rounds={sortedRounds} tasks={cycleTasks} onRound={selectRound} /></div>
          </details>
        </div>
      : <p className="text-base text-[var(--text-secondary)]">ラウンド結果を待っています。</p>
    )}

    {view === 'report' && (summaryTask
      ? <SummaryDetail task={summaryTask} snapshot={summarySnapshot} candidate={candidate} cycleTasks={candidateCycleTasks} />
      : <p className="text-base text-[var(--text-secondary)]">総評の登録を確認しています。</p>
    )}

    {view === 'report' && summaryTask && <div className="report-actions">
      {summaryTask.status === 'failed' && <button type="button" disabled={busy} onClick={() => retrySummary(summaryTask.id)} className="secondary-button"><RotateCcw size={16} />総評を再実行</button>}
      <button type="button" disabled={busy || !summaryTask.snapshotId || summaryTask.status !== 'completed'} onClick={() => void runAction(() => downloadAnalysisMarkdown(summaryTask.id), '総評をダウンロードしました。')} className="framed-button"><Download size={18} />結果のダウンロード</button>
    </div>}

    <ScreenFooter onBack={goBack} onHome={onGoHome}>
      {view === 'round' && summaryTask && <button type="button" onClick={() => navigate({ view: 'report' })} className="framed-button">最終結果を開く</button>}
      {view === 'round' && selectedRound && <>
        {selectedCycle && ['active', 'held'].includes(selectedCycle.status) && <button type="button" onClick={() => navigate({ view: 'requirements' })} className="secondary-button">追加分析の要件へ</button>}
        {isGlobalLatestRound && canCompletePhase2 && <button type="button" disabled={busy} onClick={() => void finishAnalysis()} className="framed-button"><CheckCircle2 size={18} />分析終了</button>}
      </>}
    </ScreenFooter>
  </div>
}
