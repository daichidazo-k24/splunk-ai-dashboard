import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CirclePause,
  Download,
  FileText,
  History,
  Layers3,
  ListChecks,
  LoaderCircle,
  RotateCcw,
  Search,
  SearchCheck,
  ShieldQuestion,
  Target,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { analysisLocationUrl, readDashboardLocation } from '../../shared/analysisRoute'
import { partitionEvidenceReferences, verificationEvidenceGroups } from '../../shared/evidencePresentation'
import {
  advanceAnalysisPhase,
  completePhase2AndRequestFinalSummary,
  createNextRound,
  decideInvestigationCycle,
  downloadSummaryMarkdown,
  getInvestigationCycle,
  getSummarySnapshot,
  listPhaseItems,
  requestRoundSummary,
  retryPhase2Task,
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

function Meta({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 bg-[#0a1527] p-3"><p className="detail-label">{label}</p><p className="mt-1.5 truncate text-[10px] text-slate-400" title={value}>{value}</p></div>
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

function CandidateRow({ item, cycleStatus, onOpen }: { item: PhaseItem; cycleStatus?: InvestigationCycle['status']; onOpen: () => void }) {
  const candidate = item.candidate
  const status = cycleStatusLabels[cycleStatus ?? item.investigationStatus]
  return <button type="button" onClick={onOpen} className="group block w-full rounded-xl border border-white/[.08] bg-white/[.018] p-4 text-left transition-colors hover:border-sky-400/25 hover:bg-sky-400/[.035] sm:p-5">
    <div className="flex items-start gap-3"><Target size={18} strokeWidth={1.5} className="mt-1 shrink-0 text-slate-500" /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[10px] text-sky-400">{item.id}</span><span className={`rounded border px-2 py-0.5 text-[9px] ${recommendationStyles[item.recommendation]}`}>優先度 {recommendationLabels[item.recommendation]}</span><span className="code-chip">{status}</span>{item.eventCount !== undefined && <span className="code-chip">{item.eventCount.toLocaleString()}件</span>}</div><h3 className="mt-2 text-sm font-medium text-slate-200 group-hover:text-white">{item.title}</h3><p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-slate-500">{candidate?.detectionReason ?? item.recommendationReason ?? item.overview}</p><div className="mt-4 grid gap-2 text-[10px] text-slate-600 sm:grid-cols-3"><p><span className="text-slate-700">送信元 / 宛先</span><br /><span className="font-mono text-slate-400">{candidate?.sourceIps.join(', ') || '未取得'} / {candidate?.destinationIps.join(', ') || '未取得'}</span></p><p><span className="text-slate-700">検出時間帯</span><br /><span className="text-slate-400">{candidate?.startTime ?? '未取得'} ～ {candidate?.endTime ?? '未取得'}</span></p><p><span className="text-slate-700">現在の分析状況</span><br /><span className="text-slate-400">{status}</span></p></div></div><ChevronRight size={16} strokeWidth={1.5} className="mt-2 shrink-0 text-slate-700 transition-colors group-hover:text-sky-300" /></div>
  </button>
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

function AdditionalAnalysis({ cycle, latestRound, tasks, busy, onSubmit, onHold, onFinish }: { cycle: InvestigationCycle; latestRound?: AnalysisRound; tasks: AnalysisTask[]; busy: boolean; onSubmit: (input: { suggestionIds: string[]; direction: string }) => void; onHold: () => void; onFinish: () => void }) {
  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<string[]>([])
  const [direction, setDirection] = useState('')
  const active = tasks.some((task) => ['queued', 'running', 'cancelling'].includes(task.status))
  const canDecide = !active && (cycle.status === 'active' || cycle.status === 'held')
  const canSubmit = canDecide && (selectedSuggestionIds.length > 0 || direction.trim().length > 0)
  return <section className="panel p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="section-title">追加分析</h3><p className="section-description">最新Roundの提案と自由入力を組み合わせ、明示的に次Roundを作成します。</p></div>{canDecide && <div className="flex flex-wrap gap-2">{cycle.status === 'active' && <button type="button" disabled={busy} onClick={onHold} className="secondary-button"><CirclePause size={13} />保留</button>}<button type="button" disabled={busy} onClick={onFinish} className="secondary-button">この候補の調査を終了</button></div>}</div>
    {active && <p className="mt-4 rounded-lg border border-sky-400/15 bg-sky-400/[.035] p-3 text-[11px] text-sky-200">現在のRoundを処理中です。完了後に追加分析を指定できます。</p>}
    {!latestRound ? <p className="mt-4 rounded-lg border border-dashed border-white/10 p-5 text-center text-[11px] text-slate-600">Round結果はまだありません。</p> : <><p className="mt-5 text-[10px] text-slate-600">Round {latestRound.roundNumber} の結果に基づく候補</p><div className="mt-3 space-y-2">{latestRound.suggestions.map((suggestion) => <label key={suggestion.id} className="flex cursor-pointer gap-3 rounded-lg border border-white/[.07] p-3 transition-colors hover:border-white/15"><input type="checkbox" className="mt-1 accent-sky-400" checked={selectedSuggestionIds.includes(suggestion.id)} onChange={() => setSelectedSuggestionIds((current) => current.includes(suggestion.id) ? current.filter((id) => id !== suggestion.id) : [...current, suggestion.id])} /><span><span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-200">{suggestion.title}<span className={`rounded border px-1.5 py-0.5 text-[9px] ${recommendationStyles[suggestion.priority]}`}>{recommendationLabels[suggestion.priority]}</span><span className="code-chip">ログ: {suggestion.logAvailability}</span></span><span className="mt-1 block text-[10px] leading-relaxed text-slate-500">{suggestion.purpose} — {suggestion.reason}</span></span></label>)}{latestRound.suggestions.length === 0 && <p className="rounded-lg border border-dashed border-white/10 p-4 text-[10px] text-slate-600">提案された追加調査候補はありません。必要なら自由入力で指定できます。</p>}</div><textarea value={direction} maxLength={4000} onChange={(event) => setDirection(event.target.value)} className="input-field mt-3 min-h-24 resize-y" placeholder="候補への補足、または自由な追加分析方向性を入力" /><button type="button" disabled={busy || !canSubmit} onClick={() => onSubmit({ suggestionIds: selectedSuggestionIds, direction: direction.trim() })} className="primary-button mt-3 disabled:opacity-40">{busy ? <LoaderCircle size={14} className="animate-spin" /> : <ListChecks size={14} />}{cycle.status === 'held' ? 'この方向性で調査を再開' : 'この方向性で追加分析'}</button><p className="mt-2 text-[10px] text-slate-600">このボタンを押すまで新しいRoundは作成されません。failedタスクの再実行はRound内の再実行ボタンを使用します。</p></>}
  </section>
}

function SummaryDetail({ task, snapshot, candidate, cycleTasks, busy, onDownload, onRetry }: { task: AnalysisTask; snapshot?: SummarySnapshot; candidate: PhaseItem; cycleTasks: AnalysisTask[]; busy: boolean; onDownload: () => void; onRetry: () => void }) {
  const payload = snapshot?.payload as SnapshotPayload | undefined
  const snapshotCycles = payload?.cycles ?? []
  const snapshotReady = Boolean(snapshot)
  const candidateIncluded = snapshotCycles.some((entry) => entry.candidate?.id === candidate.id || entry.cycle?.candidateId === candidate.id)
  const candidateCount = new Set(snapshotCycles.map((entry, index) => entry.candidate?.id ?? entry.cycle?.candidateId ?? `unknown-${index}`)).size
  const scopeLabel = !snapshotReady ? '対象範囲を読み込み中' : `${candidateCount}候補・${snapshotCycles.length}調査サイクルのスナップショット`
  const findings = cycleTasks.flatMap((roundTask) => (roundTask.phaseItems ?? []).map((finding) => ({ finding, roundTask })))
  return <section className="panel border-violet-400/20 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h3 className="section-title text-violet-200">Phase 3：最終総評</h3><TaskStatusBadge status={task.status} /></div><p className="section-description">snapshot {task.snapshotId ?? '未取得'} · {scopeLabel}</p></div><div className="flex flex-wrap gap-2">{task.status === 'failed' && <button type="button" disabled={busy} onClick={onRetry} className="secondary-button disabled:opacity-40"><RotateCcw size={14} />総評を再実行</button>}<button type="button" disabled={busy || !task.snapshotId} onClick={onDownload} className="primary-button disabled:opacity-40"><Download size={14} />{task.status === 'completed' ? '最終総評.md' : '現時点レポート.md'}</button></div></div>
    <div className={`mt-5 rounded-xl border p-4 ${!snapshotReady ? 'border-white/10 bg-white/[.02]' : candidateIncluded ? candidateCount > 1 ? 'border-amber-400/20 bg-amber-400/[.04]' : 'border-emerald-400/15 bg-emerald-400/[.03]' : 'border-rose-400/20 bg-rose-400/[.04]'}`}><p className="text-[11px] font-semibold text-slate-200">総評の対象範囲</p><p className="mt-2 text-[10px] leading-relaxed text-slate-400">{!snapshotReady ? '固定スナップショットの対象範囲を確認しています。' : candidateIncluded ? candidateCount > 1 ? `この候補を含む${candidateCount}候補・${snapshotCycles.length}調査サイクルを統合した総評です。以下の総合結論を、この候補だけの専用結論として扱わないでください。` : `この固定スナップショットは現在の候補に属する${snapshotCycles.length}調査サイクルを対象にしています。` : '現在の候補はこの固定スナップショットに含まれていません。この総評を候補固有の結果として表示していません。'}</p>{snapshotCycles.length > 0 && <p className="mt-2 text-[10px] text-slate-600">対象: {snapshotCycles.map((entry) => entry.candidate?.title ?? entry.candidate?.id ?? '名称未取得').join(' / ')}</p>}</div>
    {candidateIncluded && <><div className="mt-5"><p className="detail-label">総合結論</p><p className="mt-2 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-300">{task.phaseSummary ?? task.finalResponse ?? (task.status === 'queued' ? '総評の開始待ちです。' : task.status === 'running' ? '総評を処理中です。' : '統合済み総評はありません。')}</p></div><div className="mt-5 grid gap-4 lg:grid-cols-3"><div className="rounded-xl border border-white/[.07] p-4"><EvidenceList title="確認された事実・影響" values={task.phaseFacts ?? []} tone="text-emerald-300" /></div><div className="rounded-xl border border-white/[.07] p-4"><EvidenceList title="推論" values={task.phaseInferences ?? []} tone="text-amber-300" /></div><div className="rounded-xl border border-white/[.07] p-4"><EvidenceList title="未確認・追加証拠が必要" values={task.phaseUnverified ?? []} tone="text-slate-400" /></div></div>{(task.phaseItems ?? []).length > 0 && <div className="mt-5 space-y-3"><p className="detail-label">Phase 3の構造化評価</p>{task.phaseItems!.map((item) => <article key={item.id} className="rounded-xl border border-white/[.07] bg-black/10 p-4"><h4 className="text-xs font-semibold text-slate-200">{item.title}</h4><p className="mt-2 text-[11px] leading-relaxed text-slate-400">{item.overview}</p><div className="mt-4 grid gap-4 lg:grid-cols-3"><EvidenceList title="事実" values={item.facts} tone="text-emerald-300" /><EvidenceList title="推論" values={item.inferences} tone="text-amber-300" /><EvidenceList title="未確認" values={item.unverified} tone="text-slate-400" /></div><DetailsFields details={item.details} /></article>)}</div>}<details className="mt-5 rounded-xl border border-violet-400/15 bg-violet-400/[.025] p-4"><summary className="cursor-pointer text-[11px] font-semibold text-violet-200">固定スナップショット内の重要根拠SPLを確認</summary><p className="mt-2 text-[10px] leading-relaxed text-slate-600">現在の候補のRoundで構造化されたdirect/supporting参照だけを表示します。Phase 3は新しいSplunk検索を実行しません。</p><div className="mt-4 space-y-3">{findings.map(({ finding, roundTask }) => <FindingEvidence key={`${roundTask.id}-${finding.id}`} finding={finding} task={roundTask} />)}{findings.length === 0 && <p className="text-[10px] text-amber-300">参照可能な構造化根拠がありません。</p>}</div></details></>}
    {task.error && <p className="mt-5 rounded-lg border border-rose-400/20 bg-rose-400/[.05] p-3 text-[11px] text-rose-200">{task.error}</p>}
  </section>
}

export function PhaseWorkflow({ tasks, cycles }: { tasks: AnalysisTask[]; cycles: InvestigationCycle[] }) {
  const roots = useMemo(() => tasks.filter((task) => task.isLive && (task.phase ?? 1) === 1).sort((left, right) => right.createdAt.localeCompare(left.createdAt)), [tasks])
  const [location, setLocation] = useState(() => readDashboardLocation(window.location.href))
  const [itemsState, setItemsState] = useState<{ rootId: string; items: PhaseItem[] }>({ rootId: '', items: [] })
  const [details, setDetails] = useState<Record<string, CycleDetail>>({})
  const [snapshotState, setSnapshotState] = useState<{ snapshotId: string; snapshot?: SummarySnapshot }>({ snapshotId: '' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [query, setQuery] = useState('')

  const root = roots.find((task) => task.id === location.rootId) ?? roots[0]
  const rootId = root?.id
  const rootUpdatedAt = root?.updatedAt
  const rootPhaseItemTotal = root?.phaseItemTotal
  const items = itemsState.rootId === rootId ? itemsState.items : []
  const itemsLoading = Boolean(rootId && itemsState.rootId !== rootId)
  const rootCycles = useMemo(() => root ? cycles.filter((cycle) => cycle.rootTaskId === root.id) : [], [cycles, root])
  const candidate = items.find((item) => item.id === location.candidateId)
  const candidateCycles = useMemo(() => candidate ? rootCycles.filter((cycle) => cycle.candidateId === candidate.id).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)) : [], [candidate, rootCycles])
  const selectedCycle = candidateCycles.find((cycle) => cycle.id === location.cycleId) ?? candidateCycles[0]
  const selectedDetail = selectedCycle ? details[selectedCycle.id] : undefined
  const sortedRounds = useMemo(() => [...(selectedDetail?.rounds ?? [])].sort((left, right) => left.roundNumber - right.roundNumber), [selectedDetail])
  const selectedRound = sortedRounds.find((round) => round.roundNumber === location.roundNumber) ?? sortedRounds.at(-1)
  const latestRound = sortedRounds.at(-1)
  const cycleTasks = selectedCycle ? tasks.filter((task) => task.cycleId === selectedCycle.id && task.phase === 2) : []
  const candidateCycleIds = new Set(candidateCycles.map((cycle) => cycle.id))
  const candidateCycleTasks = tasks.filter((task) => task.cycleId && candidateCycleIds.has(task.cycleId) && task.phase === 2)
  const selectedRoundTask = selectedRound ? tasks.find((task) => task.id === selectedRound.taskId) : undefined
  const checkpointTask = selectedRound && selectedCycle ? tasks.filter((task) => {
    const selection = task.inheritedSelection as { scope?: unknown; cycleId?: unknown; throughRoundNumber?: unknown } | undefined
    return task.phase === 3 && selection?.scope === 'round_checkpoint' && selection.cycleId === selectedCycle.id && selection.throughRoundNumber === selectedRound.roundNumber
  }).sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] : undefined
  const summaryTask = root ? tasks.filter((task) => {
    const selection = task.inheritedSelection as { scope?: unknown } | undefined
    return task.rootTaskId === root.id && task.phase === 3 && selection?.scope !== 'round_checkpoint'
  }).sort((left, right) => right.createdAt.localeCompare(left.createdAt) || (right.retryAttempt ?? 0) - (left.retryAttempt ?? 0))[0] : undefined
  const summarySnapshot = snapshotState.snapshotId === summaryTask?.snapshotId ? snapshotState.snapshot : undefined

  function navigate(patch: Parameters<typeof analysisLocationUrl>[1], replace = false) {
    const next = analysisLocationUrl(window.location.href, patch)
    window.history[replace ? 'replaceState' : 'pushState'](null, '', next)
    setLocation(readDashboardLocation(next))
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  useEffect(() => {
    const syncLocation = () => setLocation(readDashboardLocation(window.location.href))
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])

  useEffect(() => {
    let active = true
    if (!rootId) return
    async function loadAllItems() {
      const collected: PhaseItem[] = []
      for (;;) {
        const page = await listPhaseItems(rootId!, 100, collected.length)
        collected.push(...page.items)
        if (page.items.length === 0 || collected.length >= page.total) break
      }
      if (active) setItemsState({ rootId: rootId!, items: collected })
    }
    void loadAllItems().catch(() => { if (active) setItemsState({ rootId: rootId!, items: [] }) })
    return () => { active = false }
  }, [rootId, rootUpdatedAt, rootPhaseItemTotal])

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

  async function startDetail() {
    if (!root || !candidate) return
    setBusy(true); setMessage('')
    try {
      const result = await advanceAnalysisPhase(root.id, [candidate.id])
      const createdCycle = result.cycles.find((cycle) => cycle.candidateId === candidate.id)
      if (createdCycle) navigate({ rootId: root.id, candidateId: candidate.id, cycleId: createdCycle.id, roundNumber: null }, true)
      setMessage('Phase 2 Round 1を登録しました。既存の自動実行ワーカーが順番に分析します。')
    } catch (error) { setMessage(error instanceof Error ? error.message : '詳細分析を開始できませんでした。') } finally { setBusy(false) }
  }

  if (!root) return <section className="panel p-8 text-center"><Layers3 size={24} className="mx-auto text-slate-700" /><p className="mt-3 text-xs text-slate-500">Phase 1はPowerShell Codexから開始します。</p></section>

  const filteredItems = items.filter((item) => `${item.id} ${item.title} ${item.overview} ${item.candidate?.sourceIps.join(' ')} ${item.candidate?.destinationIps.join(' ')}`.toLowerCase().includes(query.toLowerCase()))
  const phase2Active = tasks.some((task) => task.rootTaskId === root.id && task.phase === 2 && ['queued', 'running', 'cancelling'].includes(task.status))
  const canCompletePhase2 = rootCycles.length > 0 && !phase2Active && !summaryTask
  const allRounds = Object.values(details).flatMap((detail) => detail.rounds)
  const globalLatestRound = [...allRounds].sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.roundNumber - left.roundNumber)[0]
  const isGlobalLatestRound = selectedRound?.id === globalLatestRound?.id

  if (!location.candidateId) return <section className="panel overflow-hidden"><div className="flex flex-col justify-between gap-4 border-b border-white/8 p-5 lg:flex-row lg:items-center"><div><div className="flex items-center gap-2"><SearchCheck size={17} className="text-sky-300" /><h2 className="section-title">Phase 1：不審通信候補</h2></div><p className="section-description">調査対象を選ぶと、その候補だけの詳細分析ページへ移動します。</p></div><select value={root.id} onChange={(event) => navigate({ rootId: event.target.value, candidateId: null, cycleId: null, roundNumber: null })} className="input-field max-w-xl py-2 text-xs">{roots.map((task) => <option key={task.id} value={task.id}>{task.instruction}</option>)}</select></div><div className="space-y-5 p-5 sm:p-6"><div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-center"><label className="relative"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600" /><input value={query} onChange={(event) => setQuery(event.target.value)} className="input-field pl-9" placeholder="候補ID・名称・IPで検索" /></label><span className="code-chip">{filteredItems.length} / {items.length}件</span></div><details className="rounded-xl border border-white/[.07] bg-black/10 p-4"><summary className="cursor-pointer text-[11px] font-medium text-slate-400">Phase 1初期調査の概要</summary><p className="mt-3 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-400">{root.phaseSummary ?? root.finalResponse ?? '構造化された初期調査概要はありません。'}</p><p className="mt-3 text-[10px] text-slate-600">対象: index={root.index} / {root.period}</p></details>{itemsLoading ? <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/10 p-10 text-xs text-slate-600"><LoaderCircle size={16} className="animate-spin" />候補を読み込み中</div> : filteredItems.length ? <div className="space-y-3">{filteredItems.map((item) => <CandidateRow key={item.id} item={item} cycleStatus={rootCycles.filter((cycle) => cycle.candidateId === item.id).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]?.status} onOpen={() => navigate({ rootId: root.id, candidateId: item.id, cycleId: null, roundNumber: null })} />)}</div> : <div className="rounded-xl border border-dashed border-white/10 p-10 text-center"><AlertTriangle size={20} className="mx-auto text-amber-300/60" /><p className="mt-3 text-xs text-slate-500">一致する候補はありません。候補0件も正常なPhase 1結果です。</p></div>}</div></section>

  if (itemsLoading) return <section className="panel flex min-h-72 items-center justify-center gap-2 text-xs text-slate-600"><LoaderCircle size={16} className="animate-spin" />調査対象を読み込み中</section>
  if (!candidate) return <section className="panel p-8 text-center"><AlertTriangle size={22} className="mx-auto text-amber-300" /><p className="mt-3 text-xs text-slate-400">URLで指定された不審通信候補は、このPhase 1タスクに存在しません。</p><button type="button" onClick={() => navigate({ rootId: root.id, candidateId: null, cycleId: null, roundNumber: null }, true)} className="secondary-button mt-4"><ArrowLeft size={13} />不審通信一覧へ戻る</button></section>

  const candidateData = candidate.candidate
  const currentStatus = selectedCycle?.status ?? 'unselected'
  return <div className="space-y-5">
    <button type="button" onClick={() => navigate({ rootId: root.id, candidateId: null, cycleId: null, roundNumber: null })} className="secondary-button"><ArrowLeft size={13} />不審通信一覧へ戻る</button>
    <section className="panel overflow-hidden"><div className="border-b border-white/8 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[10px] text-sky-400">{candidate.id}</span><span className={`rounded border px-2 py-0.5 text-[9px] ${recommendationStyles[candidate.recommendation]}`}>優先度 {recommendationLabels[candidate.recommendation]}</span><span className="code-chip">{cycleStatusLabels[currentStatus]}</span></div><h2 className="mt-3 text-xl font-semibold tracking-tight text-white">{candidate.title}</h2><p className="mt-2 max-w-4xl text-[11px] leading-relaxed text-slate-400">{candidate.overview}</p></div>{candidateCycles.length === 0 && <button type="button" disabled={busy || root.status !== 'completed' || !candidate.selector} onClick={() => void startDetail()} className="primary-button disabled:opacity-40">{busy ? <LoaderCircle size={14} className="animate-spin" /> : <ListChecks size={14} />}詳細分析を開始</button>}</div></div><div className="grid gap-px bg-white/8 sm:grid-cols-2 lg:grid-cols-4"><Meta label="送信元 / 宛先" value={`${candidateData?.sourceIps.join(', ') || '未取得'} / ${candidateData?.destinationIps.join(', ') || '未取得'}`} /><Meta label="検出時間帯" value={`${candidateData?.startTime ?? '未取得'} ～ ${candidateData?.endTime ?? '未取得'}`} /><Meta label="初期調査で疑われた内容" value={candidateData?.detectionReason ?? candidate.recommendationReason} /><Meta label="最新Round / 最終総評" value={`${selectedCycle ? `Round ${selectedCycle.currentRound}` : '未開始'} / ${summaryTask ? summaryTask.status : '未作成'}`} /></div>{candidateCycles.length === 0 && (!candidate.selector || root.status !== 'completed') && <p className="m-5 rounded-lg border border-amber-400/15 bg-amber-400/[.035] p-3 text-[10px] text-amber-200">{!candidate.selector ? 'この候補には安全に再利用できる構造化検索条件がないため、詳細分析を開始できません。' : 'Phase 1タスクの完了後に詳細分析を開始できます。'}</p>}</section>
    <details className="panel p-4"><summary className="cursor-pointer text-[11px] font-semibold text-slate-400">Phase 1の初期判断と根拠SPLを確認</summary><p className="mt-2 text-[10px] leading-relaxed text-slate-600">候補一覧では省略している、初期検出の構造化根拠です。根拠参照のない検索をここへ推測で追加しません。</p><div className="mt-4"><FindingEvidence finding={candidate} task={root} /></div></details>
    {message && <div className="rounded-lg border border-sky-400/20 bg-sky-400/[.04] p-3 text-[11px] text-sky-200">{message}</div>}
    {candidateCycles.length > 1 && <section className="panel p-4"><p className="detail-label">調査サイクル</p><div className="mt-3 flex gap-2 overflow-x-auto pb-1">{candidateCycles.map((cycle, index) => <button type="button" key={cycle.id} onClick={() => navigate({ cycleId: cycle.id, roundNumber: null })} className={`${selectedCycle?.id === cycle.id ? 'primary-button' : 'secondary-button'} shrink-0`}>Cycle {candidateCycles.length - index} · {cycleStatusLabels[cycle.status]}</button>)}</div><p className="mt-2 font-mono text-[9px] text-slate-700">選択中: {selectedCycle?.id}</p></section>}
    {selectedCycle ? <>
      <CurrentResults rounds={sortedRounds} tasks={cycleTasks} onRound={(roundNumber) => navigate({ cycleId: selectedCycle.id, roundNumber })} />
      <section className="panel p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="section-title">Phase 2：Round履歴</h3><p className="section-description">Roundを選ぶと、そのRoundだけを表示します。初期状態は最新Roundです。</p></div><span className="code-chip">Cycle {selectedCycle.id}</span></div><div className="mt-5 flex gap-2 overflow-x-auto border-b border-white/[.07] pb-3">{sortedRounds.map((round) => <button type="button" key={round.id} onClick={() => navigate({ cycleId: selectedCycle.id, roundNumber: round.roundNumber })} className={`${selectedRound?.id === round.id ? 'primary-button' : 'secondary-button'} shrink-0`}>Round {round.roundNumber}</button>)}</div>
        {!selectedRound ? <div className="mt-5 rounded-xl border border-dashed border-white/10 p-8 text-center text-xs text-slate-600">Round結果を待っています。</div> : <div className="mt-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h4 className="text-base font-semibold text-sky-200">Round {selectedRound.roundNumber}</h4>{selectedRoundTask && <TaskStatusBadge status={selectedRoundTask.status} />}</div><p className="mt-2 text-[11px] text-slate-400">分析目的: {selectedRound.purpose}</p><p className="mt-1 text-[10px] leading-relaxed text-slate-600">ユーザー指定の方向性: {selectedRound.direction || selectedRound.purpose}</p></div><div className="flex flex-wrap gap-2">{isGlobalLatestRound && !summaryTask && <button type="button" disabled={busy || !canCompletePhase2} onClick={() => { if (window.confirm(`この操作は現在の候補だけでなく、ルートタスク「${root.instruction}」に属する全${rootCycles.length}調査サイクルを終了・固定し、Phase 3総評へ進めます。続行しますか？`)) void runAction(() => completePhase2AndRequestFinalSummary(root.id), 'Phase 2を終了し、Phase 3総評を自動実行キューへ登録しました。処理中も現時点レポートをダウンロードできます。') }} className="primary-button disabled:opacity-40"><CheckCircle2 size={14} />総評フェーズへ移る</button>}{checkpointTask ? <button type="button" disabled={busy || !checkpointTask.snapshotId} onClick={() => void runAction(() => downloadSummaryMarkdown(checkpointTask.id), 'Markdownレポートをダウンロードしました。')} className="primary-button disabled:opacity-40"><Download size={14} />{checkpointTask.status === 'completed' ? '統合総評.md' : '現時点レポート.md'}</button> : <button type="button" disabled={busy || selectedRoundTask?.status !== 'completed'} onClick={() => { if (window.confirm(`Round ${selectedRound.roundNumber}までを固定した現時点レポートを作成しますか？調査は終了しません。`)) void runAction(async () => { const result = await requestRoundSummary(selectedCycle.id, selectedRound.roundNumber); await downloadSummaryMarkdown(result.task.id) }, `Round ${selectedRound.roundNumber}までの現時点レポートをダウンロードしました。`) }} className="primary-button disabled:opacity-40"><FileText size={14} />現時点レポート.md</button>}</div></div>
          {isGlobalLatestRound && !summaryTask && <p className="mt-3 rounded-lg border border-amber-400/15 bg-amber-400/[.03] p-3 text-[10px] leading-relaxed text-amber-100/60">「総評フェーズへ移る」はこの候補だけでなく、同じPhase 1に属する全調査サイクルを終了して固定します。個別候補だけを終了する場合は追加分析欄の「この候補の調査を終了」を使用してください。</p>}
          {selectedRoundTask?.phaseSummary && <div className="mt-5 rounded-xl border border-sky-400/15 bg-sky-400/[.035] p-4"><p className="detail-label">今回の総評</p><p className="mt-2 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-300">{selectedRoundTask.phaseSummary}</p></div>}
          <div className="mt-5 grid gap-4 lg:grid-cols-3"><EvidenceList title="今回新たに分かったこと" values={selectedRound.newFindings} tone="text-emerald-300" /><EvidenceList title="解消した疑問・訂正" values={[...selectedRound.resolvedQuestions, ...selectedRound.contradictions]} tone="text-amber-300" /><EvidenceList title="未確認事項" values={selectedRound.unresolved} tone="text-slate-400" /></div>
          {(selectedRoundTask?.phaseItems ?? []).length > 0 ? <div className="mt-6 space-y-3"><div><p className="detail-label">重要な発見事項と判断根拠</p><p className="mt-1 text-[10px] text-slate-600">結論の再検証に必要なdirectと必須supportingを根拠セットとして表示し、それ以外の実行済み検索は全検索履歴に保持します。</p></div>{selectedRoundTask!.phaseItems!.map((finding) => <FindingEvidence key={finding.id} finding={finding} task={selectedRoundTask!} />)}</div> : <p className="mt-5 rounded-lg border border-dashed border-white/10 p-4 text-[10px] text-slate-600">このRoundには構造化された発見事項がありません。</p>}
          {selectedRoundTask?.status === 'failed' && <div className="mt-5 rounded-xl border border-rose-400/20 bg-rose-400/[.04] p-4"><p className="text-[11px] font-semibold text-rose-200">Roundの実行に失敗しました</p><p className="mt-2 whitespace-pre-wrap text-[10px] leading-relaxed text-rose-100/60">{selectedRoundTask.error ?? selectedRoundTask.dispatchError ?? '失敗理由は記録されていません。'}</p><button type="button" disabled={busy} onClick={() => { if (window.confirm('失敗した同じRoundを明示的に再実行しますか？新しいRoundは作成せず、失敗履歴は保持します。')) void runAction(() => retryPhase2Task(selectedRoundTask.id), '失敗したRoundの再実行タスクを登録しました。') }} className="secondary-button mt-3 disabled:opacity-40"><RotateCcw size={14} />このRoundを再実行</button></div>}
          {selectedRoundTask && <details className="mt-6 rounded-xl border border-white/[.07] bg-black/10 p-4"><summary className="cursor-pointer text-[11px] font-semibold text-slate-400"><span className="inline-flex items-center gap-2"><History size={14} />全検索履歴（探索・監査・トラブルシューティング）</span></summary><p className="mt-2 text-[10px] leading-relaxed text-slate-600">このRoundで実行した探索用SPLを含む全履歴です。通常の判断確認には、上の発見事項に紐づく根拠SPLを使用してください。</p><div className="mt-4"><SplunkSearchHistory searches={selectedRoundTask.searches ?? []} results={selectedRoundTask.results ?? []} title="このRoundの全検索履歴" /></div></details>}
        </div>}
      </section>
      <AdditionalAnalysis key={`${selectedCycle.id}-${latestRound?.id ?? 'pending'}`} cycle={selectedCycle} latestRound={latestRound} tasks={cycleTasks} busy={busy} onSubmit={(input) => void runAction(() => createNextRound(selectedCycle.id, input), '指定した方向性で追加Roundをキュー登録しました。')} onHold={() => void runAction(() => decideInvestigationCycle(selectedCycle.id, 'hold'), 'この候補の調査を保留しました。')} onFinish={() => { if (window.confirm('この候補の調査サイクルを終了しますか？履歴は保持され、ルート全体のPhase 3総評対象になり得ます。')) void runAction(() => decideInvestigationCycle(selectedCycle.id, 'finish', true), 'この候補の調査終了を記録しました。') }} />
    </> : <section className="panel p-8 text-center"><ListChecks size={22} className="mx-auto text-slate-700" /><p className="mt-3 text-xs text-slate-500">詳細分析はまだ開始されていません。</p></section>}
    {summaryTask ? <SummaryDetail task={summaryTask} snapshot={summarySnapshot} candidate={candidate} cycleTasks={candidateCycleTasks} busy={busy} onDownload={() => void runAction(() => downloadSummaryMarkdown(summaryTask.id), 'Phase 3のMarkdown総評をダウンロードしました。')} onRetry={() => { if (window.confirm('失敗したPhase 3総評を、同じ固定スナップショットから再実行しますか？失敗履歴は保持されます。')) void runAction(() => retryPhase3Summary(summaryTask.id), 'Phase 3総評の再実行タスクを作成し、自動実行キューへ登録しました。') }} /> : <section className="panel p-5 sm:p-6"><div className="flex items-start gap-3"><ShieldQuestion size={17} className="mt-0.5 shrink-0 text-violet-300" /><div><h3 className="section-title">Phase 3：最終総評</h3><p className="mt-2 text-[11px] leading-relaxed text-slate-500">まだ作成されていません。ルートタスク全体で最後に更新されたRoundの「総評フェーズへ移る」から開始します。Phase 3は固定スナップショットだけを使用し、新しいSplunk検索は行いません。</p></div></div></section>}
  </div>
}
