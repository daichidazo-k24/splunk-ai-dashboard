interface HistoryTask {
  id: string
  phase?: number
  status: string
  createdAt: string
  rootTaskId?: string
  parentTaskId?: string
  retryOfTaskId?: string
  cycleId?: string
  roundNumber?: number
  snapshotId?: string
  inheritedSelection?: unknown
  summaryReferences?: { roundTaskIds: string[] }
}

interface HistoryCycle {
  id: string
  forkTaskId?: string
  forkThroughRound?: number
}

export interface HistorySnapshot {
  scope?: string
  roundTaskIds: string[]
}

export interface HistoryNode<T> {
  task: T
  row: number
  column: number
  connectsToSummary: boolean
  isRetry: boolean
  isCheckpoint: boolean
}

export interface HistoryGraph<T> {
  root: T
  nodes: HistoryNode<T>[]
  edges: Array<{ from: string; to: string; kind: 'flow' | 'retry' | 'summary'; connectsToSummary: boolean }>
  rows: number
  columns: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function readHistorySnapshot(payload: unknown): HistorySnapshot {
  const snapshot = record(payload)
  const scope = record(snapshot?.scope)?.type
  const cycles = Array.isArray(snapshot?.cycles) ? snapshot.cycles : []
  const roundTaskIds = new Set<string>()
  for (const cycle of cycles) {
    const rounds = record(cycle)?.rounds
    if (!Array.isArray(rounds)) continue
    for (const round of rounds) {
      const id = record(round)?.taskId
      if (typeof id === 'string') roundTaskIds.add(id)
    }
  }
  return { scope: typeof scope === 'string' ? scope : undefined, roundTaskIds: [...roundTaskIds] }
}

function chronological<T extends HistoryTask>(left: T, right: T): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
}

function ancestors(start: string, parents: ReadonlyMap<string, string>): Set<string> {
  const chain = new Set<string>()
  let id: string | undefined = start
  while (id && !chain.has(id)) {
    chain.add(id)
    id = parents.get(id)
  }
  return chain
}

