import type { DataBoardScope } from '@/types/api'

export type MeasureKind = 'traffic' | 'bandwidth' | 'cost'
export type DirectionKind = 'total' | 'uplink' | 'downlink'
export type SeriesDimension = 'user' | 'node'

export interface DataBoardCapabilities {
  canSelectUsers: boolean
  canSwitchSeriesBy: boolean
  defaultSeriesBy: SeriesDimension
  showPendingHint: boolean
  scope: DataBoardScope
}

export interface SelectableEntity {
  id: string
  kind: 'user' | 'node'
  label: string
  subLabel?: string
  subLabelMono?: boolean
  avatarUrl?: string | null
  isDeleted?: boolean
  flag?: string
  badge?: string
  status?: string
  color: string
  selected: boolean
  primaryValue: number
  trafficBytes: number
}

export interface ChartSeriesMeta {
  id: string
  name: string
  color: string
}

export interface BucketCellStat {
  trafficBytes: number
  peakBps: number
  cost: number
}

export interface ChartRow {
  bucketTs: number
  label: string
  tooltipLabel: string
  [seriesId: string]: number | string | null
}
