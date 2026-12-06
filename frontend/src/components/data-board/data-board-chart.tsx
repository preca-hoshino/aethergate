import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatBytes, formatBytesPerSecAsBps, formatCurrencyAmount } from '@/lib/formatters'
import { CurrencyCode } from '@/components/currency-code'
import { Skeleton } from '@/components/ui/skeleton'
import type { BucketCellStat, ChartRow, ChartSeriesMeta, MeasureKind } from './types'

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const
const BPS_UNITS = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'] as const
const NICE_INT_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000] as const
const DAY_HOURS = 24

function buildMonthDayTicks(chartRows: ReadonlyArray<ChartRow>): number[] {
  const ticks: number[] = []
  const stepHours = DAY_HOURS * 5
  for (let i = 0; i < chartRows.length; i += stepHours) {
    const row = chartRows[i]
    if (row) {
      ticks.push(row.bucketTs)
    }
  }
  return ticks
}

interface YAxisScale {
  ticks: number[]
  topRaw: number
  formatTick: (rawVal: number) => string
}

const NICE_COST_STEPS = [
  0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000,
] as const

function buildCostYAxisScale(
  chartRows: ReadonlyArray<ChartRow>,
  chartSeries: ReadonlyArray<ChartSeriesMeta>,
  currency: string,
): YAxisScale {
  let maxRaw = 0
  for (const row of chartRows) {
    for (const s of chartSeries) {
      const val = row[s.id]
      if (typeof val === 'number' && val > maxRaw) {
        maxRaw = val
      }
    }
  }

  if (!Number.isFinite(maxRaw) || maxRaw <= 0) {
    return {
      ticks: [0, 1, 2, 3, 4],
      topRaw: 4,
      formatTick: (rawVal: number) => (rawVal === 0 ? '0' : `${rawVal} ${currency}`),
    }
  }

  const step =
    NICE_COST_STEPS.find((candidate) => Math.ceil(maxRaw / candidate) <= 5) ??
    Math.ceil(maxRaw / 5)
  const intervalCount = Math.max(2, Math.ceil(maxRaw / step))
  const ticks: number[] = []
  for (let i = 0; i <= intervalCount; i += 1) {
    ticks.push(Number((i * step).toFixed(4)))
  }
  const topRaw = ticks[ticks.length - 1] ?? 0
  const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0

  return {
    ticks,
    topRaw,
    formatTick: (rawVal: number) =>
      rawVal === 0 ? '0' : `${rawVal.toFixed(decimals)} ${currency}`,
  }
}

function buildYAxisScale(
  chartRows: ReadonlyArray<ChartRow>,
  chartSeries: ReadonlyArray<ChartSeriesMeta>,
  measure: MeasureKind,
  currency: string,
): YAxisScale {
  if (measure === 'cost') {
    return buildCostYAxisScale(chartRows, chartSeries, currency)
  }
  const base = measure === 'bandwidth' ? 1000 : 1024
  const rawScale = measure === 'bandwidth' ? 8 : 1
  const units = measure === 'bandwidth' ? BPS_UNITS : BYTE_UNITS

  let maxRaw = 0
  for (const row of chartRows) {
    for (const s of chartSeries) {
      const val = row[s.id]
      if (typeof val === 'number' && val > maxRaw) {
        maxRaw = val
      }
    }
  }

  const maxDisplay = maxRaw * rawScale
  if (!Number.isFinite(maxDisplay) || maxDisplay <= 0) {
    const unit = units[0]
    return {
      ticks: [0, 1, 2, 3, 4].map((v) => v / rawScale),
      topRaw: 4 / rawScale,
      formatTick: (rawVal: number) => {
        const display = Math.round(rawVal * rawScale)
        return display === 0 ? '0' : `${display} ${unit}`
      },
    }
  }

  let unitIndex = Math.min(Math.floor(Math.log(maxDisplay) / Math.log(base)), units.length - 1)
  unitIndex = Math.max(0, unitIndex)
  let unitFactor = Math.pow(base, unitIndex)

  if (unitIndex > 0 && maxDisplay / unitFactor < 2) {
    unitIndex -= 1
    unitFactor = Math.pow(base, unitIndex)
  }

  const maxInUnit = maxDisplay / unitFactor
  const step =
    NICE_INT_STEPS.find((candidate) => Math.ceil(maxInUnit / candidate) <= 5) ??
    Math.ceil(maxInUnit / 5)
  const intervalCount = Math.max(2, Math.ceil(maxInUnit / step))

  const ticksInUnit: number[] = []
  for (let i = 0; i <= intervalCount; i += 1) {
    ticksInUnit.push(i * step)
  }

  const ticks = ticksInUnit.map((v) => (v * unitFactor) / rawScale)
  const topRaw = ticks[ticks.length - 1] ?? 0
  const unitLabel = units[unitIndex] ?? units[0]

  return {
    ticks,
    topRaw,
    formatTick: (rawVal: number) => {
      const rounded = Math.round((rawVal * rawScale) / unitFactor)
      return rounded === 0 ? '0' : `${rounded} ${unitLabel}`
    },
  }
}

