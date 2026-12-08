import { isFixedSplunkIndexName } from '../shared/taskOptions.js'

export const ALLOWED_SPLUNK_MCP_TOOLS = [
  'splunk_run_query',
  'splunk_get_indexes',
  'splunk_get_index_info',
  'splunk_get_info',
  'splunk_get_metadata',
  'splunk_get_user_info',
] as const

export const ALLOWED_SPL_COMMANDS = [
  'search', 'where', 'fields', 'table', 'rename', 'eval', 'fieldformat',
  'rex', 'regex', 'spath', 'xpath', 'xmlkv', 'kv',
  'dedup', 'sort', 'reverse', 'head', 'tail', 'sample',
  'stats', 'eventstats', 'streamstats', 'timechart', 'chart', 'top', 'rare',
  'bin', 'bucket', 'transaction', 'tstats', 'metadata', 'pivot',
  'convert', 'fillnull', 'filldown', 'makemv', 'mvcombine', 'mvexpand', 'nomv',
  'addtotals', 'accum', 'delta', 'autoregress', 'trendline', 'predict', 'cluster',
  'iplocation', 'geostats', 'join', 'append', 'appendcols', 'multisearch',
  'format', 'return',
] as const

const allowedToolSet = new Set<string>(ALLOWED_SPLUNK_MCP_TOOLS)
const allowedCommandSet = new Set<string>(ALLOWED_SPL_COMMANDS)

export function isAllowedSplunkMcpTool(value: unknown): value is (typeof ALLOWED_SPLUNK_MCP_TOOLS)[number] {
  return typeof value === 'string' && allowedToolSet.has(value)
}

export type SplValidationResult =
  | { valid: true; commands: string[]; indexes: string[] }
  | { valid: false; error: string; command?: string }

interface BracketResult { content?: string; end?: number; error?: string }

function readBracket(source: string, start: number): BracketResult {
  let depth = 1
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]!
    if (quote) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === quote) quote = null
      continue
    }
    if (character === '"' || character === "'") quote = character
    else if (character === '[') depth += 1
    else if (character === ']') {
      depth -= 1
      if (depth === 0) return { content: source.slice(start, index), end: index }
    }
  }
  return { error: quote ? '引用符が閉じられていません。' : 'サブサーチの角括弧が閉じられていません。' }
}

function validatePipeline(source: string, commands: string[], depth = 0): string | undefined {
  if (depth > 8) return 'サブサーチの入れ子が深すぎます。'
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!
    if (quote) {
      current += character
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === quote) quote = null
      continue
    }
    if (character === '"' || character === "'") { quote = character; current += character; continue }
    if (character === '`') return 'マクロ展開とバッククォートコメントは許可されていません。'
    if (character === ';') return '複数文を連結するセミコロンは許可されていません。'
    if (character === ']') return '対応する開始角括弧がないサブサーチ終端です。'
    if (character === '[') {
      const bracket = readBracket(source, index + 1)
      if (bracket.error || bracket.content === undefined || bracket.end === undefined) return bracket.error ?? 'サブサーチを解析できません。'
      const nestedError = validatePipeline(bracket.content, commands, depth + 1)
      if (nestedError) return nestedError
      current += ' [validated_subsearch] '
      index = bracket.end
      continue
    }
    if (character === '|') { segments.push(current); current = ''; continue }
    current += character
  }
  if (quote) return '引用符が閉じられていません。'
  segments.push(current)

  const nonEmpty = segments.map((segment) => segment.trim()).filter(Boolean)
  if (nonEmpty.length === 0) return 'SPLが空です。'
  const beginsWithPipe = source.trimStart().startsWith('|')
  for (let index = 0; index < nonEmpty.length; index += 1) {
    const segment = nonEmpty[index]!
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\b/.exec(segment)
    let command: string
    if (index === 0 && !beginsWithPipe && !match) command = 'search'
    else if (index === 0 && !beginsWithPipe && match && !allowedCommandSet.has(match[1]!.toLowerCase())) {
      // A base search must begin with a field expression such as `index=...`.
      // Bare leading words are ambiguous with generating commands, so callers
      // must use the explicit `search` command for free-text predicates.
      if (/^[A-Za-z_][A-Za-z0-9_.-]*\s*=/.test(segment)) command = 'search'
      else return `許可されていないSPLコマンドです: ${match[1]!.toLowerCase()}`
    }
    else if (!match) return `パイプラインのコマンドを解析できません: ${segment.slice(0, 40)}`
    else command = match[1]!.toLowerCase()
    if (!allowedCommandSet.has(command)) return `許可されていないSPLコマンドです: ${command}`
    commands.push(command)
  }
  return undefined
}

function extractIndexes(source: string): { indexes?: string[]; error?: string } {
  const indexes: string[] = []
  for (let index = 0; index < source.length;) {
    const match = /\bindex\b/iy
    match.lastIndex = index
    const found = match.exec(source)
    if (!found) { index += 1; continue }
    let cursor = match.lastIndex
    while (/\s/.test(source[cursor] ?? '')) cursor += 1
    if (source[cursor] !== '=') { index = cursor + 1; continue }
    cursor += 1
    while (/\s/.test(source[cursor] ?? '')) cursor += 1
    let value = ''
    const quote = source[cursor] === '"' || source[cursor] === "'" ? source[cursor] : undefined
    if (quote) {
      cursor += 1
      while (cursor < source.length && source[cursor] !== quote) {
        if (source[cursor] === '\\' && cursor + 1 < source.length) cursor += 1
        value += source[cursor] ?? ''
        cursor += 1
      }
      if (source[cursor] !== quote) return { error: 'index指定の引用符が閉じられていません。' }
      cursor += 1
    } else {
      while (cursor < source.length && !/[\s|,\])]/.test(source[cursor]!)) { value += source[cursor]; cursor += 1 }
    }
    if (!isFixedSplunkIndexName(value)) return { error: `固定名ではないindex指定は許可されていません: ${value || '(empty)'}` }
    indexes.push(value)
    index = cursor
  }
  return { indexes }
}

export function validateReadOnlySpl(spl: string, allowedIndexes: readonly string[]): SplValidationResult {
  const trimmed = spl.trim()
  if (!trimmed) return { valid: false, error: 'SPLは必須です。' }
  if (/^@spl2\b/i.test(trimmed)) return { valid: false, error: 'このアプリでは検証範囲を明確にするためSPL2を許可していません。' }
  const commands: string[] = []
  const pipelineError = validatePipeline(trimmed, commands)
  if (pipelineError) {
    const command = /許可されていないSPLコマンドです: ([\w-]+)/.exec(pipelineError)?.[1]
    return { valid: false, error: pipelineError, command }
  }
  const indexResult = extractIndexes(trimmed)
  if (indexResult.error) return { valid: false, error: indexResult.error }
  const indexes = [...new Set(indexResult.indexes ?? [])]
  if (indexes.length === 0) return { valid: false, error: '検索対象を固定するindex=<name>の明示が必要です。' }
  const allowed = new Set(allowedIndexes.map((index) => index.toLowerCase()))
  const disallowed = indexes.find((index) => !allowed.has(index.toLowerCase()))
  if (disallowed) return { valid: false, error: `タスク対象外のインデックスは検索できません: ${disallowed}` }
  return { valid: true, commands: [...new Set(commands)], indexes }
}
