import { useEffect, useState } from 'react'
import { analysisLocationUrl, dashboardPageUrl, readDashboardLocation } from '../shared/analysisRoute'
import type { CodexUsageWindow } from '../shared/codexUsage'
import type { OpenProject } from '../shared/projects'
import { Layout } from './components/Layout'
import { getCodexUsage, getOpenProject, listAnalysisTasks, listInvestigationCycles, subscribeAnalysisTasks } from './services/analysisTaskService'
import { AnalysisPage } from './pages/AnalysisPage'
import { HistoryPage } from './pages/HistoryPage'
import { OverviewPage } from './pages/OverviewPage'
import { TasksPage } from './pages/TasksPage'
import type { DashboardData, InvestigationCycle, PageId } from './types'

function currentLocation() {
  const url = new URL(window.location.href)
  return { page: readDashboardLocation(url.href).page, projectId: url.searchParams.get('project') }
}

const emptyData = { tasks: [], cycles: [] }

function App() {
  const [{ page: activePage, projectId }, setLocation] = useState(currentLocation)
  const [opened, setOpened] = useState<OpenProject>()
  const [projectError, setProjectError] = useState<{ id: string; message: string }>()
  const [loaded, setLoaded] = useState<{ id: string; data: Pick<DashboardData, 'tasks' | 'cycles'> }>()
  const [usage, setUsage] = useState<CodexUsageWindow[]>([])
  const project = opened?.id === projectId ? opened : undefined
  const data = loaded?.id === projectId ? loaded.data : emptyData

  useEffect(() => {
    const syncLocation = () => setLocation(currentLocation())
    window.addEventListener('popstate', syncLocation)
    return () => window.removeEventListener('popstate', syncLocation)
  }, [])

  function navigateTo(next: string) {
    window.history.pushState({ dashboardNavigation: true }, '', next)
    setLocation(currentLocation())
    window.scrollTo({ top: 0 })
  }

  function navigate(page: PageId, taskId?: string) {
    const current = new URL(window.location.href)
    current.hash = ''
    navigateTo(dashboardPageUrl(current.href, page, taskId))
  }

  function openAnalysis(rootId: string, candidateId: string, cycleId: string | null = null) {
    const current = new URL(window.location.href)
    current.hash = ''
    navigateTo(analysisLocationUrl(current.href, { rootId, candidateId, cycleId, roundNumber: null, view: null }))
  }

  function projectOpened(next: OpenProject) {
    const current = new URL(window.location.href)
    current.hash = ''
    current.searchParams.set('project', next.id)
    setOpened(next)
    setProjectError(undefined)
    navigateTo(dashboardPageUrl(current.href, 'tasks', next.initialTaskId))
  }

  function openCycle(cycle: InvestigationCycle) { openAnalysis(cycle.rootTaskId, cycle.candidateId, cycle.id) }
  function goHome() { navigate('overview') }

  function goBack() {
    if (window.history.state?.dashboardNavigation) window.history.back()
    else goHome()
  }

  useEffect(() => {
    if (!projectId || activePage === 'overview') return
    let active = true
    void getOpenProject(projectId).then((value) => {
      if (active) setOpened(value)
    }).catch((error: Error) => {
      if (active) setProjectError({ id: projectId, message: error.message })
    })
    return () => { active = false }
  }, [activePage, projectId])

  useEffect(() => {
    if (!projectId) return
    if (activePage !== 'tasks' && activePage !== 'analysis') return
    let active = true
    async function refreshUsage() {
      const windows = await getCodexUsage().catch(() => [])
      if (active) setUsage(windows)
    }
    void refreshUsage()
    const interval = window.setInterval(() => void refreshUsage(), 30_000)
    return () => { active = false; window.clearInterval(interval) }
  }, [activePage, projectId])

  useEffect(() => {
    if (!projectId) return
    let active = true
    async function refresh() {
      try {
        const [tasks, cycles] = await Promise.all([listAnalysisTasks(), listInvestigationCycles()])
        if (!active) return
        setLoaded({ id: projectId!, data: { tasks, cycles } })
      } catch {
        // Keep the most recently loaded results during a temporary API outage.
      }
    }
    void refresh()
    const unsubscribe = subscribeAnalysisTasks(() => void refresh())
    const interval = window.setInterval(() => void refresh(), 5_000)
    return () => { active = false; unsubscribe(); window.clearInterval(interval) }
  }, [projectId])

  return (
    <Layout>
      {activePage === 'overview' && <OverviewPage onOpened={projectOpened} />}
      {activePage !== 'overview' && !project && <div className="screen-page">
        <p role="status">{projectError?.id === projectId ? projectError?.message : projectId ? 'プロジェクトを読み込み中…' : 'TOPのOpenProjectからプロジェクトを開いてください。'}</p>
        <button type="button" className="framed-button" onClick={goHome}>TOP</button>
      </div>}
      {project && activePage === 'tasks' && <TasksPage key={project.id} project={project} tasks={data.tasks} cycles={data.cycles} usage={usage} onOpenAnalysis={openAnalysis} onOpenCycle={openCycle} onHistory={() => navigate('history')} onBack={goBack} onGoHome={goHome} />}
      {project && activePage === 'analysis' && <AnalysisPage key={project.id} data={data} usage={usage} onReturnToTasks={(id) => navigate('tasks', id)} onGoHome={goHome} />}
      {project && activePage === 'history' && <HistoryPage key={project.id} projectName={project.name} tasks={data.tasks} cycles={data.cycles} onOpenCycle={openCycle} onTasks={(id) => navigate('tasks', id)} onGoHome={goHome} />}
    </Layout>
  )
}

export default App
