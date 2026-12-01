import { useTranslation } from 'react-i18next'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatBytes, formatBytesPerSecAsBps } from '@/lib/formatters'
import { Skeleton } from '@/components/ui/skeleton'
import type { BucketCellStat, ChartRow, ChartSeriesMeta, MeasureKind } from './types'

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
  seriesMetaMap: Map<string, ChartSeriesMeta>
  bucketStatsByTs: Map<number, Map<string, BucketCellStat>>
}

function DataBoardTooltip({
  active,
  payload,
  label,
  bucketTs,
  measure,
  seriesMetaMap,
  bucketStatsByTs,
}: DataBoardTooltipProps) {
  const { t } = useTranslation()

  if (!active || !payload || payload.length === 0) {
    return null
  }

  const perSeries = bucketTs !== undefined ? bucketStatsByTs.get(bucketTs) : undefined
  const activeEntries = [...payload]
    .filter((item): item is TooltipEntry & { value: number } => typeof item.value === 'number' && item.value > 0)
    .sort((a, b) => b.value - a.value)

  const displayItems = activeEntries.length > 0 ? activeEntries.slice(0, 12) : payload.slice(0, 6)

  let cumulativeTotalTraffic = 0
  for (const item of payload) {
    if (typeof item.value === 'number') {
      cumulativeTotalTraffic += item.value
    }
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
        <span className="text-muted-foreground font-mono">
          {measure === 'bandwidth'
            ? `${t('dataBoard.tooltip.sumPeak')}: ${formatBytesPerSecAsBps(hourPeakSum)}`
            : `${t('dataBoard.tooltip.sumTraffic')}: ${formatBytes(cumulativeTotalTraffic)}`}
        </span>
      </div>
      <div className="space-y-1">
        {displayItems.map((item) => {
          const sid = String(item.dataKey ?? '')
          const meta = seriesMetaMap.get(sid)
          const cell = perSeries?.get(sid)
          const numericVal = typeof item.value === 'number' ? item.value : 0
          const hourlyTraffic = cell?.trafficBytes ?? 0
          const primaryText =
            measure === 'bandwidth'
              ? formatBytesPerSecAsBps(cell?.peakBps ?? numericVal)
              : formatBytes(numericVal)
          const secondaryText =
            measure === 'bandwidth'
              ? formatBytes(hourlyTraffic)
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
  chartRows,
  chartSeries,
  seriesMetaMap,
  bucketStatsByTs,
}: DataBoardChartProps) {
  const { t } = useTranslation()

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

  const formatYAxis = (v: number) =>
    measure === 'bandwidth' ? formatBytesPerSecAsBps(v) : formatBytes(v)

  return (
    <div className="h-[400px] w-full lg:h-[540px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={[...chartRows]} margin={{ top: 10, right: 16, left: 8, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
          <XAxis
            dataKey="label"
            stroke="#888888"
            fontSize={12}
            tickLine={false}
            axisLine={false}
            minTickGap={48}
          />
          <YAxis
            stroke="#888888"
            fontSize={12}
            tickLine={false}
            axisLine={false}
            width={82}
            tickFormatter={formatYAxis}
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
