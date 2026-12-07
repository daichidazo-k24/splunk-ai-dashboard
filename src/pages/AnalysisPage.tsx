import { PhaseWorkflow } from '../components/PhaseWorkflow'
import type { DashboardData } from '../types'

export function AnalysisPage({ data }: { data: DashboardData }) {
  return <div className="mx-auto max-w-[1500px]"><PhaseWorkflow tasks={data.tasks} cycles={data.cycles} /></div>
}
