import { ArrowRight, Ban, ChevronRight, RotateCcw } from 'lucide-react'
import { useRef, useState } from 'react'
import { splunkSearchAnchorId } from '../../shared/splunkSearchCopy'
import type { CodexUsageWindow } from '../../shared/codexUsage'
import type { OpenProject } from '../../shared/projects'
import { ScreenFooter, ScreenHeading } from '../components/Layout'
import { ReportDownloadButton } from '../components/ReportDownloadButton'
import { ProjectSettings } from '../components/ProjectSettings'
import { SplunkSearchHistory } from '../components/SplunkSearchHistory'
import { TaskStatusBadge } from '../components/StatusBadge'
import { StructuredResult } from '../components/StructuredResult'
import { branchFromHistory, cancelPhase2Task } from '../services/analysisTaskService'
import type { AnalysisTask, InvestigationCycle } from '../types'

const priorityLabels = { high: '高', medium: '中', low: '低' }

export function TasksPage({ project, tasks, cycles, usage, onOpenAnalysis, onOpenCycle, onHistory, onBack, onGoHome }: {
  project: OpenProject
  tasks: AnalysisTask[]
  cycles: InvestigationCycle[]
  usage: CodexUsageWindow[]
  onOpenAnalysis: (rootId: string, candidateId: string) => void
  onOpenCycle: (cycle: InvestigationCycle) => void
  onHistory: () => void
  onBack: () => void
  onGoHome: () => void
}) {
  const [selectedId, setSelectedId] = useState(() => new URL(window.location.href).searchParams.get('task') ?? '')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const latestByCycle = cycles.map((cycle) => ({
    cycle,
    task: tasks.find((task) => task.cycleId === cycle.id && task.roundNumber === cycle.currentRound && !task.retryTargetTaskId),
    candidate: tasks.find((task) => task.id === cycle.rootTaskId)?.phaseItems?.find((item) => item.id === cycle.candidateId),
  }))
  const latestIds = new Set(latestByCycle.flatMap(({ task }) => task ? [task.id] : []))
  const listed = tasks.filter((task) => task.phase === 1 || latestIds.has(task.id))
  const selected = tasks.find((task) => task.id === selectedId) ?? tasks.find((task) => task.id === project.initialTaskId) ?? listed[0]

  async function cancelSelected(task: AnalysisTask) {
    if (!window.confirm(`${task.instruction}をキャンセルしますか？`)) return
    setActionBusy(true)
    setActionMessage('')
    try {
      await cancelPhase2Task(task.id)
      setActionMessage('Phase 2タスクへキャンセルを要求しました。')
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'キャンセルできません。')
    } finally {
      setActionBusy(false)
    }
  }

  async function retrySelected(task: AnalysisTask) {
    const reason = task.error ?? task.dispatchError ?? '失敗理由は記録されていません。'
    if (!window.confirm(`「${task.instruction}」を再実行しますか？\n失敗理由: ${reason}`)) return
    setActionBusy(true)
    setActionMessage('')
    try {
      const result = await branchFromHistory(task.id, { action: 'replay' })
      onOpenCycle(result.cycle)
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : '再実行タスクを作成できません。')
    } finally {
      setActionBusy(false)
    }
  }

  return <div className="screen-page">
    <ScreenHeading title={`${project.name} · Task`} status={selected && <TaskStatusBadge status={selected.status} />} usage={usage} />
    <ProjectSettings />
    {latestByCycle.length > 0 && <section aria-label="分析の最新状態" className="space-y-2">
      <h2 className="section-title">詳細分析の最新状態</h2>
      <ul className="ruled-list">
        {latestByCycle.map(({ cycle, task, candidate }) => <li key={cycle.id} className="ruled-entry">
          <button type="button" className="ruled-entry-heading" onClick={() => onOpenCycle(cycle)}>
            <span className="min-w-0">
              <span>{candidate?.title ?? task?.instruction ?? '詳細分析'} · Round {cycle.currentRound}{cycle.parentCycleId ? '（分岐）' : ''}</span>
              {task?.description && <span className="block truncate text-sm text-[var(--text-secondary)]">{task.description.split(/\r?\n/, 1)[0]}</span>}
            </span>
            <span className="flex items-center gap-2">{task && <TaskStatusBadge status={task.status} />}<ArrowRight size={16} /></span>
          </button>
        </li>)}
      </ul>
    </section>}
    {selected && <div className="flex flex-wrap items-end justify-between gap-3">
      <label className="min-w-0 max-w-lg flex-1 space-y-2">
        <span className="field-label">表示するタスク</span>
        <select value={selected.id} onChange={(event) => setSelectedId(event.target.value)} className="input-field">
          {(listed.some((task) => task.id === selected.id) ? listed : [selected, ...listed]).map((task) => <option key={task.id} value={task.id}>Phase {task.phase ?? 1} · {task.instruction}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        {selected.isLive && selected.phase === 2 && selected.status === 'failed' && !selected.retryTargetTaskId && <button type="button" disabled={actionBusy} onClick={() => void retrySelected(selected)} className="secondary-button"><RotateCcw size={16} />再実行</button>}
        {selected.isLive && selected.phase === 2 && ['queued', 'running', 'cancelling'].includes(selected.status) && <button type="button" disabled={actionBusy || selected.status === 'cancelling'} onClick={() => void cancelSelected(selected)} className="secondary-button"><Ban size={16} />{selected.status === 'cancelling' ? 'キャンセル中' : 'キャンセル'}</button>}
      </div>
    </div>}
    {actionMessage && <p role="status" className="panel p-4 text-sm">{actionMessage}</p>}
    {selected
      ? <TaskDetail key={selected.id} task={selected} onOpenAnalysis={onOpenAnalysis} />
      : <p className="text-base text-[var(--text-secondary)]">初期分析を実行すると結果が表示されます。</p>}
    {selected && <div className="report-actions"><ReportDownloadButton key={selected.id} taskId={selected.id} /></div>}
    <ScreenFooter onBack={onBack} onHome={onGoHome}><button type="button" className="framed-button" onClick={onHistory}>History</button></ScreenFooter>
  </div>
}

function TaskDetail({ task, onOpenAnalysis }: {
  task: AnalysisTask
  onOpenAnalysis: (rootId: string, candidateId: string) => void
}) {
  const searchHistory = useRef<HTMLDetailsElement>(null)
  const phase = task.phase ?? 1
  const items = phase === 1 || phase === 2 ? task.phaseItems ?? [] : []
  const failure = task.error ?? (task.status === 'failed' ? task.dispatchError : undefined)
  const resultOverview = failure ?? task.phaseSummary ?? task.finalResponse
  return <div className="result-layout">
    <section aria-labelledby="task-findings-heading" className="min-w-0">
      <h2 id="task-findings-heading" className="field-label">{phase === 1 ? '不審通信候補' : '分析項目'} <span className="ml-auto tabular-nums">{items.length} 件</span></h2>
      {items.length === 0 && <p className="mt-4 text-base text-[var(--text-secondary)]">{task.status === 'completed' ? '該当する項目はありません。' : '分析項目はまだありません。'}</p>}
      <ul className="ruled-list">
        {items.map((item) => {
          const relatedSearches = (task.searches ?? []).filter((search) => search.resultId !== undefined && item.resultIds.includes(search.resultId))
          return <li key={item.id} className="ruled-entry task-candidate">
            <div className="ruled-entry-heading">
              <h3 className="ruled-title">{item.title}</h3>
              {task.isLive && phase === 1 && <button type="button" onClick={() => onOpenAnalysis(task.id, item.id)} className="secondary-button shrink-0">詳細分析<ArrowRight size={16} /></button>}
            </div>
            <details className="workspace-disclosure mt-1">
              <summary><span className="paper-label">優先度 {priorityLabels[item.recommendation]}</span><ChevronRight size={16} /><span>判断根拠</span></summary>
              <div className="result-disclosure-body space-y-3">
                <div className="grid gap-3 sm:grid-cols-3"><MiniEvidence title="事実" values={item.facts} /><MiniEvidence title="推論" values={item.inferences} /><MiniEvidence title="未確認" values={item.unverified} /></div>
                <div className="flex flex-wrap gap-2">
                  {relatedSearches.map((search) => <a key={search.id} href={`#${splunkSearchAnchorId(search.id)}`} onClick={() => { if (searchHistory.current) searchHistory.current.open = true }} className="code-chip">検索 #{search.sequence} / result #{search.resultId}</a>)}
                  {relatedSearches.length === 0 && <span className="text-xs text-[var(--text-muted)]">関連検索未特定</span>}
                </div>
              </div>
            </details>
            <p className="break-words text-sm leading-6 text-[var(--text-secondary)]">{item.overview}</p>
          </li>
        })}
      </ul>
    </section>

    <section aria-label="タスクの結果と根拠" className="min-w-0 space-y-3 md:pt-4">
      {(phase === 1 || phase === 2) && <details ref={searchHistory} className="result-disclosure">
        <summary>使用した SPL</summary>
        <div className="result-disclosure-body"><SplunkSearchHistory searches={task.searches ?? []} results={task.results} /></div>
      </details>}
      <details className="result-disclosure" open={task.status === 'failed'}>
        <summary>結果</summary>
        <div className="result-disclosure-body space-y-4">
          <div>
            <h2 className="section-title">{task.status === 'failed' ? '失敗理由' : '結果の概要'}</h2>
            <p className={`mt-2 whitespace-pre-wrap break-words text-sm leading-6 ${failure ? 'text-rose-200' : 'text-[var(--text-secondary)]'}`}>{resultOverview ?? (task.status === 'failed' ? '失敗理由は記録されていません。' : '結果の概要はまだありません。')}</p>
          </div>
          <dl className="grid grid-cols-2 gap-3 border-y border-white/15 py-3 text-xs">
            <div><dt className="detail-label">対象・期間</dt><dd className="mt-1 break-words">{task.index} / {task.period}</dd></div>
            <div><dt className="detail-label">フェーズ</dt><dd className="mt-1">Phase {phase}{task.roundNumber ? ` / Round ${task.roundNumber}` : ''}</dd></div>
            <div className="col-span-2"><dt className="detail-label">タスク ID</dt><dd className="mt-1 break-all font-mono">{task.id}</dd></div>
            {(task.parentTaskId || task.cycleId) && <div className="col-span-2"><dt className="detail-label">親タスク / サイクル</dt><dd className="mt-1 break-all font-mono">{task.parentTaskId ?? 'なし'} / {task.cycleId ?? 'なし'}</dd></div>}
          </dl>
          {task.description && <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{task.description}</p>}
          {task.results?.map((result) => <article key={result.id} className="space-y-3 rounded-lg border border-white/15 p-3">
            <div className="flex flex-wrap justify-between gap-2 text-xs"><span className="font-mono text-[#ffe18a]">splunk/{result.mcpTool}</span><span className="text-[var(--text-muted)]">{result.createdAt}</span></div>
            <pre className="whitespace-pre-wrap break-all rounded-md bg-black/20 p-3 font-mono text-xs text-emerald-200">{result.spl}</pre>
            <p className="text-xs text-[var(--text-muted)]">検索期間 {result.earliestTime ?? '未取得'} ～ {result.latestTime ?? '未取得'}</p>
            <StructuredResult value={result.result} />
            <p className="whitespace-pre-wrap break-words text-sm">{result.evidence}</p>
          </article>)}
          {task.finalResponse && task.finalResponse !== resultOverview && <div>
            <h3 className="section-title">Codex の最終回答</h3>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">{task.finalResponse}</p>
          </div>}
        </div>
      </details>
    </section>
  </div>
}

function MiniEvidence({ title, values }: { title: string; values: string[] }) {
  return <div>
    <h4 className="detail-label">{title}</h4>
    {values.length ? <ul className="mt-2 list-disc space-y-1 pl-4 text-sm">
      {values.map((value, index) => <li key={index} className="break-words">{value}</li>)}
    </ul> : <p className="mt-2 text-xs text-[var(--text-muted)]">なし</p>}
  </div>
}
