import { useCallback, useMemo, useState } from 'react'
import type { DataBoardPoint, DataBoardTimeSeries } from '@/types/api'
import { calcTrafficCost, DEFAULT_BILLING_CURRENCY } from '@/lib/formatters'
import { formatNodeRegionSummary, regionToFlag } from '@/lib/region'
import { buildColorMap } from './capabilities'
import type {
  BucketCellStat,
  ChartRow,
  ChartSeriesMeta,
  DataBoardCapabilities,
  DirectionKind,
  MeasureKind,
  SelectableEntity,
  SeriesDimension,
} from './types'

const HOUR_MS = 3_600_000

function pickTrafficBytes(point: DataBoardPoint, direction: DirectionKind): number {
  if (direction === 'uplink') return point.uplink_bytes
  if (direction === 'downlink') return point.downlink_bytes
  return point.uplink_bytes + point.downlink_bytes
}

function pickPeakBps(point: DataBoardPoint, direction: DirectionKind): number {
  if (direction === 'uplink') return point.peak_uplink_bps
  if (direction === 'downlink') return point.peak_downlink_bps
  return point.peak_total_bps
}

function pickSummaryTraffic(uplink: number, downlink: number, direction: DirectionKind): number {
  if (direction === 'uplink') return uplink
  if (direction === 'downlink') return downlink
  return uplink + downlink
}

function pickEntityFallbackPeak(
  peakUp: number,
  peakDown: number,
  direction: DirectionKind,
): number {
  if (direction === 'uplink') return peakUp
  if (direction === 'downlink') return peakDown
  return Math.max(peakUp, peakDown)
}

function resolveSelectedIdSet(
  allIds: ReadonlyArray<string>,
  selection: Set<string> | null,
): Set<string> {
  if (selection === null) {
    return new Set(allIds)
  }
  const set = new Set<string>()
  for (const id of allIds) {
    if (selection.has(id)) {
      set.add(id)
    }
  }
  return set
}

function toggleSelectionId(
  id: string,
  allIds: ReadonlyArray<string>,
  selection: Set<string> | null,
): Set<string> | null {
  const next = resolveSelectedIdSet(allIds, selection)
  if (next.has(id)) {
    next.delete(id)
  } else {
    next.add(id)
  }
  if (allIds.length > 0 && next.size === allIds.length) {
    return null
  }
  return next
}

function formatHourAxisLabel(epochMs: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(epochMs))
}

function formatHourTooltipLabel(epochMs: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(epochMs))
}

export interface UseDataBoardModelOptions {
  data: DataBoardTimeSeries | undefined
  capabilities: DataBoardCapabilities
  locale: string
  deletedLabel: string
}

