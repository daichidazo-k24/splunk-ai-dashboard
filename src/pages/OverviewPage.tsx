import { ArrowRight, Clock3, Database, Server } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { TaskStatusBadge } from '../components/StatusBadge'
import type { BackendConnectionStatus, DashboardData, PageId } from '../types'

interface Props { data: DashboardData; onNavigate: (page: PageId) => void; backendStatus: BackendConnectionStatus; storage: string; writeAuthConfigured: boolean }

export function OverviewPage({ data, onNavigate, backendStatus, storage, writeAuthConfigured }: Props) {
  const realTasks = data.tasks.filter((task) => task.isLive)
  const recent = (realTasks.length ? realTasks : data.tasks.filter((task) => !task.isLive)).slice(0, 5)
  const kpis = [
    { label: 'Phase 1候補', value: realTasks.filter((task) => task.phase === 1).reduce((sum, task) => sum + (task.phaseItemTotal ?? 0), 0), note: '構造化された不審通信候補', accent: true },
    { label: '詳細分析中', value: data.cycles.filter((cycle) => cycle.status === 'active').length, note: 'Phase 2調査サイクル' },
    { label: '保留中', value: data.cycles.filter((cycle) => cycle.status === 'held').length, note: '後から再開可能' },
    { label: '総評待ち・完了', value: data.cycles.filter((cycle) => ['closed', 'summarizing', 'summarized'].includes(cycle.status)).length, note: '明示判断済みの候補' },
    { label: '失敗・中断', value: realTasks.filter((task) => task.status === 'failed' || task.status === 'cancelled').length, note: '再調査判断が必要' },
  ]

  return (
    <div className="mx-auto max-w-[1500px] space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="max-w-2xl text-sm leading-6 text-[#a8b1bd]">ログ分析タスク、検出候補、三段階の調査状況を一か所で確認します</p>
          <p className="mt-1.5 flex items-center gap-2 text-xs text-[#74808e]"><Clock3 size={14} strokeWidth={1.5} />Codexの実行はVS CodeまたはCodex CLIから行います</p>
        </div>
        <button type="button" onClick={() => onNavigate('tasks')} className="primary-button">タスク一覧<ArrowRight size={15} strokeWidth={1.5} /></button>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {kpis.map(({ label, value, note, accent }) => (
          <article key={label} className="panel min-h-32 p-5">
            <p className="text-xs text-[#74808e]">{label}</p>
            <p className={`mt-4 text-[32px] font-medium leading-none tabular-nums ${accent ? 'text-[#45c8d6]' : 'text-[#f0f4f8]'}`}>{value}</p>
            <p className="mt-4 text-xs leading-5 text-[#74808e]">{note}</p>
          </article>
        ))}
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,.7fr)]">
        <section className="panel p-5 sm:p-6">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div><h2 className="section-title">攻撃候補の推移</h2><p className="section-description">UI確認用サンプル・実データではありません</p></div>
            <span className="sample-pill">Sample</span>
          </div>
          <div className="h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.attackTimeline} margin={{ left: -20, right: 8, top: 8 }}>
                <CartesianGrid stroke="rgba(240,244,248,.07)" vertical={false} />
                <XAxis dataKey="time" axisLine={false} tickLine={false} tick={{ fill: '#74808e', fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#74808e', fontSize: 11 }} />
                <Tooltip contentStyle={{ background: '#181f29', border: '1px solid rgba(240,244,248,.10)', borderRadius: 8, color: '#f0f4f8' }} cursor={{ stroke: 'rgba(69,200,214,.35)' }} />
                <Area type="monotone" dataKey="candidates" stroke="#45c8d6" strokeWidth={2} fill="rgba(69,200,214,.08)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="panel p-5 sm:p-6">
          <h2 className="section-title">管理基盤</h2>
          <p className="section-description">ローカル環境の稼働状態</p>
          <div className="mt-5 divide-y divide-white/8 rounded-lg border border-white/8 bg-[#0c1017]">
            <div className="flex items-center gap-3 p-4"><Server size={17} strokeWidth={1.5} className="text-[#74808e]" /><div className="min-w-0"><p className="text-sm text-[#f0f4f8]">管理API</p><p className="mt-0.5 text-xs text-[#74808e]">127.0.0.1限定</p></div><span className={`ml-auto size-2 rounded-full ${backendStatus === 'online' ? 'bg-emerald-400' : backendStatus === 'checking' ? 'bg-amber-400' : 'bg-rose-400'}`} aria-label={backendStatus} /></div>
            <div className="flex items-center gap-3 p-4"><Database size={17} strokeWidth={1.5} className="text-[#74808e]" /><div className="min-w-0"><p className="truncate text-sm text-[#f0f4f8]">{storage}</p><p className="mt-0.5 text-xs text-[#74808e]">再起動後も保持</p></div></div>
          </div>
          <p className="mt-4 rounded-lg border border-white/8 bg-[#0c1017] p-3 text-xs leading-5 text-[#74808e]">{writeAuthConfigured ? '互換用の手動書き込みAPI認証は設定済みです' : '手動書き込みAPIは無効です。App Serverの自動収集には影響しません'}</p>
        </section>
      </div>

      <section className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/8 px-5 py-4 sm:px-6">
          <div><h2 className="section-title">直近の分析タスク</h2><p className="section-description">{realTasks.length ? 'SQLiteに保存された実タスク' : '実タスク未登録のためサンプルを表示'}</p></div>
          <button type="button" onClick={() => onNavigate('tasks')} className="secondary-button">すべて表示<ArrowRight size={14} strokeWidth={1.5} /></button>
        </div>
        <div className="overflow-x-auto">
          <table className="data-table min-w-[760px]">
            <thead><tr><th>タスク</th><th>対象</th><th>更新日時</th><th>状態</th></tr></thead>
            <tbody>{recent.map((task) => <tr key={task.id}><td><div className="flex items-center gap-2"><span className="font-mono text-[11px] text-[#45c8d6]">{task.id}</span><span className="sample-pill">{task.isLive ? 'Live' : 'Sample'}</span></div><p className="mt-1.5 max-w-[440px] truncate text-sm text-[#a8b1bd]">{task.instruction}</p></td><td><span className="code-chip">{task.index}</span></td><td className="text-xs text-[#74808e] tabular-nums">{task.updatedAt ?? task.createdAt}</td><td><TaskStatusBadge status={task.status} /></td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
