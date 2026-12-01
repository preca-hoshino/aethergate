import { RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatBytes, formatBytesPerSecAsBps } from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type {
  DataBoardCapabilities,
  DirectionKind,
  MeasureKind,
  SeriesDimension,
} from './types'

interface DataBoardToolbarProps {
  capabilities: DataBoardCapabilities
  measure: MeasureKind
  direction: DirectionKind
  seriesBy: SeriesDimension
  aggregateSelected: boolean
  summaryTrafficTotal: number
  summaryUplinkBytes: number
  summaryDownlinkBytes: number
  summaryPeakBps: number
  selectedUserCount: number
  totalUserCount: number
  selectedNodeCount: number
  totalNodeCount: number
  hasActiveFilters: boolean
  onMeasureChange: (value: MeasureKind) => void
  onDirectionChange: (value: DirectionKind) => void
  onSeriesByChange: (value: SeriesDimension) => void
  onAggregateChange: (value: boolean) => void
  onResetFilters: () => void
}

export function DataBoardToolbar({
  capabilities,
  measure,
  direction,
  seriesBy,
  aggregateSelected,
  summaryTrafficTotal,
  summaryUplinkBytes,
  summaryDownlinkBytes,
  summaryPeakBps,
  selectedUserCount,
  totalUserCount,
  selectedNodeCount,
  totalNodeCount,
  hasActiveFilters,
  onMeasureChange,
  onDirectionChange,
  onSeriesByChange,
  onAggregateChange,
  onResetFilters,
}: DataBoardToolbarProps) {
  const { t } = useTranslation()

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
        <span className="text-foreground font-mono font-semibold">
          {t('dataBoard.summaryTraffic', { total: formatBytes(summaryTrafficTotal) })}
        </span>
        {direction === 'total' && (
          <span className="font-mono">
            (↑ {formatBytes(summaryUplinkBytes)} / ↓ {formatBytes(summaryDownlinkBytes)})
          </span>
        )}
        <span>·</span>
        <span className="font-mono">
          {t('dataBoard.summaryPeak', { peak: formatBytesPerSecAsBps(summaryPeakBps) })}
        </span>
        {capabilities.canSelectUsers && (
          <>
            <span>·</span>
            <span>
              {t('dataBoard.summaryCountUsers', {
                selected: selectedUserCount,
                total: totalUserCount,
              })}
            </span>
          </>
        )}
        <span>·</span>
        <span>
          {t('dataBoard.summaryCountNodes', {
            selected: selectedNodeCount,
            total: totalNodeCount,
          })}
        </span>
        {hasActiveFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-xs"
            onClick={onResetFilters}
          >
            <RotateCcw className="size-3" />
            <span>{t('dataBoard.resetFilters')}</span>
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Tabs
          value={measure}
          onValueChange={(v) => {
            onMeasureChange(v as MeasureKind)
          }}
        >
          <TabsList>
            <TabsTrigger value="traffic">{t('dataBoard.measures.traffic')}</TabsTrigger>
            <TabsTrigger value="bandwidth">{t('dataBoard.measures.bandwidth')}</TabsTrigger>
          </TabsList>
        </Tabs>

        <Tabs
          value={direction}
          onValueChange={(v) => {
            onDirectionChange(v as DirectionKind)
          }}
        >
          <TabsList>
            <TabsTrigger value="total">{t('dataBoard.metrics.total')}</TabsTrigger>
            <TabsTrigger value="uplink">{t('dataBoard.metrics.uplink')}</TabsTrigger>
            <TabsTrigger value="downlink">{t('dataBoard.metrics.downlink')}</TabsTrigger>
          </TabsList>
        </Tabs>

        {capabilities.canSwitchSeriesBy && (
          <Tabs
            value={seriesBy}
            onValueChange={(v) => {
              onSeriesByChange(v as SeriesDimension)
            }}
          >
            <TabsList>
              <TabsTrigger value="user">{t('dataBoard.seriesBy.user')}</TabsTrigger>
              <TabsTrigger value="node">{t('dataBoard.seriesBy.node')}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <div className="flex items-center gap-2 rounded-md border px-2.5 py-1.5">
          <Switch
            id="data-board-aggregate"
            checked={aggregateSelected}
            onCheckedChange={onAggregateChange}
          />
          <Label htmlFor="data-board-aggregate" className="cursor-pointer text-xs font-medium">
            {t('dataBoard.aggregate')}
          </Label>
        </div>
      </div>
    </div>
  )
}
