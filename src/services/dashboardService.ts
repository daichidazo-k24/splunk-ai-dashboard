import {
  mockAttacks,
  mockAttackTimeline,
  mockHistory,
  mockTasks,
  mockTechniqueStats,
} from '../data/mockData'
import type { DashboardData } from '../types'

// 画面デモ用サンプル。SQLiteの実タスクはanalysisTaskServiceから別に取得します。
export function getDashboardData(): DashboardData {
  return {
    tasks: mockTasks,
    cycles: [],
    attacks: mockAttacks,
    history: mockHistory,
    attackTimeline: mockAttackTimeline,
    techniqueStats: mockTechniqueStats,
  }
}
