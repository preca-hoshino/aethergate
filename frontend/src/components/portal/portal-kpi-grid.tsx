import { Link } from '@tanstack/react-router'
import { Activity, ArrowDown, ArrowDownToLine, ArrowRight, ArrowUp, Laptop, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatBytes, formatBytesPerSecAsBps } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { PortalSummary } from '@/types/api'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export interface PortalKpiGridProps {
  summary: PortalSummary
  onOpenSessions: () => void
}

type LimitState = 'unlimited' | 'normal' | 'near' | 'over'

function resolveLimitState(active: number, max: number | null, nearRatio: number): LimitState {
  if (max === null) return 'unlimited'
  if (active > max) return 'over'
  if (active >= Math.ceil(max * nearRatio)) return 'near'
  return 'normal'
}

const VALUE_TONE: Record<LimitState, string> = {
  unlimited: '',
  normal: '',
  near: 'text-amber-600 dark:text-amber-400',
  over: 'text-destructive',
}

const BAR_TONE: Record<LimitState, string> = {
  unlimited: 'bg-primary',
  normal: 'bg-emerald-500',
  near: 'bg-amber-500',
  over: 'bg-destructive',
}

const STATUS_TONE: Record<LimitState, string> = {
  unlimited: 'text-muted-foreground',
  normal: 'text-emerald-600 dark:text-emerald-400',
  near: 'text-amber-600 dark:text-amber-400',
  over: 'text-destructive font-medium',
}

/**
 * Top 4-card KPI strip for the user portal: monthly traffic, live devices, live connections, and nodes.
 */
export function PortalKpiGrid({ summary, onOpenSessions }: PortalKpiGridProps) {
  const { t } = useTranslation()

  const totalTraffic = summary.uplink_bytes + summary.downlink_bytes
  const deviceState = resolveLimitState(summary.active_devices, summary.max_devices, 1)
  const connState = resolveLimitState(summary.active_connections, summary.max_connections, 0.9)

  const devicePct =
    summary.max_devices !== null && summary.max_devices > 0
      ? Math.min(100, Math.round((summary.active_devices / summary.max_devices) * 100))
      : 0
  const connPct =
    summary.max_connections !== null && summary.max_connections > 0
      ? Math.min(100, Math.round((summary.active_connections / summary.max_connections) * 100))
      : 0

  const totalNodes = summary.node_usage.length
  const onlineNodes = summary.node_usage.filter((n) => n.status === 'online').length

  const limitLabel = (state: LimitState) => {
    if (state === 'unlimited') return t('portal.kpi.unlimited')
    if (state === 'over') return t('portal.kpi.overCap')
    if (state === 'near') return t('portal.kpi.nearCap')
    return t('portal.kpi.normal')
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.monthlyTotal')}</CardTitle>
          <ArrowDownToLine className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold tabular-nums">{formatBytes(totalTraffic)}</div>
          <div className="text-muted-foreground mt-1.5 flex items-center justify-between gap-2 text-xs tabular-nums">
            <span className="inline-flex items-center gap-2">
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="size-3 text-emerald-600 dark:text-emerald-400" />
                {formatBytes(summary.uplink_bytes)}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="size-3 text-sky-600 dark:text-sky-400" />
                {formatBytes(summary.downlink_bytes)}
              </span>
            </span>
            <Link
              to="/data-board"
              className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-0.5 transition-colors"
            >
              <span>{t('portal.kpi.trendLink')}</span>
              <ArrowRight className="size-3" />
            </Link>
          </div>
        </CardContent>
      </Card>

      <Card className="hover:border-primary/40 transition-colors">
        <button
          type="button"
          onClick={onOpenSessions}
          className="flex h-full w-full cursor-pointer flex-col justify-between text-left"
        >
          <CardHeader className="flex w-full flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('portal.kpi.onlineDevices')}</CardTitle>
            <Laptop className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent className="w-full space-y-1.5">
            <div className={cn('text-2xl font-bold tabular-nums', VALUE_TONE[deviceState])}>
              {summary.active_devices} / {summary.max_devices ?? '∞'}
            </div>
            {summary.max_devices !== null && (
              <div className="bg-muted h-1 w-full overflow-hidden rounded-full">
                <div
                  className={cn('h-full rounded-full transition-all', BAR_TONE[deviceState])}
                  style={{ width: `${devicePct}%` }}
                />
              </div>
            )}
            <div className={cn('text-xs', STATUS_TONE[deviceState])}>{limitLabel(deviceState)}</div>
          </CardContent>
        </button>
      </Card>

      <Card className="hover:border-primary/40 transition-colors">
        <button
          type="button"
          onClick={onOpenSessions}
          className="flex h-full w-full cursor-pointer flex-col justify-between text-left"
        >
          <CardHeader className="flex w-full flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('portal.kpi.activeConnections')}</CardTitle>
            <Activity className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent className="w-full space-y-1.5">
            <div className={cn('text-2xl font-bold tabular-nums', VALUE_TONE[connState])}>
              {summary.active_connections} / {summary.max_connections ?? '∞'}
            </div>
            {summary.max_connections !== null && (
              <div className="bg-muted h-1 w-full overflow-hidden rounded-full">
                <div
                  className={cn('h-full rounded-full transition-all', BAR_TONE[connState])}
                  style={{ width: `${connPct}%` }}
                />
              </div>
            )}
            <div className={cn('text-xs tabular-nums', STATUS_TONE[connState])}>
              {summary.max_connections !== null ? `${connPct}% · ${limitLabel(connState)}` : limitLabel(connState)}
            </div>
          </CardContent>
        </button>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.availableNodes')}</CardTitle>
          <Server className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-bold tabular-nums">
            {onlineNodes} / {totalNodes}
          </div>
          <p className="text-muted-foreground mt-1.5 font-mono text-xs tabular-nums">
            {t('portal.kpi.peakRate', { down: formatBytesPerSecAsBps(summary.peak_downlink_bps) })}
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
