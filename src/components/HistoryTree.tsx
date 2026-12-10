import { useLayoutEffect, useRef, useState } from 'react'
import type { HistoryGraph } from '../../shared/historyGraph'
import type { AnalysisTask } from '../types'
import { TaskStatusBadge } from './StatusBadge'

const branchGap = 24

interface CardBounds {
  top: number
  bottom: number
}

function stageLabel(task: AnalysisTask, isCheckpoint: boolean) {
  if (task.phase === 3) return isCheckpoint ? 'Phase 3 · 中間総評' : 'Phase 3 · 最終総評'
  if (task.phase === 2) return task.roundNumber ? `Phase 2 · Round ${task.roundNumber}` : 'Phase 2 · 詳細分析'
  return 'Phase 1 · 初期分析'
}

export function HistoryNodeButton({ task, isCheckpoint = false, isRetry = false, selectedId, onSelect }: {
  task: AnalysisTask
  isCheckpoint?: boolean
  isRetry?: boolean
  selectedId?: string
  onSelect: (id: string) => void
}) {
  return <button type="button" className="history-node" aria-pressed={selectedId === task.id} onClick={() => onSelect(task.id)}>
    <span className="history-node-meta">
      <span>{stageLabel(task, isCheckpoint)}{isRetry ? ' · 再実行' : ''}</span>
      <TaskStatusBadge status={task.status} />
    </span>
    <span className="history-node-title">{task.instruction}</span>
    <span className="history-node-date">{task.createdAt}</span>
  </button>
}

function connector(x1: number, y1: number, x2: number, y2: number, kind: 'flow' | 'retry' | 'summary') {
  if (x1 === x2 && kind !== 'retry') return `M ${x1} ${y1} V ${y2}`
  const direction = Math.sign(x2 - x1)
  const gutter = kind === 'summary' ? x1 + direction * 0.48 : x2 - (direction || -1) * 0.48
  const exit = y1 + branchGap / 3
  const entry = y2 - branchGap / 3
  return `M ${x1} ${y1} V ${exit} H ${gutter} V ${entry} H ${x2} V ${y2}`
}

export function HistoryTree({ graph, selectedId, onSelect }: {
  graph: HistoryGraph<AnalysisTask>
  selectedId?: string
  onSelect: (id: string) => void
}) {
  const treeRef = useRef<HTMLDivElement>(null)
  const layoutKey = graph.nodes.map(({ task, row, column }) => `${task.id}:${row}:${column}`).join(',')
  const [layout, setLayout] = useState<{ key: string; height: number; cards: Map<string, CardBounds> }>()
  const nodes = new Map(graph.nodes.map((node) => [node.task.id, node]))
  const edges = [...graph.edges].sort((left, right) => Number(left.connectsToSummary) - Number(right.connectsToSummary))

  useLayoutEffect(() => {
    const tree = treeRef.current
    if (!tree) return
    const cells = Array.from(tree.querySelectorAll<HTMLElement>('[data-history-task]'))
    const observer = new ResizeObserver(() => {
      const treeBounds = tree.getBoundingClientRect()
      const cards = new Map<string, CardBounds>()
      for (const cell of cells) {
        const bounds = cell.getBoundingClientRect()
        cards.set(cell.dataset.historyTask!, {
          top: bounds.top - treeBounds.top,
          bottom: bounds.bottom - treeBounds.top,
        })
      }
      setLayout({ key: layoutKey, height: treeBounds.height, cards })
    })
    observer.observe(tree)
    for (const cell of cells) observer.observe(cell)
    return () => observer.disconnect()
  }, [layoutKey])

  return <div className="history-tree-scroll" tabIndex={graph.columns > 1 ? 0 : undefined} role="region" aria-label="分析の樹形図">
    <div ref={treeRef} className="history-tree" style={{
      gridTemplateColumns: `repeat(${graph.columns}, minmax(0, 1fr))`,
      rowGap: branchGap, minWidth: `${graph.columns * 15}rem`,
    }}>
      {layout?.key === layoutKey && layout.height > 0 && <svg className="history-connectors" viewBox={`0 0 ${graph.columns} ${layout.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {edges.map((edge) => {
          const from = nodes.get(edge.from)
          const to = nodes.get(edge.to)
          const source = layout.cards.get(edge.from)
          const target = layout.cards.get(edge.to)
          return from && to && source && target && <path key={`${edge.from}-${edge.to}-${edge.kind}`}
            d={connector(from.column + 0.5, source.bottom, to.column + 0.5, target.top, edge.kind)}
            vectorEffect="non-scaling-stroke"
            className={edge.kind === 'retry' ? 'history-edge-retry' : edge.connectsToSummary ? 'history-edge-summary' : undefined} />
        })}
      </svg>}
      {graph.nodes.map(({ task, row, column, isCheckpoint, isRetry, connectsToSummary }) => <div
        className={`history-tree-cell${connectsToSummary ? ' history-connected' : ''}`}
        data-history-task={task.id}
        key={task.id} style={{ gridRow: row + 1, gridColumn: column + 1 }}
      >
        <HistoryNodeButton task={task} isCheckpoint={isCheckpoint} isRetry={isRetry} selectedId={selectedId} onSelect={onSelect} />
      </div>)}
    </div>
  </div>
}
