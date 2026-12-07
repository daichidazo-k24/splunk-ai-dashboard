const REDACTED = '[REDACTED]'
const sensitiveKey = /(?:authorization|cookie|password|secret|token|api[-_]?key|session[-_]?id)/i

function redactText(value: string, secrets: readonly string[]): string {
  let output = value
  for (const secret of secrets) if (secret) output = output.split(secret).join(REDACTED)
  output = output.replace(/\b(Bearer|Splunk)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]')
  output = output.replace(/\bAuthorization\s*[:=]\s*[^\s,;]+(?:\s+[^\s,;]+)?/gi, 'Authorization: [REDACTED]')
  return output
}

export function sanitizeForStorage<T>(value: T, secrets: readonly string[] = []): T {
  function visit(input: unknown, depth: number): unknown {
    if (depth > 20) return '[MAX_DEPTH]'
    if (typeof input === 'string') return redactText(input, secrets)
    if (Array.isArray(input)) return input.map((item) => visit(item, depth + 1))
    if (input && typeof input === 'object') {
      const output: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(input)) output[key] = sensitiveKey.test(key) ? REDACTED : visit(child, depth + 1)
      return output
    }
    return input
  }
  return visit(value, 0) as T
}
