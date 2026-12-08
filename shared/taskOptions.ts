export const SPLUNK_INDEXES = [
  'example',
  'web_access',
  'auth_logs',
  'waf',
  'proxy_logs',
] as const

export const ANALYSIS_PERIODS = [
  '過去6時間',
  '過去24時間',
  '過去48時間',
  '過去7日間',
  '過去30日間',
] as const

export type SplunkIndex = (typeof SPLUNK_INDEXES)[number]
export type AnalysisPeriod = (typeof ANALYSIS_PERIODS)[number]
export const DEFAULT_WEB_ANALYSIS_PERIOD: AnalysisPeriod = '過去24時間'

export function isSplunkIndex(value: unknown): value is SplunkIndex {
  return typeof value === 'string' && SPLUNK_INDEXES.some((index) => index === value)
}

export function isFixedSplunkIndexName(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)
}

export function parseSplunkIndexInput(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.trim().replace(/^index\s*=\s*/i, '')
  return isFixedSplunkIndexName(name) ? name : undefined
}

export function isAnalysisPeriod(value: unknown): value is AnalysisPeriod {
  return typeof value === 'string' && ANALYSIS_PERIODS.some((period) => period === value)
}
