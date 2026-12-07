import { Ban, Bot, Braces, ChevronRight, CircleDot, Database, FileSearch, Info, ListFilter, LoaderCircle, Power, RotateCcw, Search, TerminalSquare, Wrench, XCircle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { StructuredResult } from '../components/StructuredResult'
import { SplunkSearchHistory } from '../components/SplunkSearchHistory'
import { splunkSearchAnchorId } from '../../shared/splunkSearchCopy'
import { TaskStatusBadge } from '../components/StatusBadge'
import { cancelPhase2Task, retryPhase2Task, setPhase2AutoRun } from '../services/analysisTaskService'
import type { AnalysisTask, CodexCollectorStatus, Phase2AutoRunnerStatus, TaskEvent, TaskStatus } from '../types'

const filters: { label: string; value: 'all' | TaskStatus }[] = [
  { label: 'すべて', value: 'all' }, { label: '実行中', value: 'running' }, { label: '完了', value: 'completed' },
  { label: '失敗', value: 'failed' }, { label: 'キャンセル済み', value: 'cancelled' }, { label: '待機中', value: 'queued' },
]
const eventIcons: Record<TaskEvent['type'], typeof Bot> = { system: Bot, tool: Wrench, analysis: FileSearch, error: XCircle }

export function TasksPage({ tasks, collectorStatus, autoRunnerStatus }: { tasks: AnalysisTask[]; collectorStatus: CodexCollectorStatus; autoRunnerStatus: Phase2AutoRunnerStatus }) {
  const [filter, setFilter] = useState<'all' | TaskStatus>('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState('')
  const filtered = useMemo(() => tasks.filter((task) => {
    const matches = `${task.id} ${task.instruction} ${task.index}`.toLowerCase().includes(query.toLowerCase())
    return matches && (filter === 'all' || task.status === filter)
  }), [filter, query, tasks])
  const selected = (selectedId ? tasks.find((task) => task.id === selectedId) : undefined) ?? tasks.find((task) => task.isLive) ?? filtered[0]
  const collectorStyle = collectorStatus.state === 'connected'
    ? 'border-emerald-400/20 bg-emerald-400/[.05] text-emerald-300'
    : collectorStatus.state === 'error'
      ? 'border-rose-400/20 bg-rose-400/[.05] text-rose-300'
      : 'border-white/8 bg-black/15 text-slate-500'
  const runnerStyle = autoRunnerStatus.state === 'error'
    ? 'border-rose-400/20 bg-rose-400/[.05] text-rose-300'
    : autoRunnerStatus.enabled || autoRunnerStatus.state === 'connecting' || autoRunnerStatus.state === 'running'
      ? 'border-sky-400/20 bg-sky-400/[.05] text-sky-300'
      : 'border-white/8 bg-black/15 text-slate-500'

  async function toggleAutoRunner() {
    setActionBusy(true); setActionMessage('')
    try { await setPhase2AutoRun(!autoRunnerStatus.enabled); setActionMessage(`Phase 2自動実行を${autoRunnerStatus.enabled ? 'OFF' : 'ON'}にしました。`) }
    catch (error) { setActionMessage(error instanceof Error ? error.message : '自動実行設定を変更できません。') }
    finally { setActionBusy(false) }
  }

  async function cancelSelected(task: AnalysisTask) {
    if (!window.confirm(`${task.instruction}をキャンセルしますか？`)) return
    setActionBusy(true); setActionMessage('')
    try { await cancelPhase2Task(task.id); setActionMessage('Phase 2タスクへキャンセルを要求しました。') }
    catch (error) { setActionMessage(error instanceof Error ? error.message : 'キャンセルできません。') }
    finally { setActionBusy(false) }
  }

  async function retrySelected(task: AnalysisTask) {
    const reason = task.error ?? task.dispatchError ?? '失敗理由は記録されていません。'
    if (!window.confirm(`Phase 2を新しいタスクとして再実行しますか？\n\n対象: ${task.instruction}\n元タスク: ${task.id}\n前回状態: ${task.status}\n失敗理由: ${reason}\n保存済みMCP結果: ${task.results?.length ?? 0}件\n最終回答: ${task.finalResponse ? 'あり' : 'なし'}\nRunner: ${autoRunnerStatus.state} / ${autoRunnerStatus.enabled ? 'ON' : 'OFF'}\nCollector: ${collectorStatus.state}\n\n元タスクの結果・イベントは変更されません。`)) return
    setActionBusy(true); setActionMessage('')
    try {
      const result = await retryPhase2Task(task.id)
      setSelectedId(result.task.id)
      const base = result.created ? `再実行タスク ${result.task.id} をqueuedで作成しました。` : `既存の再実行タスク ${result.task.id} を表示しました。`
      setActionMessage(`${base}${result.connectionWarning ? ` 接続状態: ${result.connectionWarning}` : ''}`)
    } catch (error) { setActionMessage(error instanceof Error ? error.message : '再実行タスクを作成できません。') }
    finally { setActionBusy(false) }
  }

  return <div className="mx-auto max-w-[1500px] space-y-5">
    <section className="panel p-5 sm:p-6">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3"><Info size={17} strokeWidth={1.5} className="mt-0.5 shrink-0 text-slate-500" /><div><h2 className="section-title">Codex App Server 自動実行・収集</h2><p className="section-description">Phase 2キューと明示開始済みのPhase 3総評を1件ずつCodexへ渡し、進捗と結果を自動保存します</p></div></div>
        <div className="flex flex-wrap items-center gap-2"><div className={`rounded-lg border px-3 py-2 font-mono text-[10px] ${collectorStyle}`}>collector: {collectorStatus.state} · splunk: {collectorStatus.splunkMcp ?? 'unknown'} · clients {collectorStatus.clients}</div><div className={`rounded-lg border px-3 py-2 font-mono text-[10px] ${runnerStyle}`}>phase runner: {autoRunnerStatus.state}{autoRunnerStatus.currentPhase ? ` · Phase ${autoRunnerStatus.currentPhase}` : ''}{autoRunnerStatus.attempt ? ` · attempt ${autoRunnerStatus.attempt}` : ''}</div><button type="button" disabled={actionBusy} onClick={() => void toggleAutoRunner()} className="secondary-button">{actionBusy ? <LoaderCircle size={13} className="animate-spin" /> : <Power size={13} />}Phase 2自動実行 {autoRunnerStatus.enabled ? 'ON' : 'OFF'}</button></div>
      </div>
      {collectorStatus.lastError && <p className="mt-3 text-[11px] text-rose-300/80">{collectorStatus.lastError}</p>}
      {collectorStatus.splunkMcpError && <p className="mt-2 text-[11px] text-rose-300/80">Splunk MCP: {collectorStatus.splunkMcpError}</p>}
      {autoRunnerStatus.lastError && <p className="mt-2 text-[11px] text-rose-300/80">Phase {autoRunnerStatus.currentPhase ?? 2}自動実行: {autoRunnerStatus.lastError}</p>}
      {autoRunnerStatus.nextRetryAt && <p className="mt-1 text-[10px] text-amber-300/70">次回再接続: {new Date(autoRunnerStatus.nextRetryAt).toLocaleString('ja-JP')}</p>}
      {actionMessage && <p className="mt-3 text-[11px] text-sky-200/80">{actionMessage}</p>}
    </section>

    <div className="grid min-h-[650px] gap-5 xl:grid-cols-[430px_minmax(0,1fr)]">
      <section className="panel overflow-hidden">
        <div className="border-b border-white/8 p-4">
          <div className="flex items-center justify-between"><div><h2 className="section-title">タスク一覧</h2><p className="section-description">SSEで即時更新・5秒ポーリングで補完</p></div><ListFilter size={17} className="text-slate-600" /></div>
          <label className="relative mt-4 block"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600" /><input value={query} onChange={(event) => setQuery(event.target.value)} className="input-field py-2 pl-9 text-xs" placeholder="ID・タイトル・インデックスを検索" /></label>
        </div>
        <div className="flex gap-1 overflow-x-auto border-b border-white/8 px-3 py-2">{filters.map((item) => <button key={item.value} type="button" onClick={() => setFilter(item.value)} className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] ${filter === item.value ? 'bg-white/8 text-slate-200' : 'text-slate-600'}`}>{item.label}</button>)}</div>
        <div className="divide-y divide-white/[.06]">
          {filtered.map((task) => <button key={task.id} type="button" onClick={() => setSelectedId(task.id)} className={`block w-full p-4 text-left transition-colors ${selected?.id === task.id ? 'bg-sky-400/[.055] shadow-[inset_2px_0_0_#45c8d6]' : 'hover:bg-white/[.02]'}`}><div className="flex gap-3"><div className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/[.04] text-slate-500"><Braces size={14} strokeWidth={1.5} /></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><span className="truncate font-mono text-[10px] text-slate-600">{task.id}</span><span className="sample-pill">{task.isLive ? `Phase ${task.phase ?? 1}` : 'Sample'}</span></div><p className="mt-1.5 line-clamp-2 text-sm text-slate-300">{task.instruction}</p><div className="mt-3 flex flex-wrap items-center gap-2"><TaskStatusBadge status={task.status} /><span className="text-[10px] text-slate-600">{task.index}</span><span className="text-[10px] text-slate-600">{task.updatedAt ?? task.createdAt}</span></div></div><ChevronRight size={15} className="mt-2 text-slate-700" /></div></button>)}
          {filtered.length === 0 && <div className="p-10 text-center text-xs text-slate-600">該当するタスクがありません</div>}
        </div>
      </section>

      <section className="panel overflow-hidden">{selected ? <TaskDetail task={selected} busy={actionBusy} onCancel={() => void cancelSelected(selected)} onRetry={() => void retrySelected(selected)} onSelectTask={setSelectedId} /> : <div className="flex min-h-[500px] items-center justify-center text-xs text-slate-600">タスクを選択してください</div>}</section>
    </div>
  </div>
}

function TaskDetail({ task, busy, onCancel, onRetry, onSelectTask }: { task: AnalysisTask; busy: boolean; onCancel: () => void; onRetry: () => void; onSelectTask: (id: string) => void }) {
  return <>
    <div className="border-b border-white/8 px-5 py-4"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs text-sky-300">{task.id}</span><TaskStatusBadge status={task.status} /><span className="sample-pill">{task.isLive ? 'SQLite' : 'Sample'}</span><div className="ml-auto flex flex-wrap gap-2">{task.isLive && task.phase === 2 && task.status === 'failed' && !task.retryTargetTaskId && <button type="button" disabled={busy} onClick={onRetry} className="secondary-button"><RotateCcw size={13} />再実行</button>}{task.isLive && task.phase === 2 && ['queued', 'running', 'cancelling'].includes(task.status) && <button type="button" disabled={busy || task.status === 'cancelling'} onClick={onCancel} className="secondary-button"><Ban size={13} />{task.status === 'cancelling' ? 'キャンセル中' : 'キャンセル'}</button>}</div></div><h2 className="mt-2 text-sm font-medium text-slate-200">{task.instruction}</h2><p className="mt-2 text-[11px] text-slate-600">{task.description}</p></div>
    <div className="space-y-5 p-5 sm:p-6">
      <div className="grid gap-px overflow-hidden rounded-lg border border-white/8 bg-white/8 sm:grid-cols-2 lg:grid-cols-4"><Meta label="対象" value={task.index} /><Meta label="期間" value={task.period} /><Meta label="フェーズ / ラウンド" value={`Phase ${task.phase ?? 1}${task.roundNumber ? ` / Round ${task.roundNumber}` : ''}`} /><Meta label="親 / サイクル" value={`${task.parentTaskId ?? 'なし'} / ${task.cycleId ?? 'なし'}`} /></div>
      {task.codexThreadId && <div className="grid gap-2 rounded-lg border border-white/[.06] bg-black/15 p-3 font-mono text-[10px] text-slate-500 sm:grid-cols-3"><span className="truncate" title={task.codexSessionId}>session: {task.codexSessionId ?? '未取得'}</span><span className="truncate" title={task.codexThreadId}>thread: {task.codexThreadId}</span><span className="truncate" title={task.codexTurnId}>turn: {task.codexTurnId ?? '未取得'}</span></div>}
      {task.phase === 2 && <div className="rounded-lg border border-white/[.06] bg-black/15 p-3 text-[10px] text-slate-500">実行方式: {task.dispatchMode ?? '未割当'} · 自動接続試行: {task.dispatchAttempts ?? 0}回{task.dispatchNextAttemptAt ? ` · 次回 ${task.dispatchNextAttemptAt}` : ''}{task.dispatchError && <p className="mt-2 text-rose-300/80">{task.dispatchError}</p>}</div>}
      {task.phase === 2 && (task.retryOfTaskId || task.retryTargetTaskId || (task.retryCount ?? 0) > 0) && <div className="rounded-lg border border-violet-400/15 bg-violet-400/[.035] p-3 text-[10px] text-slate-400"><p>再実行回数: {task.retryCount ?? 0}回 · このタスクの試行番号: {task.retryAttempt ?? 0} · 現在の状態: {task.status}</p><p className="mt-1">最新イベント: {task.events.at(-1) ? `${task.events.at(-1)?.time} ${task.events.at(-1)?.title}` : '未取得'}</p><div className="mt-2 flex flex-wrap gap-2">{task.retryOfTaskId && <button type="button" onClick={() => onSelectTask(task.retryOfTaskId!)} className="text-sky-300 hover:text-sky-200">← 再実行元 {task.retryOfTaskId}</button>}{task.retryTargetTaskId && <button type="button" onClick={() => onSelectTask(task.retryTargetTaskId!)} className="text-sky-300 hover:text-sky-200">再実行先 {task.retryTargetTaskId} →</button>}</div></div>}
      <div><div className="flex items-center justify-between"><div><h3 className="text-sm font-medium text-slate-200">進捗イベント</h3><p className="text-[11px] text-slate-600">Codex App Serverから自動収集した履歴</p></div><TerminalSquare size={17} className="text-slate-600" /></div><div className="mt-4 space-y-3">{task.events.map((event) => <EventRow key={event.id} event={event} />)}{task.events.length === 0 && <p className="rounded-lg border border-dashed border-white/10 p-6 text-center text-xs text-slate-600">進捗イベントはまだありません</p>}</div></div>
      {(task.phase === 1 || task.phase === 2) && Boolean(task.phaseItems?.length) && <div><h3 className="text-sm font-medium text-slate-200">分析項目と根拠検索</h3><div className="mt-4 space-y-3">{task.phaseItems?.map((item) => <article key={item.id} className="rounded-xl border border-white/[.06] bg-white/[.02] p-4"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[9px] text-sky-300">{item.id}</span><h4 className="text-xs font-semibold text-slate-200">{item.title}</h4></div><p className="mt-2 text-[11px] text-slate-400">{item.overview}</p><div className="mt-3 grid gap-3 lg:grid-cols-3"><MiniEvidence title="事実" values={item.facts} /><MiniEvidence title="推論" values={item.inferences} /><MiniEvidence title="未確認" values={item.unverified} /></div><div className="mt-3 flex flex-wrap gap-2">{(task.searches ?? []).filter((search) => search.resultId !== undefined && item.resultIds.includes(search.resultId)).map((search) => <a key={search.id} href={`#${splunkSearchAnchorId(search.id)}`} className="code-chip hover:text-sky-200">検索 #{search.sequence} / result #{search.resultId}</a>)}{!(task.searches ?? []).some((search) => search.resultId !== undefined && item.resultIds.includes(search.resultId)) && <span className="text-[10px] text-slate-600">関連検索未特定</span>}</div></article>)}</div></div>}
      {(task.phase === 1 || task.phase === 2) && <SplunkSearchHistory searches={task.searches ?? []} />}
      <div><div className="flex items-center gap-2"><Database size={15} className="text-emerald-300" /><h3 className="text-sm font-medium text-slate-200">Splunk MCP検索結果</h3></div><div className="mt-4 space-y-4">{task.results?.map((result) => <article key={result.id} className="space-y-4 rounded-xl border border-emerald-400/15 bg-emerald-400/[.03] p-4"><div className="flex flex-wrap justify-between gap-2"><span className="font-mono text-xs text-violet-200">splunk/{result.mcpTool}</span><span className="text-[10px] text-slate-600">{result.createdAt}</span></div><pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-black/20 p-3 font-mono text-[11px] text-emerald-200/75">{result.spl}</pre><p className="text-[10px] text-slate-600">期間: {result.earliestTime ?? '未取得'} ～ {result.latestTime ?? '未取得'}</p><StructuredResult value={result.result} /><div><p className="detail-label">収集根拠</p><p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-400">{result.evidence}</p></div></article>)}{(!task.results || task.results.length === 0) && <p className={`rounded-lg border border-dashed p-6 text-center text-xs ${task.phase === 3 ? 'border-violet-400/20 text-violet-200/70' : 'border-white/10 text-slate-600'}`}>{task.phase === 3 ? 'Phase 3は固定スナップショットを根拠にするため、新規MCP検索0件でも正常です。' : 'completedのSplunk MCP検索結果はまだありません'}</p>}</div></div>
      {task.finalResponse && <div className="rounded-xl border border-sky-400/15 bg-sky-400/[.04] p-4"><p className="detail-label">Codex最終回答</p><p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">{task.finalResponse}</p></div>}
      {task.error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/[.06] p-4"><div className="flex items-center gap-2 text-xs text-rose-200"><XCircle size={15} />エラー情報</div><p className="mt-2 whitespace-pre-wrap text-[11px] text-rose-100/70">{task.error}</p></div>}
      {!task.isLive && <div className="flex gap-2 rounded-lg border border-amber-400/15 bg-amber-400/[.04] p-3 text-[11px] text-amber-200/65"><CircleDot size={13} className="mt-0.5" />このタスクはUI確認用サンプルです。</div>}
    </div>
  </>
}

function EventRow({ event }: { event: TaskEvent }) {
  const Icon = eventIcons[event.type]
  return <div className="flex gap-3 rounded-lg border border-white/[.06] bg-white/[.02] p-3"><Icon size={14} className={event.type === 'error' ? 'mt-0.5 text-rose-300' : event.type === 'tool' ? 'mt-0.5 text-violet-300' : 'mt-0.5 text-sky-300'} /><div className="min-w-0 flex-1"><div className="flex flex-wrap justify-between gap-2"><p className="text-xs text-slate-300">{event.title}</p><span className="font-mono text-[10px] text-slate-700">{event.time}</span></div><p className="mt-1.5 whitespace-pre-wrap text-[11px] text-slate-500">{event.detail}</p>{event.mcpTool && <p className="mt-2 font-mono text-[10px] text-violet-300/70">{event.mcpServer ?? 'splunk'}/{event.mcpTool} · {event.mcpStatus ?? 'status未取得'}</p>}</div></div>
}

function MiniEvidence({ title, values }: { title: string; values: string[] }) { return <div><p className="detail-label">{title}</p><div className="mt-1.5 space-y-1">{values.length ? values.map((value, index) => <p key={`${title}-${index}`} className="text-[10px] text-slate-500">• {value}</p>) : <p className="text-[10px] text-slate-700">なし</p>}</div></div> }

function Meta({ label, value }: { label: string; value: string }) { return <div className="bg-[#0a1527] p-3"><p className="detail-label">{label}</p><p className="mt-1.5 truncate text-xs text-slate-300" title={value}>{value}</p></div> }
