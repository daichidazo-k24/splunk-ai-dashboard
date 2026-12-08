import { useEffect, useState } from 'react'
import { analysisLocationUrl, dashboardPageUrl, readDashboardLocation } from '../shared/analysisRoute'
import type { CodexUsageWindow } from '../shared/codexUsage'
import { Layout } from './components/Layout'
import { getCodexUsage, listAnalysisTasks, listInvestigationCycles, subscribeAnalysisTasks } from './services/analysisTaskService'
import { AnalysisPage } from './pages/AnalysisPage'
import { HistoryPage } from './pages/HistoryPage'
import { OverviewPage } from './pages/OverviewPage'
import { TasksPage } from './pages/TasksPage'
import type { DashboardData, PageId } from './types'

function App() {
  const [activePage, setActivePage] = useState<PageId>(() => readDashboardLocation(window.location.href).page)
  const [data, setData] = useState<Pick<DashboardData, 'tasks' | 'cycles'>>({ tasks: [], cycles: [] })
  const [usage, setUsage] = useState<CodexUsageWindow[]>([])

  useEffect(() => {
    const syncLocation = () => setActivePage(readDashboardLocation(window.location.href).page)
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])

  function navigateTo(next: string) {
    window.history.pushState({ dashboardNavigation: true }, '', next)
    setActivePage(readDashboardLocation(next).page)
    window.scrollTo({ top: 0 })
  }

  function navigate(page: PageId, taskId?: string) {
    const current = new URL(window.location.href)
    current.hash = ''
    navigateTo(dashboardPageUrl(current.href, page, taskId))
  }

  function openAnalysis(rootId: string, candidateId: string) {
    const current = new URL(window.location.href)
    current.hash = ''
    navigateTo(analysisLocationUrl(current.href, { rootId, candidateId, cycleId: null, roundNumber: null, view: null }))
  }

  function goHome() { navigate('overview') }

  function goBack() {
    if (window.history.state?.dashboardNavigation) window.history.back()
    else goHome()
  }

  useEffect(() => {
    if (activePage !== 'tasks' && activePage !== 'analysis') return
    let active = true
    async function refreshUsage() {
      const windows = await getCodexUsage().catch(() => [])
      if (active) setUsage(windows)
    }
    void refreshUsage()
    const interval = window.setInterval(() => void refreshUsage(), 30_000)
    return () => { active = false; window.clearInterval(interval) }
  }, [activePage])

  useEffect(() => {
    let active = true
    async function refresh() {
      try {
        const [tasks, cycles] = await Promise.all([listAnalysisTasks(), listInvestigationCycles()])
        if (!active) return
        setData({ tasks, cycles })
      } catch {
        // Keep the most recently loaded results during a temporary API outage.
      }
    }
    void refresh()
    const unsubscribe = subscribeAnalysisTasks(() => void refresh())
    const interval = window.setInterval(() => void refresh(), 5_000)
    return () => { active = false; unsubscribe(); window.clearInterval(interval) }
  }, [])

  return (
    <Layout>
      {activePage === 'overview' && <OverviewPage onNavigate={navigate} onStarted={(id) => navigate('tasks', id)} />}
      {activePage === 'tasks' && <TasksPage tasks={data.tasks} usage={usage} onOpenAnalysis={openAnalysis} onBack={goBack} onGoHome={goHome} />}
      {activePage === 'analysis' && <AnalysisPage data={data} usage={usage} onReturnToTasks={(id) => navigate('tasks', id)} onGoHome={goHome} />}
      {activePage === 'history' && <HistoryPage tasks={data.tasks} onGoHome={goHome} />}
    </Layout>
  )
}

export default App
