import {
  Activity,
  BarChart3,
  CircleHelp,
  ClipboardList,
  History,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
} from 'lucide-react'
import { useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { BackendConnectionStatus, PageId } from '../types'

interface LayoutProps {
  activePage: PageId
  onNavigate: (page: PageId) => void
  backendStatus: BackendConnectionStatus
  storage: string
  children: React.ReactNode
}

const navigation: { id: PageId; label: string; shortLabel: string; description: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Overview', shortLabel: '概要', description: '調査状況', icon: LayoutDashboard },
  { id: 'tasks', label: 'Tasks', shortLabel: 'タスク', description: '実行と結果', icon: ClipboardList },
  { id: 'analysis', label: 'Analysis', shortLabel: '分析', description: '候補と根拠', icon: BarChart3 },
  { id: 'history', label: 'History', shortLabel: '履歴', description: '保存済み調査', icon: History },
]

const pageMeta: Record<PageId, { title: string; description: string }> = {
  overview: { title: 'Overview', description: 'Splunk調査の全体状況' },
  tasks: { title: 'Analysis tasks', description: 'Codexから収集した実行状況と結果' },
  analysis: { title: 'Analysis results', description: '検出した候補、根拠、判断の流れ' },
  history: { title: 'Analysis history', description: '保存済みの分析結果と調査状態' },
}

export function Layout({ activePage, onNavigate, backendStatus, storage, children }: LayoutProps) {
  const [collapsed, setCollapsed] = useState(false)
  const current = pageMeta[activePage]
  const statusLabel = backendStatus === 'online' ? '接続中' : backendStatus === 'checking' ? '確認中' : '停止中'

  return (
    <div className="min-h-screen bg-[#0c1017] text-[#a8b1bd]">
      <div className="flex min-h-screen">
        <aside className={`hidden shrink-0 border-r border-white/8 bg-[#080b10] md:flex md:flex-col ${collapsed ? 'w-16' : 'w-64'}`}>
          <div className={`flex h-16 items-center border-b border-white/8 ${collapsed ? 'justify-center px-3' : 'gap-3 px-5'}`}>
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#181f29] text-[#45c8d6]">
              <ShieldCheck size={18} strokeWidth={1.5} />
            </div>
            {!collapsed && <div className="min-w-0"><p className="truncate text-[15px] font-semibold text-[#f0f4f8]">Sentinel AI</p><p className="mt-0.5 text-xs text-[#74808e]">Splunk investigation</p></div>}
          </div>

          <div className="px-3 py-5">
            {!collapsed && <p className="mb-2 px-2 text-xs text-[#74808e]">Workspace</p>}
            <nav className="space-y-1" aria-label="メインナビゲーション">
              {navigation.map((item) => {
                const Icon = item.icon
                const active = activePage === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    title={collapsed ? item.label : undefined}
                    className={`group flex h-11 w-full items-center rounded-lg text-left transition-colors duration-150 ${collapsed ? 'justify-center px-2' : 'gap-3 px-3'} ${active ? 'border border-white/10 bg-[#181f29] text-[#f0f4f8]' : 'border border-transparent text-[#74808e] hover:bg-[#121720] hover:text-[#a8b1bd]'}`}
                  >
                    <Icon size={17} strokeWidth={1.5} className={active ? 'text-[#45c8d6]' : 'shrink-0'} />
                    {!collapsed && <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{item.label}</span><span className="block text-xs text-[#74808e]">{item.description}</span></span>}
                  </button>
                )
              })}
            </nav>
          </div>

          <div className="mx-3 mt-auto mb-3">
            {!collapsed && (
              <div className="mb-3 rounded-lg border border-white/8 bg-[#121720] p-3">
                <div className="flex items-center gap-2 text-xs font-medium text-[#a8b1bd]"><span className="size-1.5 rounded-full bg-[#45c8d6]" />ローカル検証環境</div>
                <p className="mt-2 text-xs leading-5 text-[#74808e]">サンプルとSplunk実データを明確に区別</p>
              </div>
            )}
            <button type="button" onClick={() => setCollapsed((value) => !value)} className="flex h-9 w-full items-center justify-center gap-2 rounded-lg text-xs text-[#74808e] transition-colors hover:bg-[#121720] hover:text-[#a8b1bd]">
              {collapsed ? <PanelLeftOpen size={16} strokeWidth={1.5} /> : <><PanelLeftClose size={16} strokeWidth={1.5} />サイドバーを閉じる</>}
            </button>
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-white/8 bg-[#0c1017]/95 backdrop-blur-md">
            <div className="flex h-16 items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
              <div className="min-w-0">
                <h1 className="truncate text-xl font-medium text-[#f0f4f8]">{current.title}</h1>
                <p className="mt-0.5 truncate text-xs text-[#74808e]">{current.description}</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="hidden h-8 items-center gap-2 rounded-lg border border-white/8 bg-[#121720] px-3 text-xs text-[#74808e] sm:flex">
                  <span className={`size-1.5 rounded-full ${backendStatus === 'online' ? 'bg-emerald-400' : backendStatus === 'checking' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                  管理API <span className="text-[#a8b1bd]">{statusLabel}</span>
                </div>
                <div className="hidden h-8 items-center gap-2 rounded-lg border border-white/8 bg-[#121720] px-3 text-xs text-[#74808e] lg:flex"><Activity size={14} strokeWidth={1.5} />{storage}</div>
                <button type="button" className="icon-button" aria-label="ヘルプ"><CircleHelp size={17} strokeWidth={1.5} /></button>
              </div>
            </div>
            <nav className="grid grid-cols-4 border-t border-white/8 md:hidden" aria-label="モバイルナビゲーション">
              {navigation.map((item) => {
                const Icon = item.icon
                const active = activePage === item.id
                return <button type="button" key={item.id} onClick={() => onNavigate(item.id)} className={`flex h-11 items-center justify-center gap-2 border-b-2 text-xs transition-colors ${active ? 'border-[#45c8d6] bg-[#121720] text-[#f0f4f8]' : 'border-transparent text-[#74808e]'}`}><Icon size={15} strokeWidth={1.5} className={active ? 'text-[#45c8d6]' : ''} />{item.shortLabel}</button>
              })}
            </nav>
          </header>

          <main className="p-4 sm:p-6 lg:p-8">{children}</main>
        </div>
      </div>
    </div>
  )
}
