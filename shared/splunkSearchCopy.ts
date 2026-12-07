export interface SplunkSearchCopyInput {
  spl?: string
  earliestTime?: string
  latestTime?: string
  timeRangeFormat?: string
  timeZone?: string
}

export function splunkSearchAnchorId(id: string): string {
  return `splunk-search-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`
}

export function formatSplunkSearchCopy(search: SplunkSearchCopyInput, includeTimeRange: boolean): string {
  if (!search.spl) return ''
  if (!includeTimeRange) return search.spl
  const lines = ['SPL:', search.spl, '', 'Search time parameters:']
  lines.push(`earliest: ${search.earliestTime ?? 'not recorded'}`)
  lines.push(`latest: ${search.latestTime ?? 'not recorded'}`)
  lines.push(`format: ${search.timeRangeFormat ?? 'not recorded'}`)
  lines.push(`timezone: ${search.timeZone ?? 'not recorded'}`)
  return lines.join('\n')
}
