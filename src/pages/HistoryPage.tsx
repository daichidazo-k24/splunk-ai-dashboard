import { ChevronRight, Code2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { buildHistoryGraphs, readHistorySnapshot, type HistorySnapshot } from '../../shared/historyGraph'
import { HistoryNodeButton, HistoryTree } from '../components/HistoryTree'
import { ScreenFooter, ScreenHeading } from '../components/Layout'
import { ReportDownloadButton } from '../components/ReportDownloadButton'
import { StructuredResult } from '../components/StructuredResult'
import { TaskStatusBadge } from '../components/StatusBadge'
import { branchFromHistory, getSummarySnapshot } from '../services/analysisTaskService'
import type { AnalysisTask, InvestigationCycle } from '../types'

export function HistoryPage({ projectName, tasks, cycles, onOpenCycle, onTasks, onGoHome }: {
  projectName: string
  tasks: AnalysisTask[]
  cycles: InvestigationCycle[]
  onOpenCycle: (cycle: InvestigationCycle) => void
  onTasks: (id?: string) => void
  onGoHome: () => void
}) {
  const [selectedId, setSelectedId] = useState<string>()
  const [rootId, setRootId] = useState('')
  const [snapshots, setSnapshots] = useState(new Map<string, HistorySnapshot>())
  const detailRef = useRef<HTMLDivElement>(null)
  const snapshotKey = [...new Set(tasks.flatMap((task) => task.phase === 3 && task.snapshotId ? [task.snapshotId] : []))].sort().join(',')

  useEffect(() => {
    if (!snapshotKey) return
    let active = true
    void Promise.allSettled(snapshotKey.split(',').map(async (id) => {
      const snapshot = await getSummarySnapshot(id)
      return [id, readHistorySnapshot(snapshot.payload)] as const
    })).then((results) => {
      if (active) {
        const entries = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
        setSnapshots((previous) => new Map([...previous, ...entries]))
      }
    })
    return () => { active = false }
  }, [snapshotKey])

  useEffect(() => {
    if (selectedId && window.matchMedia('(max-width: 1023px)').matches) detailRef.current?.scrollIntoView({ block: 'start' })
  }, [selectedId])

  const { graphs, unlinked } = useMemo(() => buildHistoryGraphs(tasks, cycles, snapshots), [tasks, cycles, snapshots])
  const graph = graphs.find((entry) => entry.root.id === rootId) ?? graphs.find((entry) => entry.nodes.length > 1) ?? graphs[0]
  const selected = tasks.find((task) => task.id === selectedId)

  return <div className="screen-page">
    <ScreenHeading title={`${projectName} · History`} />
    <div className="result-layout history-layout">
      <section aria-label="保存済みタスク" className="min-w-0 space-y-4">
        {graphs.length > 1 && <label className="block space-y-2">
          <span className="field-label">起点の初期分析</span>
          <select className="input-field" value={graph?.root.id ?? ''} onChange={(event) => {
            setRootId(event.target.value)
            setSelectedId(undefined)
          }}>
            {graphs.map(({ root }) => <option key={root.id} value={root.id}>{root.createdAt} · {root.instruction}</option>)}
          </select>
        </label>}
        {graph && <>
          {graph.edges.length > 0 && <p className="history-tree-legend">
            {graph.edges.some((edge) => edge.connectsToSummary) && <span className="history-line-summary">最終総評につながる分析</span>}
            {graph.edges.some((edge) => !edge.connectsToSummary && edge.kind !== 'retry') && <span>調査の流れ・分岐</span>}
            {graph.edges.some((edge) => edge.kind === 'retry') && <span className="history-line-retry">再実行元とのつながり</span>}
          </p>}
          <HistoryTree key={graph.root.id} graph={graph} selectedId={selectedId} onSelect={setSelectedId} />
        </>}
        {unlinked.length > 0 && <section className="space-y-2">
          <h2 className="section-title">初期分析との関連を確認できない履歴</h2>
          {unlinked.map((task) => <HistoryNodeButton key={task.id} task={task} selectedId={selectedId} onSelect={setSelectedId} />)}
        </section>}
        {tasks.length === 0 && <p className="text-base text-[var(--text-secondary)]">保存済み履歴がありません。</p>}
      </section>
      {selected && <div ref={detailRef} className="min-w-0">
        <HistoryDetail key={selected.id} task={selected} onOpenCycle={onOpenCycle} onTasks={onTasks} onClose={() => setSelectedId(undefined)} />
      </div>}
    </div>
    <ScreenFooter onHome={onGoHome}><button type="button" className="framed-button" onClick={() => onTasks()}>Task</button></ScreenFooter>
  </div>
}

function HistoryDetail({ task, onClose, onOpenCycle, onTasks }: {
  task: AnalysisTask
  onClose: () => void
  onOpenCycle: (cycle: InvestigationCycle) => void
  onTasks: (id?: string) => void
}) {
  const overview = task.phaseSummary ?? task.finalResponse
  const [branching, setBranching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const canReplay = task.phase === 2 && Boolean(task.cycleId) && ['completed', 'failed', 'cancelled'].includes(task.status)
  const canBranch = canReplay && task.status === 'completed'

  async function submit(input: Parameters<typeof branchFromHistory>[1]) {
    setBusy(true)
    setMessage('')
    try {
      const result = await branchFromHistory(task.id, input)
      onOpenCycle(result.cycle)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '履歴から分析を開始できませんでした。')
    } finally { setBusy(false) }
  }

  function branch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const direction = String(new FormData(event.currentTarget).get('direction') ?? '').trim()
    if (!direction) return
    void submit({ action: 'continue', direction })
  }
  return <section aria-label="履歴の詳細" className="panel min-w-0 overflow-hidden">
    <div className="flex items-start justify-between gap-3 border-b border-white/8 p-4 sm:p-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><TaskStatusBadge status={task.status} /><span className="code-chip">Phase {task.phase ?? 1}{task.roundNumber ? ` / Round ${task.roundNumber}` : ''}</span></div>
        <h2 className="mt-3 break-words text-xl font-semibold text-slate-100">{task.instruction}</h2>
        <p className="mt-2 text-xs text-[var(--text-muted)]">{task.updatedAt ?? task.createdAt} · {task.index} · 検索結果 {task.results?.length ?? 0} 件</p>
        <p className="mt-2 break-all font-mono text-xs text-[#8d9aa8]">{task.id}</p>
        <p className="mt-1 break-words text-xs text-[#8d9aa8]">Cycle {task.cycleId ?? 'なし'} · Snapshot {task.snapshotId ?? 'なし'}</p>
      </div>
      <button type="button" aria-label="履歴の詳細を閉じる" className="icon-button shrink-0" onClick={onClose}><X size={16} /></button>
    </div>
    <div className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap gap-2">
        {task.phase === 1 && <button type="button" className="secondary-button" onClick={() => onTasks(task.id)}>初期分析の候補を開く</button>}
        {canReplay && <button type="button" disabled={busy} className="secondary-button" onClick={() => void submit({ action: 'replay' })}>このラウンドを再実行</button>}
        {canBranch && <button type="button" disabled={busy} className="secondary-button" onClick={() => setBranching(!branching)}>ここから別の分析を開始</button>}
        <ReportDownloadButton taskId={task.id} taskTitle={task.instruction} />
      </div>
      {branching && <form className="space-y-3" onSubmit={branch}>
        <label className="block space-y-2"><span className="field-label">新しい分析の方向性</span>
          <textarea name="direction" required maxLength={4000} rows={3} className="input-field" />
        </label>
        <button type="submit" className="secondary-button" disabled={busy}>分岐を作成して実行</button>
      </form>}
      {message && <p role="alert" className="text-sm text-rose-200">{message}</p>}
      {task.description && <p className="break-words text-sm leading-6 text-[#a8b1bd]">{task.description}</p>}
      {overview && <div><h3 className="section-title">結果の概要</h3><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-300">{overview}</p></div>}
      {task.error && <div className="rounded-lg border border-rose-400/20 p-3"><h3 className="text-sm font-medium text-rose-200">失敗理由</h3><p className="mt-2 whitespace-pre-wrap break-words text-sm text-rose-200/80">{task.error}</p></div>}
      {Boolean(task.results?.length) && <details key={task.id} className="workspace-disclosure rounded-lg border border-white/10">
        <summary><ChevronRight size={16} /><span>使用した SPL と保存結果</span></summary>
        <div className="space-y-3 border-t border-white/8 p-4">
          {task.results?.map((result) => <div key={result.id} className="space-y-3 rounded-lg border border-white/8 bg-white/[.02] p-4">
            <p className="flex items-center gap-2 font-mono text-xs text-sky-300"><Code2 size={16} />{result.mcpTool}</p>
            <pre className="whitespace-pre-wrap break-all rounded-md bg-black/20 p-3 font-mono text-xs text-emerald-200/80">{result.spl}</pre>
            <StructuredResult value={result.result} />
            <div><p className="detail-label">根拠</p><p className="mt-1 whitespace-pre-wrap break-words text-xs text-[#a8b1bd]">{result.evidence}</p></div>
            {result.summary && <p className="text-xs text-slate-300">{result.summary}</p>}
          </div>)}
        </div>
      </details>}
    </div>
  </section>
}
