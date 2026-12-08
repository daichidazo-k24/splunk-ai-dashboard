import assert from 'node:assert/strict'
import test from 'node:test'
import { analysisLocationUrl, dashboardPageUrl, readDashboardLocation } from '../shared/analysisRoute.js'

test('analysis candidate location survives URL parsing', () => {
  const path = analysisLocationUrl('/?page=analysis', {
    rootId: 'root-1',
    candidateId: 'candidate-4',
    cycleId: 'cycle-2',
    roundNumber: 6,
  })
  assert.equal(path, '/?page=analysis&analysisRoot=root-1&candidate=candidate-4&cycle=cycle-2&round=6')
  assert.deepEqual(readDashboardLocation(path), {
    page: 'analysis',
    rootId: 'root-1',
    candidateId: 'candidate-4',
    cycleId: 'cycle-2',
    roundNumber: 6,
  })
})

test('leaving analysis clears candidate-only route state', () => {
  const path = dashboardPageUrl('/?page=analysis&analysisRoot=root-1&candidate=candidate-4&cycle=cycle-2&round=6', 'tasks')
  assert.equal(path, '/?page=tasks')
  assert.deepEqual(readDashboardLocation(path), { page: 'tasks', rootId: undefined, candidateId: undefined, cycleId: undefined, roundNumber: undefined })
})

test('invalid page and round values fall back safely', () => {
  assert.deepEqual(readDashboardLocation('/?page=unknown&round=-2'), { page: 'overview', rootId: undefined, candidateId: undefined, cycleId: undefined, roundNumber: undefined })
})

test('the investigation stages reopen the same candidate and return to its task', () => {
  const round = analysisLocationUrl('/?page=tasks&task=root-1', { rootId: 'root-1', candidateId: 'candidate-4', view: 'round', roundNumber: 2 })
  const report = analysisLocationUrl(round, { view: 'report' })
  assert.equal(readDashboardLocation(round).view, 'round')
  assert.equal(readDashboardLocation(report).candidateId, 'candidate-4')
  assert.equal(readDashboardLocation(report).view, 'report')
  assert.equal(readDashboardLocation('/?page=analysis&view=unknown').view, undefined)
  assert.equal(dashboardPageUrl(report, 'tasks', 'root-1'), '/?page=tasks&task=root-1')
})
