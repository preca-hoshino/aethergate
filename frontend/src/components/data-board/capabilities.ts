import type { DataBoardScope } from '@/types/api'
import type { DataBoardCapabilities } from './types'

export const SERIES_COLORS = [
  '#2563eb',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#84cc16',
  '#f97316',
  '#6366f1',
  '#14b8a6',
  '#d946ef',
  '#0ea5e9',
  '#22c55e',
  '#eab308',
  '#f43f5e',
] as const

export const AGGREGATE_SERIES_ID = '__aggregate__'
export const AGGREGATE_SERIES_COLOR = '#2563eb'

export function resolveDataBoardCapabilities(scope: DataBoardScope): DataBoardCapabilities {
  if (scope === 'admin') {
    return {
      scope,
      canSelectUsers: true,
      canSwitchSeriesBy: true,
      defaultSeriesBy: 'user',
      showPendingHint: false,
    }
  }

  return {
    scope,
    canSelectUsers: false,
    canSwitchSeriesBy: false,
    defaultSeriesBy: 'node',
    showPendingHint: true,
  }
}

export function buildColorMap<T>(
  items: ReadonlyArray<T>,
  getId: (item: T) => string,
): Map<string, string> {
  const map = new Map<string, string>()
  items.forEach((item, idx) => {
    map.set(getId(item), SERIES_COLORS[idx % SERIES_COLORS.length] ?? '#2563eb')
  })
  return map
}
