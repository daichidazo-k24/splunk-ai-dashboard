import assert from 'node:assert/strict'
import test from 'node:test'
import { buildHistoryGraphs, readHistorySnapshot } from '../shared/historyGraph.js'

type Task = Parameters<typeof buildHistoryGraphs>[0][number]

function task(id: string, phase: number, extra: Partial<Task> = {}): Task {
  return { id, phase, status: 'completed', createdAt: '2026-12-08T10:00:00Z', ...extra }
}

test('History keeps detours and failed attempts while merging the referenced branches into the final summary', () => {
  const initial = task('initial', 1)
  const archive = task('archive', 1)
  const round1 = task('round-1', 2, { rootTaskId: initial.id, parentTaskId: initial.id, roundNumber: 1 })
  const failed = task('failed', 2, { rootTaskId: initial.id, parentTaskId: round1.id, roundNumber: 2, status: 'failed' })
  const retry = task('retry', 2, { rootTaskId: initial.id, parentTaskId: round1.id, roundNumber: 2, retryOfTaskId: failed.id })
  const branch = task('branch', 2, { rootTaskId: initial.id, parentTaskId: round1.id, roundNumber: 2 })
  const detour = task('detour', 2, { rootTaskId: initial.id, parentTaskId: round1.id, roundNumber: 2, status: 'cancelled' })
  const checkpoint = task('checkpoint', 3, { rootTaskId: initial.id, snapshotId: 'checkpoint-snapshot' })
  const summary = task('summary', 3, {
    rootTaskId: initial.id, snapshotId: 'final-snapshot',
    summaryReferences: { roundTaskIds: [round1.id, retry.id, branch.id, 'other-project-task'] },
  })
  const orphan = task('orphan', 2, { rootTaskId: 'missing' })
  const snapshots = new Map([
    ['checkpoint-snapshot', readHistorySnapshot({ scope: { type: 'round_checkpoint' }, cycles: [{ rounds: [{ taskId: detour.id }] }] })],
    ['final-snapshot', readHistorySnapshot({ scope: { type: 'final' }, cycles: [{ rounds: [{ taskId: detour.id }] }] })],
  ])

  const { graphs, unlinked } = buildHistoryGraphs([summary, archive, detour, failed, round1, branch, checkpoint, orphan, retry, initial], [], snapshots)
  const graph = graphs.find(({ root }) => root.id === initial.id)!
  const node = (id: string) => graph.nodes.find(({ task: entry }) => entry.id === id)!
  assert.equal(graphs.length, 2)
  assert.equal(graph.nodes.length, 8)
  assert.deepEqual(unlinked.map(({ id }) => id), [orphan.id])
  assert.equal(node(initial.id).row, 0)
  assert.equal(node(checkpoint.id).isCheckpoint, true)
  assert.equal(node(retry.id).isRetry, true)
  assert.equal(node(summary.id).column, 0)
  assert.equal(node(summary.id).row, graph.rows - 1)
  assert.ok(node(retry.id).row > node(failed.id).row)
  assert.ok(node(detour.id).column > 0)
  assert.equal(node(detour.id).connectsToSummary, false)
  assert.equal(node(failed.id).connectsToSummary, false)
  assert.equal(node(retry.id).connectsToSummary, true)
  assert.equal(node(branch.id).connectsToSummary, true)
  assert.deepEqual(graph.edges.filter(({ to }) => to === summary.id).map(({ from }) => from).sort(), [branch.id, retry.id])
  assert.ok(graph.edges.some(({ from, to, kind }) => from === failed.id && to === retry.id && kind === 'retry'))
  assert.ok(graph.edges.some(({ from, to }) => from === detour.id && to === checkpoint.id))
})

test('A replay branch keeps the saved attempt as its retry source and starts from the preceding round', () => {
  const initial = task('root', 1)
  const round1 = task('round-1', 2, { rootTaskId: initial.id, parentTaskId: initial.id, roundNumber: 1 })
  const round2 = task('round-2', 2, { rootTaskId: initial.id, parentTaskId: round1.id, roundNumber: 2 })
  const replay = task('00-replay', 2, { rootTaskId: initial.id, parentTaskId: round2.id, roundNumber: 2, cycleId: 'replay' })
  const ongoing = task('00-ongoing', 2, { rootTaskId: initial.id, parentTaskId: replay.id, roundNumber: 3, cycleId: 'replay', status: 'running' })
  const { graphs } = buildHistoryGraphs(
    [initial, round1, round2, replay, ongoing],
    [{ id: 'replay', forkTaskId: round2.id, forkThroughRound: 1 }],
    new Map(),
  )
  const graph = graphs[0]!
  assert.ok(graph.nodes.every((node) => !node.connectsToSummary))
  assert.ok(graph.edges.some(({ from, to, kind }) => from === round1.id && to === replay.id && kind === 'flow'))
  assert.ok(graph.edges.some(({ from, to, kind }) => from === round2.id && to === replay.id && kind === 'retry'))
  assert.ok(graph.edges.some(({ from, to, kind }) => from === replay.id && to === ongoing.id && kind === 'flow'))
})
