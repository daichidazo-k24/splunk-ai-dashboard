export interface EvidenceReference {
  resultId: number
  relationship: 'direct' | 'supporting'
  requiredForConclusion?: boolean
  verificationGroup?: string
}

export function partitionEvidenceReferences<T extends EvidenceReference>(references: T[]): { direct: T[]; requiredSupporting: T[]; optionalSupporting: T[] } {
  const direct: T[] = []
  const requiredSupporting: T[] = []
  const optionalSupporting: T[] = []
  const directIds = new Set(references.filter((reference) => reference.relationship === 'direct').map((reference) => reference.resultId))
  const seenDirect = new Set<number>()
  const seenSupporting = new Set<number>()
  for (const reference of references) {
    if (reference.relationship === 'direct') {
      if (!seenDirect.has(reference.resultId)) direct.push(reference)
      seenDirect.add(reference.resultId)
      continue
    }
    if (!directIds.has(reference.resultId) && !seenSupporting.has(reference.resultId)) {
      if (reference.requiredForConclusion === false) optionalSupporting.push(reference)
      else requiredSupporting.push(reference)
    }
    seenSupporting.add(reference.resultId)
  }
  return { direct, requiredSupporting, optionalSupporting }
}

export function verificationEvidenceGroups<T extends EvidenceReference>(references: T[]): Array<{ id: string; references: T[] }> {
  const { direct, requiredSupporting } = partitionEvidenceReferences(references)
  const groups = new Map<string, T[]>()
  for (const reference of [...direct, ...requiredSupporting]) {
    const id = reference.verificationGroup?.trim() || 'verification-set'
    groups.set(id, [...(groups.get(id) ?? []), reference])
  }
  return [...groups].map(([id, groupReferences]) => ({ id, references: groupReferences }))
}

export function unreferencedResultIds(resultIds: number[], references: EvidenceReference[]): number[] {
  const referenced = new Set(references.map((reference) => reference.resultId))
  return [...new Set(resultIds)].filter((resultId) => !referenced.has(resultId))
}
