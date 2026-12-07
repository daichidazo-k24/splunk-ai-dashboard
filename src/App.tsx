import { useEffect, useState } from 'react'
import { dashboardPageUrl, readDashboardLocation } from '../shared/analysisRoute'
import { Layout } from './components/Layout'
import { getDashboardData } from './services/dashboardService'
import { getManagementHealth, listAnalysisTasks, listInvestigationCycles, subscribeAnalysisTasks } from './services/analysisTaskService'
import { AnalysisPage } from './pages/AnalysisPage'
import { HistoryPage } from './pages/HistoryPage'
import { OverviewPage } from './pages/OverviewPage'
import { TasksPage } from './pages/TasksPage'
import type { BackendConnectionStatus, CodexCollectorStatus, DashboardData, PageId, Phase2AutoRunnerStatus } from './types'

function App() {
  const [activePage, setActivePage] = useState<PageId>(() => readDashboardLocation(window.location.href).page)
  const [data, setData] = useState<DashboardData>(() => getDashboardData())
  const [backendStatus, setBackendStatus] = useState<BackendConnectionStatus>('checking')
  const [storage, setStorage] = useState('SQLite確認中')
  const [writeAuthConfigured, setWriteAuthConfigured] = useState(false)
  const [collectorStatus, setCollectorStatus] = useState<CodexCollectorStatus>({ enabled: false, state: 'disabled', clients: 0 })
  const [autoRunnerStatus, setAutoRunnerStatus] = useState<Phase2AutoRunnerStatus>({ enabled: false, state: 'disabled' })

  useEffect(() => {
    const syncLocation = () => setActivePage(readDashboardLocation(window.location.href).page)
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])

  function navigate(page: PageId) {
    const next = dashboardPageUrl(window.location.href, page)
    window.history.pushState(null, '', next)
    setActivePage(page)
  }

  useEffect(() => {
    let active = true
    async function refresh() {
      const health = await getManagementHealth()
      if (!active) return
      setBackendStatus(health.backend)
      setStorage(health.storage ?? 'SQLite未確認')
      setWriteAuthConfigured(Boolean(health.writeAuthConfigured))
      if (health.codexCollector) setCollectorStatus(health.codexCollector)
      if (health.phase2AutoRunner) setAutoRunnerStatus(health.phase2AutoRunner)
      try {
        const [tasks, cycles] = await Promise.all([listAnalysisTasks(), listInvestigationCycles()])
        if (!active) return
        setData((current) => ({ ...current, cycles, tasks: [...tasks, ...current.tasks.filter((task) => !task.isLive)] }))
      } catch {
        // API停止中もサンプルデータを明示した状態で表示します。
      }
    }
    void refresh()
    const unsubscribe = subscribeAnalysisTasks(() => void refresh())
    const interval = window.setInterval(() => void refresh(), 5_000)
    return () => { active = false; unsubscribe(); window.clearInterval(interval) }
  }, [])

  return (
    <Layout activePage={activePage} onNavigate={navigate} backendStatus={backendStatus} storage={storage}>
      {activePage === 'overview' && <OverviewPage data={data} onNavigate={navigate} backendStatus={backendStatus} storage={storage} writeAuthConfigured={writeAuthConfigured} />}
      {activePage === 'tasks' && <TasksPage tasks={data.tasks} collectorStatus={collectorStatus} autoRunnerStatus={autoRunnerStatus} />}
      {activePage === 'analysis' && <AnalysisPage data={data} />}
      {activePage === 'history' && <HistoryPage data={data} />}
    </Layout>
  )
}

export default App
