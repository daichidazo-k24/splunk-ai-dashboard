import { AlertTriangle, Check, Copy, Database } from 'lucide-react'
import { useState } from 'react'
import { formatSplunkSearchCopy, splunkSearchAnchorId } from '../../shared/splunkSearchCopy'
import type { ManagedAnalysisResult, SplunkSearchExecution } from '../types'

export function SplunkSearchHistory({ searches, results = [], resultIds, title = '実行済みSPL' }: { searches: SplunkSearchExecution[]; results?: ManagedAnalysisResult[]; resultIds?: number[]; title?: string }) {
  const [copied, setCopied] = useState('')
  const related = resultIds === undefined ? searches : searches.filter((search) => search.resultId !== undefined && resultIds.includes(search.resultId))

  async function copy(search: SplunkSearchExecution, mode: 'spl' | 'range' | 'bundle' | 'result', savedResult?: ManagedAnalysisResult) {
    const text = mode === 'result'
      ? JSON.stringify(savedResult?.result, null, 2)
      : mode === 'range'
      ? `earliest: ${search.earliestTime ?? 'not recorded'}\nlatest: ${search.latestTime ?? 'not recorded'}\nformat: ${search.timeRangeFormat ?? 'not recorded'}\ntimezone: ${search.timeZone ?? 'not recorded'}`
      : formatSplunkSearchCopy(search, mode === 'bundle')
    if (!text) return
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
    else {
      const area = document.createElement('textarea')
      area.value = text; area.style.position = 'fixed'; area.style.opacity = '0'
      document.body.appendChild(area); area.select(); document.execCommand('copy'); area.remove()
    }
    const key = `${search.id}:${mode}`
    setCopied(key)
    window.setTimeout(() => setCopied((current) => current === key ? '' : current), 1_500)
  }

  return <div>
    <div className="flex items-center gap-2"><Database size={15} className="text-emerald-300" /><h3 className="text-sm font-medium text-slate-200">{title}</h3></div>
    <div className="mt-4 space-y-3">
      {related.map((search) => {
        const savedResult = search.resultId === undefined ? undefined : results.find((result) => result.id === String(search.resultId))
        const successful = search.status === 'completed'
        const tone = successful ? 'border-emerald-400/15 bg-emerald-400/[.03]' : search.status === 'failed' ? 'border-rose-400/20 bg-rose-400/[.04]' : 'border-amber-400/20 bg-amber-400/[.04]'
        const statusLabel = successful ? '成功' : search.status === 'failed' ? '失敗' : '実行中'
        return <article id={splunkSearchAnchorId(search.id)} key={search.id} className={`scroll-mt-6 rounded-xl border p-4 ${tone}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs text-violet-200">{search.splNumber}</span><span className={`rounded border px-2 py-0.5 text-[9px] ${successful ? 'border-emerald-400/20 text-emerald-200' : search.status === 'failed' ? 'border-rose-400/20 text-rose-200' : 'border-amber-400/20 text-amber-200'}`}>{statusLabel}</span>{search.resultId !== undefined && <span className="code-chip">MCP result #{search.resultId}</span>}</div><span className="text-[10px] text-slate-600">{search.createdAt}</span></div>
          <div className="mt-3 grid gap-px overflow-hidden rounded-lg border border-white/8 bg-white/8 sm:grid-cols-2 lg:grid-cols-4"><Meta label="index" value={search.index ?? '未取得'} /><Meta label="earliest / latest" value={`${search.earliestTime ?? '未取得'} / ${search.latestTime ?? '未取得'}`} /><Meta label="時刻形式 / TZ" value={`${search.timeRangeFormat ?? '未取得'} / ${search.timeZone ?? '未取得'}`} /><Meta label="結果件数" value={search.resultCount === undefined ? '未取得' : `${search.resultCount}件`} /></div>
          {search.spl ? <details className="mt-3"><summary className="cursor-pointer text-[10px] text-slate-400">実際に記録されたSPL全文</summary><pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/25 p-3 font-mono text-[11px] leading-relaxed text-emerald-200/80">{search.spl}</pre></details> : <p className="mt-3 rounded border border-dashed border-white/10 p-3 text-[10px] text-slate-600">SPL本文は記録されていません。</p>}
          {savedResult && <details className="mt-3 rounded-lg border border-white/[.07] bg-black/15 p-3"><summary className="cursor-pointer text-[10px] font-medium text-violet-300">保存済みMCP検索結果 #{savedResult.id}</summary><pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 font-mono text-[10px] leading-relaxed text-slate-400">{JSON.stringify(savedResult.result, null, 2)}</pre>{savedResult.evidence && <p className="mt-3 text-[10px] leading-relaxed text-slate-500">記録された根拠: {savedResult.evidence}</p>}</details>}
          {search.resultId !== undefined && !savedResult && <p className="mt-3 rounded border border-amber-400/15 bg-amber-400/[.03] p-3 text-[10px] text-amber-200/70">MCP result #{search.resultId} の保存結果をこのタスクから取得できませんでした。</p>}
          <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={!search.spl} onClick={() => void copy(search, 'spl')} className="secondary-button"><CopyStatus copied={copied === `${search.id}:spl`} />SPLをコピー</button><button type="button" onClick={() => void copy(search, 'range')} className="secondary-button"><CopyStatus copied={copied === `${search.id}:range`} />検索期間をコピー</button><button type="button" disabled={!search.spl} onClick={() => void copy(search, 'bundle')} className="secondary-button"><CopyStatus copied={copied === `${search.id}:bundle`} />手動検証情報をコピー</button>{savedResult && <button type="button" onClick={() => void copy(search, 'result', savedResult)} className="secondary-button"><CopyStatus copied={copied === `${search.id}:result`} />保存結果をコピー</button>}</div>
          {search.timeRangeFormat === 'Splunk relative time expression' && <p className="mt-3 flex gap-2 text-[10px] text-amber-200/75"><AlertTriangle size={12} className="mt-0.5 shrink-0" />相対時刻の絶対範囲は記録されていません。再実行時に結果が変わる可能性があります。</p>}
          {search.resultCount === 0 && <p className="mt-3 flex gap-2 rounded-lg border border-amber-400/15 bg-amber-400/[.035] p-3 text-[10px] leading-relaxed text-amber-200/75"><AlertTriangle size={12} className="mt-0.5 shrink-0" />この実行済み検索の保存結果は0件です。表示されたindex・検索期間・条件内で証拠を確認できなかったことを示しますが、事象そのものが存在しないとは断定できません。</p>}
          {search.masked && <p className="mt-3 flex gap-2 text-[10px] text-amber-200/75"><AlertTriangle size={12} className="mt-0.5 shrink-0" />秘密情報のマスクにより、このSPLは元検索を完全には再現できない可能性があります。</p>}
          {search.error && <p className="mt-3 whitespace-pre-wrap rounded border border-rose-400/15 bg-rose-400/[.04] p-3 text-[10px] text-rose-200/75">{search.error}</p>}
          <p className="mt-3 font-mono text-[9px] text-slate-700">task {search.taskId} · event {search.eventId ?? '未取得'}</p>
        </article>
      })}
      {related.length === 0 && <p className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-slate-600">{resultIds === undefined ? '記録済みのSplunk検索はありません。' : '関連検索未特定'}</p>}
    </div>
  </div>
}

function CopyStatus({ copied }: { copied: boolean }) { return copied ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} /> }
function Meta({ label, value }: { label: string; value: string }) { return <div className="min-w-0 bg-[#0a1527] p-3"><p className="detail-label">{label}</p><p className="mt-1.5 truncate text-[10px] text-slate-400" title={value}>{value}</p></div> }
