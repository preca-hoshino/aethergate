import { Link } from '@tanstack/react-router'
import {
  Activity,
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Coins,
  Laptop,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatBytes, formatCurrencyAmount } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { PortalSummary } from '@/types/api'
import { CurrencyCode } from '@/components/currency-code'
import { Button } from '@/components/ui/button'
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

  const limitLabel = (state: LimitState) => {
    if (state === 'unlimited') return t('portal.kpi.unlimited')
    if (state === 'over') return t('portal.kpi.overCap')
    if (state === 'near') return t('portal.kpi.nearCap')
    return t('portal.kpi.normal')
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Card className="flex flex-col justify-between gap-2">
        <CardHeader className="flex flex-row items-center justify-between pb-0">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.monthlyTotal')}</CardTitle>
          <ArrowDownToLine className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <div className="text-2xl font-bold tabular-nums">{formatBytes(totalTraffic)}</div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground inline-flex items-center gap-2 text-xs tabular-nums">
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="size-3 text-emerald-600 dark:text-emerald-400" />
                {formatBytes(summary.uplink_bytes)}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="size-3 text-sky-600 dark:text-sky-400" />
                {formatBytes(summary.downlink_bytes)}
              </span>
            </span>
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground h-7 shrink-0 gap-1 px-2.5 text-xs"
            >
              <Link to="/data-board">
                <span>{t('portal.kpi.details')}</span>
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="flex flex-col justify-between gap-2">
        <CardHeader className="flex flex-row items-center justify-between pb-0">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.onlineDevices')}</CardTitle>
          <Laptop className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <div className="space-y-2">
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
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className={cn('text-xs', STATUS_TONE[deviceState])}>{limitLabel(deviceState)}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground h-7 shrink-0 gap-1 px-2.5 text-xs"
              onClick={onOpenSessions}
            >
              <span>{t('portal.kpi.details')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="flex flex-col justify-between gap-2">
        <CardHeader className="flex flex-row items-center justify-between pb-0">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.activeConnections')}</CardTitle>
          <Activity className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <div className="space-y-2">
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
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className={cn('text-xs tabular-nums', STATUS_TONE[connState])}>
              {summary.max_connections !== null ? `${connPct}% · ${limitLabel(connState)}` : limitLabel(connState)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground h-7 shrink-0 gap-1 px-2.5 text-xs"
              onClick={onOpenSessions}
            >
              <span>{t('portal.kpi.details')}</span>
              <ArrowUpRight className="size-3.5" />
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="flex flex-col justify-between gap-2">
        <CardHeader className="flex flex-row items-center justify-between pb-0">
          <CardTitle className="text-sm font-medium">{t('portal.kpi.monthlyCost')}</CardTitle>
          <Coins className="text-muted-foreground size-4" />
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums">
              {formatCurrencyAmount(summary.total_cost)}
            </span>
            <CurrencyCode
              currency={summary.currency}
              className="text-muted-foreground text-xs font-medium"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-xs tabular-nums">
              {t('portal.kpi.costBreakdown', {
                traffic: formatCurrencyAmount(summary.traffic_cost),
                rent: formatCurrencyAmount(summary.fixed_fee),
              })}
            </span>
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground h-7 shrink-0 gap-1 px-2.5 text-xs"
            >
              <Link to="/billing" aria-label={t('nav.billing')}>
                <span>{t('users.actions.billing')}</span>
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
