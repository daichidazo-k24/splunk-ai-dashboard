export interface ProjectDefinition {
  objective: string
  prohibitedOperations: string
}

export interface OpenProject {
  id: string
  name: string
  initialTaskId?: string
}

export function parseProjectDefinition(value: unknown): ProjectDefinition | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { objective, prohibitedOperations = '' } = value as Record<string, unknown>
  if (typeof objective !== 'string' || !objective.trim() || objective.length > 2000 ||
      typeof prohibitedOperations !== 'string' || prohibitedOperations.length > 2000) return undefined
  return { objective: objective.trim(), prohibitedOperations: prohibitedOperations.trim() }
}
