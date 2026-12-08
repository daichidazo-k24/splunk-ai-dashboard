import type { CodexUsageWindow } from '../../shared/codexUsage'
import { PhaseWorkflow } from '../components/PhaseWorkflow'
import type { DashboardData } from '../types'

export function AnalysisPage({ data, usage, onReturnToTasks, onGoHome }: {
  data: Pick<DashboardData, 'tasks' | 'cycles'>
  usage: CodexUsageWindow[]
  onReturnToTasks: (id?: string) => void
  onGoHome: () => void
}) {
  return <PhaseWorkflow tasks={data.tasks} cycles={data.cycles} usage={usage} onReturnToTasks={onReturnToTasks} onGoHome={onGoHome} />
}