export function buildHistoryGraphs<T extends HistoryTask>(
  tasks: T[], cycles: HistoryCycle[], snapshots: ReadonlyMap<string, HistorySnapshot>,
): { graphs: HistoryGraph<T>[]; unlinked: T[] } {
  const ordered = [...tasks].sort(chronological)
  const byId = new Map(ordered.map((task) => [task.id, task]))
  const cycleById = new Map(cycles.map((cycle) => [cycle.id, cycle]))
  const roots = new Map(ordered.filter((task) => (task.phase ?? 1) === 1).map((task) => [task.id, { root: task, children: [] as T[] }]))
  const unlinked: T[] = []

  for (const task of ordered) {
    if (roots.has(task.id)) continue
    let root = task.rootTaskId ? roots.get(task.rootTaskId) : undefined
    const seen = new Set([task.id])
    let parentId = task.parentTaskId
    while (!root && parentId && !seen.has(parentId)) {
      seen.add(parentId)
      root = roots.get(parentId)
      parentId = byId.get(parentId)?.parentTaskId
    }
    if (root) root.children.push(task)
    else unlinked.push(task)
  }

  const graphs = [...roots.values()].reverse().map(({ root, children }) => {
    const local = new Map([root, ...children].map((task) => [task.id, task]))
    const summaries = children.filter((task) => task.phase === 3)
    const analysisParents = new Map<string, string>()
    const retries = new Map<string, string>()
    const replays = new Set<string>()
    for (const task of children) {
      if (task.retryOfTaskId && task.retryOfTaskId !== task.id && local.has(task.retryOfTaskId)) retries.set(task.id, task.retryOfTaskId)
      if (task.phase === 3) continue
      const parent = task.parentTaskId && task.parentTaskId !== task.id ? local.get(task.parentTaskId) : undefined
      const cycle = task.cycleId ? cycleById.get(task.cycleId) : undefined
      const replay = parent && cycle?.forkTaskId === parent.id && cycle.forkThroughRound !== undefined &&
        parent.roundNumber !== undefined && cycle.forkThroughRound < parent.roundNumber && task.roundNumber === cycle.forkThroughRound + 1
      if (replay) {
        retries.set(task.id, parent.id)
        replays.add(task.id)
      }
      analysisParents.set(task.id, parent?.id ?? root.id)
    }
    for (const id of replays) {
      const seen = new Set([id])
      let source = retries.get(id)
      while (source && replays.has(source) && !seen.has(source)) {
        seen.add(source)
        source = retries.get(source)
      }
      const previous = source && !seen.has(source) ? analysisParents.get(source) : undefined
      analysisParents.set(id, previous ?? root.id)
    }

    const anchors = new Map<string, string[]>()
    const isCheckpoint = (task: T) => (
      (task.snapshotId ? snapshots.get(task.snapshotId)?.scope : undefined) ?? record(task.inheritedSelection)?.scope
    ) === 'round_checkpoint'
    for (const task of summaries) {
      const fallback = task.snapshotId ? snapshots.get(task.snapshotId)?.roundTaskIds : undefined
      const references = new Set((task.summaryReferences?.roundTaskIds ?? fallback ?? []).filter((id) => local.get(id)?.phase === 2))
      // A referenced successor already connects its predecessors to the summary.
      const earlier = new Set<string>()
      for (const id of references) {
        const parent = analysisParents.get(id)
        if (parent) for (const ancestor of ancestors(parent, analysisParents)) earlier.add(ancestor)
      }
      const ends = [...references].filter((id) => !earlier.has(id))
      anchors.set(task.id, ends.length ? ends : [root.id])
    }

    const final = summaries.filter((task) => task.status === 'completed' && !isCheckpoint(task)).at(-1)
    const finalEnds = final ? anchors.get(final.id) ?? [] : []
    const connected = new Set<string>(final ? [final.id] : [])
    const finalPaths = finalEnds.map((id) => ancestors(id, analysisParents))
    for (const chain of finalPaths) for (const id of chain) connected.add(id)
    const spinePaths = final ? finalPaths : children.filter((task) => task.phase === 2).map((task) => ancestors(task.id, analysisParents))
    const longest = spinePaths.reduce<Set<string>>((best, chain) => chain.size > best.size ? chain : best, new Set())
    const axis = new Set([root.id, ...longest, ...(final ? [final.id] : [])])

    const positions = new Map<string, HistoryNode<T>>()
    const occupied = new Map<number, Set<number>>()
    const visiting = new Set<string>()
    let rows = 0
    let columns = 1
    function place(task: T): HistoryNode<T> | undefined {
      if (positions.has(task.id)) return positions.get(task.id)
      if (visiting.has(task.id)) return undefined
      visiting.add(task.id)
      const flow = anchors.get(task.id) ?? (analysisParents.has(task.id) ? [analysisParents.get(task.id)!] : [])
      const retry = retries.get(task.id)
      const dependencies = [...flow, ...(retry ? [retry] : [])].flatMap((id) => {
        const previous = local.get(id)
        const node = previous ? place(previous) : undefined
        return node ? [node] : []
      })
      const row = Math.max(0, ...dependencies.map((node) => node.row + 1), task.id === final?.id ? rows : 0)
      const used = occupied.get(row) ?? new Set<number>()
      const parent = flow.length ? positions.get(flow[0]!) : undefined
      let column = axis.has(task.id) ? 0 : Math.max(1, parent?.column ?? 1)
      while (used.has(column)) column += 1
      used.add(column)
      occupied.set(row, used)
      rows = Math.max(rows, row + 1)
      columns = Math.max(columns, column + 1)
      const node = { task, row, column, connectsToSummary: connected.has(task.id), isRetry: Boolean(retry), isCheckpoint: task.phase === 3 && isCheckpoint(task) }
      positions.set(task.id, node)
      visiting.delete(task.id)
      return node
    }

    place(root)
    for (const task of children) if (task.id !== final?.id) place(task)
    if (final) place(final)

    const edges: HistoryGraph<T>['edges'] = []
    function connect(from: string, to: string, kind: HistoryGraph<T>['edges'][number]['kind']) {
      const source = positions.get(from)
      const target = positions.get(to)
      if (!source || !target || source.row >= target.row) return
      edges.push({ from, to, kind, connectsToSummary: kind !== 'retry' && source.connectsToSummary && target.connectsToSummary })
    }
    for (const [id, parent] of analysisParents) connect(parent, id, 'flow')
    for (const [id, sources] of anchors) for (const source of sources) connect(source, id, 'summary')
    for (const [id, source] of retries) connect(source, id, 'retry')
    const nodes = [...positions.values()].sort((left, right) => left.row - right.row || left.column - right.column)
    return { root, nodes, edges, rows, columns }
  })
  return { graphs, unlinked: unlinked.reverse() }
}
