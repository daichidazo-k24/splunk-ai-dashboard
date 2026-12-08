export const dashboardPageIds = ['overview', 'tasks', 'analysis', 'history'] as const

export type DashboardPageId = typeof dashboardPageIds[number]
export const analysisViews = ['requirements', 'round', 'report'] as const
export type AnalysisView = typeof analysisViews[number]

export interface AnalysisLocation {
  page: DashboardPageId
  rootId?: string
  candidateId?: string
  cycleId?: string
  roundNumber?: number
  view?: AnalysisView
}

export interface AnalysisLocationPatch {
  rootId?: string | null
  candidateId?: string | null
  cycleId?: string | null
  roundNumber?: number | null
  view?: AnalysisView | null
}

const routeKeys = {
  rootId: 'analysisRoot',
  candidateId: 'candidate',
  cycleId: 'cycle',
  roundNumber: 'round',
  view: 'view',
} as const

function asUrl(value: string): URL {
  return new URL(value, 'http://localhost')
}

export function readDashboardLocation(value: string): AnalysisLocation {
  const url = asUrl(value)
  const requestedPage = url.searchParams.get('page')
  const page = dashboardPageIds.includes(requestedPage as DashboardPageId) ? requestedPage as DashboardPageId : 'overview'
  const rawRound = Number(url.searchParams.get(routeKeys.roundNumber))
  const roundNumber = Number.isSafeInteger(rawRound) && rawRound > 0 ? rawRound : undefined
  const rootId = url.searchParams.get(routeKeys.rootId) || undefined
  const candidateId = url.searchParams.get(routeKeys.candidateId) || undefined
  const cycleId = url.searchParams.get(routeKeys.cycleId) || undefined
  const view = analysisViews.find((value) => value === url.searchParams.get(routeKeys.view))
  return { page, rootId, candidateId, cycleId, roundNumber, ...(view ? { view } : {}) }
}

export function dashboardPageUrl(value: string, page: DashboardPageId, taskId?: string): string {
  const url = asUrl(value)
  url.searchParams.set('page', page)
  if (page === 'tasks' && taskId) url.searchParams.set('task', taskId)
  else url.searchParams.delete('task')
  if (page !== 'analysis') {
    Object.values(routeKeys).forEach((key) => url.searchParams.delete(key))
  }
  return `${url.pathname}${url.search}${url.hash}`
}

export function analysisLocationUrl(value: string, patch: AnalysisLocationPatch): string {
  const url = asUrl(value)
  url.searchParams.set('page', 'analysis')
  url.searchParams.delete('task')
  for (const [property, key] of Object.entries(routeKeys) as Array<[keyof AnalysisLocationPatch, string]>) {
    if (!(property in patch)) continue
    const next = patch[property]
    if (next === null || next === undefined || next === '') url.searchParams.delete(key)
    else url.searchParams.set(key, String(next))
  }
  return `${url.pathname}${url.search}${url.hash}`
}
