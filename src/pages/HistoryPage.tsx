import { ChevronRight, Code2, X } from 'lucide-react'
import { useState } from 'react'
import { ScreenFooter, ScreenHeading } from '../components/Layout'
import { ReportDownloadButton } from '../components/ReportDownloadButton'
import { StructuredResult } from '../components/StructuredResult'
import { TaskStatusBadge } from '../components/StatusBadge'
import type { AnalysisTask } from '../types'

export function HistoryPage({ tasks, onGoHome }: { tasks: AnalysisTask[]; onGoHome: () => void }) {
  const [selectedId, setSelectedId] = useState<string>()
  const selected = tasks.find((task) => task.id === selectedId)

  return <div className="screen-page">
    <ScreenHeading title="History" />
    <div className="result-layout">
      <section aria-label="保存済みタスク" className="min-w-0">
        <ul className="ruled-list">
          {tasks.map((task) => <li key={task.id} className="ruled-entry">
            <button type="button" onClick={() => setSelectedId(task.id)} aria-pressed={selected?.id === task.id} className="ruled-entry-heading">
              <span className="ruled-title">{task.instruction}</span>
              <span className="flex shrink-0 items-center gap-2"><TaskStatusBadge status={task.status} /><ChevronRight size={16} className="text-[var(--text-muted)]" aria-hidden="true" /></span>
            </button>
            <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
              <p className="min-w-0 text-xs tabular-nums text-[var(--text-muted)]">{task.updatedAt ?? task.createdAt} · {task.index} · 検索結果 {task.results?.length ?? 0} 件</p>
              <div className="ml-auto min-w-0"><ReportDownloadButton taskId={task.id} taskTitle={task.instruction} /></div>
            </div>
          </li>)}
        </ul>
        {tasks.length === 0 && <p className="text-base text-[var(--text-secondary)]">保存済み履歴がありません。</p>}
      </section>
      {selected && <HistoryDetail task={selected} onClose={() => setSelectedId(undefined)} />}
    </div>
    <ScreenFooter onHome={onGoHome} />
  </div>
}

function HistoryDetail({ task, onClose }: { task: AnalysisTask; onClose: () => void }) {
  const overview = task.phaseSummary ?? task.finalResponse
  return <section aria-label="履歴の詳細" className="panel min-w-0 overflow-hidden">
    <div className="flex items-start justify-between gap-3 border-b border-white/8 p-4 sm:p-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2"><TaskStatusBadge status={task.status} /><span className="code-chip">Phase {task.phase ?? 1}{task.roundNumber ? ` / Round ${task.roundNumber}` : ''}</span></div>
        <h2 className="mt-3 break-words text-xl font-semibold text-slate-100">{task.instruction}</h2>
        <p className="mt-2 break-all font-mono text-xs text-[#8d9aa8]">{task.id}</p>
        <p className="mt-1 break-words text-xs text-[#8d9aa8]">Cycle {task.cycleId ?? 'なし'} · Snapshot {task.snapshotId ?? 'なし'}</p>
      </div>
      <button type="button" aria-label="履歴の詳細を閉じる" className="icon-button shrink-0" onClick={onClose}><X size={16} /></button>
    </div>
    <div className="space-y-4 p-4 sm:p-5">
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
