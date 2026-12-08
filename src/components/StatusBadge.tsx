import { AlertTriangle, Ban, CheckCircle2, Clock3, LoaderCircle, Search, XCircle } from 'lucide-react'
import type { AttackVerdict, InvestigationStatus, TaskStatus } from '../types'

const taskConfig: Record<TaskStatus, { label: string; iconColor: string; icon: typeof Clock3 }> = {
  running: { label: '実行中', iconColor: 'text-[#31577d]', icon: LoaderCircle },
  cancelling: { label: 'キャンセル中', iconColor: 'text-[#855900]', icon: LoaderCircle },
  completed: { label: '完了', iconColor: 'text-[#186142]', icon: CheckCircle2 },
  failed: { label: '失敗', iconColor: 'text-[#a12738]', icon: XCircle },
  cancelled: { label: 'キャンセル済み', iconColor: 'text-[#586475]', icon: Ban },
  queued: { label: '待機中', iconColor: 'text-[#586475]', icon: Clock3 },
}

const investigationConfig: Record<InvestigationStatus, { label: string; className: string }> = {
  unreviewed: { label: '未調査', className: 'border-slate-400/20 bg-slate-400/10 text-slate-300' },
  investigating: { label: '調査中', className: 'border-sky-400/20 bg-sky-400/10 text-sky-300' },
  'action-required': { label: '要対応', className: 'border-rose-400/20 bg-rose-400/10 text-rose-300' },
  resolved: { label: '対応済み', className: 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300' },
}

const verdictConfig: Record<AttackVerdict, { label: string; className: string; icon: typeof Search }> = {
  confirmed: { label: '成功の可能性：高', className: 'border-rose-400/20 bg-rose-400/10 text-rose-300', icon: AlertTriangle },
  suspicious: { label: '要調査', className: 'border-amber-400/20 bg-amber-400/10 text-amber-300', icon: Search },
  'not-confirmed': { label: '成功未確認', className: 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300', icon: CheckCircle2 },
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const config = taskConfig[status]
  const Icon = config.icon
  return <span className="paper-label"><Icon className={`${config.iconColor} ${status === 'running' || status === 'cancelling' ? 'animate-spin' : ''}`} size={14} aria-hidden="true" />{config.label}</span>
}

export function InvestigationBadge({ status }: { status: InvestigationStatus }) {
  const config = investigationConfig[status]
  return <span className={`status-badge ${config.className}`}>{config.label}</span>
}

export function VerdictBadge({ verdict }: { verdict: AttackVerdict }) {
  const config = verdictConfig[verdict]
  const Icon = config.icon
  return <span className={`status-badge ${config.className}`}><Icon size={12} />{config.label}</span>
}
