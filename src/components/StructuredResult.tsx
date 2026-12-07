function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseIfJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function rowsFromResult(value: unknown): Record<string, unknown>[] | undefined {
  const parsed = parseIfJson(value)
  if (Array.isArray(parsed) && parsed.every(isRecord)) return parsed
  if (!isRecord(parsed)) return undefined
  for (const key of ['results', 'result', 'rows', 'events', 'data']) {
    const child = parseIfJson(parsed[key])
    if (Array.isArray(child) && child.every(isRecord)) return child
  }
  return undefined
}

function cellText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function StructuredResult({ value }: { value: unknown }) {
  const parsed = parseIfJson(value)
  const rows = rowsFromResult(parsed)
  if (rows && rows.length > 0) {
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 20)
    return (
      <div className="overflow-x-auto rounded-lg border border-white/8">
        <table className="data-table min-w-max">
          <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 100).map((row, index) => <tr key={index}>{columns.map((column) => <td key={column} className="max-w-96 whitespace-pre-wrap break-words font-mono text-[10px] text-slate-400">{cellText(row[column])}</td>)}</tr>)}</tbody>
        </table>
        {rows.length > 100 && <p className="border-t border-white/8 px-4 py-2 text-[10px] text-slate-600">先頭100件を表示（全{rows.length}件）</p>}
      </div>
    )
  }

  const rendered = typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2)
  return <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/8 bg-[#050b14] p-3 font-mono text-[11px] leading-relaxed text-emerald-100/65">{rendered ?? '結果なし'}</pre>
}