export function useDataBoardModel({
  data,
  capabilities,
  locale,
  deletedLabel,
}: UseDataBoardModelOptions) {
  const [measure, setMeasure] = useState<MeasureKind>('traffic')
  const [direction, setDirection] = useState<DirectionKind>('total')
  const [seriesByState, setSeriesByState] = useState<SeriesDimension | null>(null)
  const [userSelection, setUserSelection] = useState<Set<string> | null>(null)
  const [nodeSelection, setNodeSelection] = useState<Set<string> | null>(null)

  const effectiveSeriesBy: SeriesDimension = capabilities.canSwitchSeriesBy
    ? (seriesByState ?? capabilities.defaultSeriesBy)
    : capabilities.defaultSeriesBy

  const allUserIds = useMemo(
    () => (data?.users ?? []).map((u) => u.user_id),
    [data],
  )
  const allNodeIds = useMemo(
    () => (data?.nodes ?? []).map((n) => n.node_id),
    [data],
  )

  const selectedUserIds = useMemo(
    () =>
      capabilities.canSelectUsers
        ? resolveSelectedIdSet(allUserIds, userSelection)
        : new Set(allUserIds),
    [capabilities.canSelectUsers, allUserIds, userSelection],
  )

  const selectedNodeIds = useMemo(
    () => resolveSelectedIdSet(allNodeIds, nodeSelection),
    [allNodeIds, nodeSelection],
  )

  const isUserFiltered =
    capabilities.canSelectUsers &&
    userSelection !== null &&
    allUserIds.length > 0 &&
    selectedUserIds.size < allUserIds.length

  const isNodeFiltered =
    nodeSelection !== null &&
    allNodeIds.length > 0 &&
    selectedNodeIds.size < allNodeIds.length

  const hasActiveFilters = isUserFiltered || isNodeFiltered

  const userColorMap = useMemo(
    () => buildColorMap(data?.users ?? [], (u) => u.user_id),
    [data],
  )
  const nodeColorMap = useMemo(
    () => buildColorMap(data?.nodes ?? [], (n) => n.node_id),
    [data],
  )
  const nodePriceMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const n of data?.nodes ?? []) {
      map.set(n.node_id, n.price_per_gb)
    }
    return map
  }, [data])

  const aggregated = useMemo(() => {
    const userAgg = new Map<string, { trafficBytes: number; peakBps: number; cost: number }>()
    const nodeAgg = new Map<string, { trafficBytes: number; peakBps: number; cost: number }>()
    const bucketStatsByTs = new Map<number, Map<string, BucketCellStat>>()
    const hourPeakSumByTs = new Map<number, number>()

    let summaryUplinkBytes = 0
    let summaryDownlinkBytes = 0
    let summaryCostTotal = 0

    for (const p of data?.points ?? []) {
      const userSelected = selectedUserIds.has(p.user_id)
      const nodeSelected = selectedNodeIds.has(p.node_id)
      const trafficVal = pickTrafficBytes(p, direction)
      const peakVal = pickPeakBps(p, direction)
      const costVal = calcTrafficCost(
        p.uplink_bytes + p.downlink_bytes,
        nodePriceMap.get(p.node_id) ?? 0,
      )

      if (nodeSelected) {
        const prev = userAgg.get(p.user_id) ?? { trafficBytes: 0, peakBps: 0, cost: 0 }
        prev.trafficBytes += trafficVal
        prev.peakBps = Math.max(prev.peakBps, peakVal)
        prev.cost += costVal
        userAgg.set(p.user_id, prev)
      }

      if (userSelected) {
        const prev = nodeAgg.get(p.node_id) ?? { trafficBytes: 0, peakBps: 0, cost: 0 }
        prev.trafficBytes += trafficVal
        prev.peakBps = Math.max(prev.peakBps, peakVal)
        prev.cost += costVal
        nodeAgg.set(p.node_id, prev)
      }

      if (userSelected && nodeSelected) {
        summaryUplinkBytes += p.uplink_bytes
        summaryDownlinkBytes += p.downlink_bytes
        summaryCostTotal += costVal

        const ts = Math.floor(Date.parse(p.bucket) / HOUR_MS) * HOUR_MS
        const seriesKey = effectiveSeriesBy === 'user' ? p.user_id : p.node_id

        let perSeries = bucketStatsByTs.get(ts)
        if (!perSeries) {
          perSeries = new Map<string, BucketCellStat>()
          bucketStatsByTs.set(ts, perSeries)
        }
        const cell = perSeries.get(seriesKey) ?? { trafficBytes: 0, peakBps: 0, cost: 0 }
        cell.trafficBytes += trafficVal
        cell.peakBps += peakVal
        cell.cost += costVal
        perSeries.set(seriesKey, cell)

        hourPeakSumByTs.set(ts, (hourPeakSumByTs.get(ts) ?? 0) + peakVal)
      }
    }

    let summaryPeakBps = 0
    for (const val of hourPeakSumByTs.values()) {
      if (val > summaryPeakBps) {
        summaryPeakBps = val
      }
    }

    if (!isNodeFiltered) {
      for (const u of data?.users ?? []) {
        if (selectedUserIds.has(u.user_id)) {
          summaryCostTotal += u.fixed_fee
        }
      }
    }

    return {
      userAgg,
      nodeAgg,
      bucketStatsByTs,
      summaryUplinkBytes,
      summaryDownlinkBytes,
      summaryPeakBps,
      summaryCostTotal,
    }
  }, [
    data,
    selectedUserIds,
    selectedNodeIds,
    direction,
    effectiveSeriesBy,
    nodePriceMap,
    isNodeFiltered,
  ])

  const userItems = useMemo<SelectableEntity[]>(() => {
    const items = (data?.users ?? []).map((u) => {
      const agg = aggregated.userAgg.get(u.user_id)
      const trafficBytes = isNodeFiltered
        ? (agg?.trafficBytes ?? 0)
        : pickSummaryTraffic(u.total_uplink_bytes, u.total_downlink_bytes, direction)
      const peakBps = isNodeFiltered
        ? (agg?.peakBps ?? 0)
        : (agg?.peakBps ?? pickEntityFallbackPeak(u.peak_uplink_bps, u.peak_downlink_bps, direction))
      const cost =
        (agg?.cost ?? 0) + (isNodeFiltered ? 0 : u.fixed_fee)
      const email = u.email?.trim()

      return {
        id: u.user_id,
        kind: 'user' as const,
        label: u.display_name,
        subLabel: email || u.proxy_username,
        subLabelMono: !email,
        avatarUrl: u.avatar_url,
        isDeleted: u.is_deleted,
        color: userColorMap.get(u.user_id) ?? '#2563eb',
        selected: selectedUserIds.has(u.user_id),
        primaryValue: measure === 'bandwidth' ? peakBps : measure === 'cost' ? cost : trafficBytes,
        trafficBytes,
      }
    })
    return items.sort(
      (a, b) =>
        b.primaryValue - a.primaryValue ||
        b.trafficBytes - a.trafficBytes ||
        a.label.localeCompare(b.label),
    )
  }, [
    data,
    aggregated.userAgg,
    isNodeFiltered,
    direction,
    userColorMap,
    selectedUserIds,
    measure,
  ])

  const nodeItems = useMemo<SelectableEntity[]>(() => {
    const items = (data?.nodes ?? []).map((n) => {
      const agg = aggregated.nodeAgg.get(n.node_id)
      const trafficBytes = isUserFiltered
        ? (agg?.trafficBytes ?? 0)
        : pickSummaryTraffic(n.total_uplink_bytes, n.total_downlink_bytes, direction)
      const peakBps = isUserFiltered
        ? (agg?.peakBps ?? 0)
        : (agg?.peakBps ?? pickEntityFallbackPeak(n.peak_uplink_bps, n.peak_downlink_bps, direction))
      const cost = isUserFiltered
        ? (agg?.cost ?? 0)
        : calcTrafficCost(n.total_uplink_bytes + n.total_downlink_bytes, n.price_per_gb)

      const regionText = formatNodeRegionSummary(n.region, n.location)
      return {
        id: n.node_id,
        kind: 'node' as const,
        label: n.node_name,
        flag: regionToFlag(n.region),
        badge: regionText || undefined,
        status: n.status,
        color: nodeColorMap.get(n.node_id) ?? '#2563eb',
        selected: selectedNodeIds.has(n.node_id),
        primaryValue: measure === 'bandwidth' ? peakBps : measure === 'cost' ? cost : trafficBytes,
        trafficBytes,
      }
    })
    return items.sort(
      (a, b) =>
        b.primaryValue - a.primaryValue ||
        b.trafficBytes - a.trafficBytes ||
        a.label.localeCompare(b.label),
    )
  }, [
    data,
    aggregated.nodeAgg,
    isUserFiltered,
    direction,
    nodeColorMap,
    selectedNodeIds,
    measure,
  ])

  const chartSeries = useMemo<ChartSeriesMeta[]>(() => {
    if (selectedUserIds.size === 0 || selectedNodeIds.size === 0) {
      return []
    }
    if (effectiveSeriesBy === 'user') {
      return userItems
        .filter((item) => item.selected)
        .map((item) => ({
          id: item.id,
          name: item.isDeleted ? `${item.label} (${deletedLabel})` : item.label,
          color: item.color,
        }))
    }
    return nodeItems
      .filter((item) => item.selected)
      .map((item) => ({ id: item.id, name: item.label, color: item.color }))
  }, [
    selectedUserIds.size,
    selectedNodeIds.size,
    effectiveSeriesBy,
    userItems,
    nodeItems,
    deletedLabel,
  ])

  const seriesMetaMap = useMemo(() => {
    const map = new Map<string, ChartSeriesMeta>()
    for (const s of chartSeries) {
      map.set(s.id, s)
    }
    return map
  }, [chartSeries])

  const chartRows = useMemo<ChartRow[]>(() => {
    if (!data || chartSeries.length === 0) return []

    const startMs = Math.floor(Date.parse(data.start_at) / HOUR_MS) * HOUR_MS
    const endMs = Math.floor(Date.parse(data.end_at) / HOUR_MS) * HOUR_MS
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return []

    let maxPointTs = Number.NEGATIVE_INFINITY
    for (const ts of aggregated.bucketStatsByTs.keys()) {
      if (ts > maxPointTs) {
        maxPointTs = ts
      }
    }

    const nowNextHourMs = Math.ceil(Date.now() / HOUR_MS) * HOUR_MS
    const lineCutoffMs = Math.min(
      endMs,
      Math.max(
        startMs + HOUR_MS,
        nowNextHourMs,
        Number.isFinite(maxPointTs) ? maxPointTs + HOUR_MS : 0,
      ),
    )

    const runningTotals = new Map<string, number>()
    const rows: ChartRow[] = []
    for (let ts = startMs; ts < endMs; ts += HOUR_MS) {
      const isFuture = ts >= lineCutoffMs
      const perSeries = aggregated.bucketStatsByTs.get(ts)
      const row: ChartRow = {
        bucketTs: ts,
        label: formatHourAxisLabel(ts, locale),
        tooltipLabel: formatHourTooltipLabel(ts, locale),
      }
      for (const s of chartSeries) {
        if (isFuture) {
          row[s.id] = null
          continue
        }
        const cell = perSeries?.get(s.id)
        if (measure === 'bandwidth') {
          row[s.id] = cell?.peakBps ?? 0
        } else if (measure === 'cost') {
          const nextTotal = (runningTotals.get(s.id) ?? 0) + (cell?.cost ?? 0)
          runningTotals.set(s.id, nextTotal)
          row[s.id] = nextTotal
        } else {
          const nextTotal = (runningTotals.get(s.id) ?? 0) + (cell?.trafficBytes ?? 0)
          runningTotals.set(s.id, nextTotal)
          row[s.id] = nextTotal
        }
      }
      rows.push(row)
    }
    return rows
  }, [data, chartSeries, aggregated.bucketStatsByTs, locale, measure])

  const toggleUser = useCallback(
    (id: string) => {
      setUserSelection((prev) => toggleSelectionId(id, allUserIds, prev))
    },
    [allUserIds],
  )

  const toggleNode = useCallback(
    (id: string) => {
      setNodeSelection((prev) => toggleSelectionId(id, allNodeIds, prev))
    },
    [allNodeIds],
  )

  const selectAllUsers = useCallback(() => {
    setUserSelection(null)
  }, [])

  const selectAllNodes = useCallback(() => {
    setNodeSelection(null)
  }, [])

  const clearUsers = useCallback(() => {
    setUserSelection(new Set())
  }, [])

  const clearNodes = useCallback(() => {
    setNodeSelection(new Set())
  }, [])

  const selectActiveUsers = useCallback(() => {
    const active = userItems.filter((u) => u.trafficBytes > 0).map((u) => u.id)
    setUserSelection(
      allUserIds.length > 0 && active.length === allUserIds.length ? null : new Set(active),
    )
  }, [userItems, allUserIds.length])

  const selectActiveNodes = useCallback(() => {
    const active = nodeItems.filter((n) => n.trafficBytes > 0).map((n) => n.id)
    setNodeSelection(
      allNodeIds.length > 0 && active.length === allNodeIds.length ? null : new Set(active),
    )
  }, [nodeItems, allNodeIds.length])

  const resetAllFilters = useCallback(() => {
    setUserSelection(null)
    setNodeSelection(null)
  }, [])

  const summaryTrafficTotal = pickSummaryTraffic(
    aggregated.summaryUplinkBytes,
    aggregated.summaryDownlinkBytes,
    direction,
  )

  return {
    currency: data?.currency ?? DEFAULT_BILLING_CURRENCY,
    measure,
    setMeasure,
    direction,
    setDirection,
    seriesBy: effectiveSeriesBy,
    setSeriesBy: setSeriesByState,
    userItems,
    nodeItems,
    selectedUserCount: selectedUserIds.size,
    totalUserCount: allUserIds.length,
    selectedNodeCount: selectedNodeIds.size,
    totalNodeCount: allNodeIds.length,
    isUserFiltered,
    isNodeFiltered,
    hasActiveFilters,
    chartSeries,
    seriesMetaMap,
    chartRows,
    bucketStatsByTs: aggregated.bucketStatsByTs,
    summaryTrafficTotal,
    summaryUplinkBytes: aggregated.summaryUplinkBytes,
    summaryDownlinkBytes: aggregated.summaryDownlinkBytes,
    summaryPeakBps: aggregated.summaryPeakBps,
    summaryCostTotal: aggregated.summaryCostTotal,
    toggleUser,
    toggleNode,
    selectAllUsers,
    selectAllNodes,
    clearUsers,
    clearNodes,
    selectActiveUsers,
    selectActiveNodes,
    resetAllFilters,
  }
}
