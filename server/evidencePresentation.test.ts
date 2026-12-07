import assert from 'node:assert/strict'
import test from 'node:test'
import { partitionEvidenceReferences, unreferencedResultIds, verificationEvidenceGroups } from '../shared/evidencePresentation.js'

test('evidence display keeps direct, supporting, and unreferenced searches separate', () => {
  const references = [
    { resultId: 10, relationship: 'direct' as const, note: 'primary', verificationGroup: 'process-and-network' },
    { resultId: 10, relationship: 'direct' as const, note: 'duplicate' },
    { resultId: 10, relationship: 'supporting' as const, note: 'direct wins' },
    { resultId: 20, relationship: 'supporting' as const, note: 'required correlation', requiredForConclusion: true, verificationGroup: 'process-and-network' },
    { resultId: 25, relationship: 'supporting' as const, note: 'optional context', requiredForConclusion: false },
    { resultId: 26, relationship: 'supporting' as const, note: 'legacy necessity unknown' },
  ]
  const partitioned = partitionEvidenceReferences(references)
  assert.deepEqual(partitioned.direct.map((reference) => reference.resultId), [10])
  assert.deepEqual(partitioned.requiredSupporting.map((reference) => reference.resultId), [20, 26])
  assert.deepEqual(partitioned.optionalSupporting.map((reference) => reference.resultId), [25])
  assert.deepEqual(verificationEvidenceGroups(references).map((group) => ({ id: group.id, ids: group.references.map((reference) => reference.resultId) })), [{ id: 'process-and-network', ids: [10, 20] }, { id: 'verification-set', ids: [26] }])
  assert.deepEqual(unreferencedResultIds([10, 20, 25, 26, 30, 30], references), [30])
})