interface TooltipEntry {
  dataKey?: string | number
  value?: number | string | ReadonlyArray<number | string>
  color?: string
}

interface DataBoardTooltipProps {
  active?: boolean
  payload?: TooltipEntry[]
  label: string
  bucketTs: number | undefined
  measure: MeasureKind
  currency: string
  seriesMetaMap: Map<string, ChartSeriesMeta>
  bucketStatsByTs: Map<number, Map<string, BucketCellStat>>
}

function DataBoardTooltip({
  active,
  payload,
  label,
  bucketTs,
  measure,
  currency,
  seriesMetaMap,
  bucketStatsByTs,
}: DataBoardTooltipProps) {
  const { t } = useTranslation()

  if (!active || !payload || payload.length === 0) {
    return null
  }

  const numericPayload = payload.filter(
    (item): item is TooltipEntry & { value: number } => typeof item.value === 'number',
  )
  if (numericPayload.length === 0) {
    return null
  }

  const perSeries = bucketTs !== undefined ? bucketStatsByTs.get(bucketTs) : undefined
  const activeEntries = [...numericPayload]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)

  const displayItems =
    activeEntries.length > 0 ? activeEntries.slice(0, 12) : numericPayload.slice(0, 6)

  let cumulativeTotalTraffic = 0
  for (const item of numericPayload) {
    cumulativeTotalTraffic += item.value
  }

  let hourPeakSum = 0
  if (perSeries) {
    for (const cell of perSeries.values()) {
      hourPeakSum += cell.peakBps
    }
  }

  return (
    <div className="bg-popover text-popover-foreground border-border min-w-60 rounded-lg border p-3 text-xs shadow-md">
      <div className="mb-1.5 flex items-center justify-between gap-4 border-b pb-1.5">
        <span className="font-mono font-semibold">{label}</span>
        <span className="text-muted-foreground inline-flex items-center gap-1 font-mono">
          {measure === 'bandwidth' ? (
            `${t('dataBoard.tooltip.sumPeak')}: ${formatBytesPerSecAsBps(hourPeakSum)}`
          ) : measure === 'cost' ? (
            <>
              <span>{t('dataBoard.tooltip.sumCost')}:</span>
              <span>{formatCurrencyAmount(cumulativeTotalTraffic)}</span>
              <CurrencyCode currency={currency} flagClassName="text-xs" />
            </>
          ) : (
            `${t('dataBoard.tooltip.sumTraffic')}: ${formatBytes(cumulativeTotalTraffic)}`
          )}
        </span>
      </div>
      <div className="space-y-1">
        {displayItems.map((item) => {
          const sid = String(item.dataKey ?? '')
          const meta = seriesMetaMap.get(sid)
          const cell = perSeries?.get(sid)
          const numericVal = typeof item.value === 'number' ? item.value : 0
          const hourlyTraffic = cell?.trafficBytes ?? 0
          const hourlyCost = cell?.cost ?? 0
          const primaryText =
            measure === 'bandwidth'
              ? formatBytesPerSecAsBps(cell?.peakBps ?? numericVal)
              : measure === 'cost'
                ? `${formatCurrencyAmount(numericVal)} ${currency}`
                : formatBytes(numericVal)
          const secondaryText =
            measure === 'bandwidth'
              ? formatBytes(hourlyTraffic)
              : measure === 'cost'
                ? hourlyCost > 0
                  ? `+${formatCurrencyAmount(hourlyCost)}`
                  : null
                : hourlyTraffic > 0
                  ? `+${formatBytes(hourlyTraffic)}`
                  : null

          return (
            <div key={sid} className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className="inline-block size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color ?? meta?.color ?? '#2563eb' }}
                />
                <span className="truncate">{meta?.name ?? sid}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2 font-mono">
                <span className="font-medium">{primaryText}</span>
                {secondaryText !== null && (
                  <span className="text-muted-foreground text-[11px]">({secondaryText})</span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface DataBoardChartProps {
  isLoading: boolean
  hasRawPoints: boolean
  month: string
  measure: MeasureKind
  currency: string
  chartRows: ReadonlyArray<ChartRow>
  chartSeries: ReadonlyArray<ChartSeriesMeta>
  seriesMetaMap: Map<string, ChartSeriesMeta>
  bucketStatsByTs: Map<number, Map<string, BucketCellStat>>
}

export function DataBoardChart({
  isLoading,
  hasRawPoints,
  month,
  measure,
  currency,
  chartRows,
  chartSeries,
  seriesMetaMap,
  bucketStatsByTs,
}: DataBoardChartProps) {
  const { t, i18n } = useTranslation()

  const yScale = useMemo(
    () => buildYAxisScale(chartRows, chartSeries, measure, currency),
    [chartRows, chartSeries, measure, currency],
  )
  const dayTicks = useMemo(() => buildMonthDayTicks(chartRows), [chartRows])
  const formatDayTick = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(i18n.language, {
      month: '2-digit',
      day: '2-digit',
    })
    return (ts: number) => fmt.format(new Date(ts))
  }, [i18n.language])

  if (isLoading) {
    return <Skeleton className="h-[400px] w-full rounded-lg lg:h-[540px]" />
  }

  if (!hasRawPoints) {
    return (
      <div className="text-muted-foreground flex h-[400px] items-center justify-center rounded-lg border border-dashed text-sm lg:h-[540px]">
        {t('dataBoard.empty', { month })}
      </div>
    )
  }

  if (chartSeries.length === 0 || chartRows.length === 0) {
    return (
      <div className="text-muted-foreground flex h-[400px] items-center justify-center rounded-lg border border-dashed text-sm lg:h-[540px]">
        {t('dataBoard.emptyFiltered')}
      </div>
    )
  }

  return (
    <div className="h-[400px] w-full lg:h-[540px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={[...chartRows]} margin={{ top: 10, right: 20, left: 8, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
          <XAxis
            dataKey="bucketTs"
            type="number"
            domain={['dataMin', 'dataMax']}
            ticks={dayTicks}
            tickFormatter={formatDayTick}
            padding={{ left: 8, right: 8 }}
            stroke="#888888"
            fontSize={12}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            type="number"
            domain={[0, yScale.topRaw]}
            ticks={yScale.ticks}
            stroke="#888888"
            fontSize={12}
            tickLine={false}
            axisLine={false}
            width={76}
            tickFormatter={yScale.formatTick}
          />
          <Tooltip
            content={({ active, payload }) => {
              const first = payload?.[0]
              const rowPayload = first?.payload as ChartRow | undefined
              return (
                <DataBoardTooltip
                  active={active}
                  payload={payload}
                  label={rowPayload?.tooltipLabel ?? ''}
                  bucketTs={rowPayload?.bucketTs}
                  measure={measure}
                  currency={currency}
                  seriesMetaMap={seriesMetaMap}
                  bucketStatsByTs={bucketStatsByTs}
                />
              )
            }}
          />
          {chartSeries.map((s) => (
            <Line
              key={s.id}
              type="monotone"
              dataKey={s.id}
              name={s.name}
              stroke={s.color}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
