import { ArrowDown, ArrowUp, GitBranch, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { calcTrafficCost, formatBytes, formatBytesPerSecAsBps, formatCurrencyAmount } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { PortalNodeUsage } from '@/types/api'
import { NodeSummaryCell } from '@/components/entity-summary-cell'
import { SessionsCellButton } from '@/components/live-sessions-dialog'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'

export interface PortalNodeCardProps {
  node: PortalNodeUsage
  currency: string
  totalUserTraffic: number
  fixedFee: number
  onOpenSessions: () => void
}

/**
 * Per-node usage card for the user portal matching NodeCard styling, without per-node URI copying.
 */
export function PortalNodeCard({
  node,
  currency,
  totalUserTraffic,
  fixedFee,
  onOpenSessions,
}: PortalNodeCardProps) {
  const { t } = useTranslation()

  const isLogical = Boolean(node.parent_node_id)
  const nodeTotal = node.uplink_bytes + node.downlink_bytes
  const nodeCost = calcTrafficCost(nodeTotal, node.price_per_gb)
  const sharePct =
    totalUserTraffic > 0 ? Math.min(100, Math.round((nodeTotal / totalUserTraffic) * 100)) : 0

  const variant =
    node.status === 'online' ? 'success' : node.status === 'degraded' ? 'warning' : 'secondary'
  const dotClass =
    node.status === 'online'
      ? 'bg-emerald-500'
      : node.status === 'degraded'
        ? 'bg-amber-500'
        : 'bg-muted-foreground/50'
  const statusLabel =
    node.status === 'online'
      ? t('common.online')
      : node.status === 'degraded'
        ? t('common.degraded')
        : t('common.offline')

  const isActive = node.active_devices > 0 || node.active_connections > 0
  const sessionToneClass = isActive
    ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15'
    : 'text-muted-foreground border-border/60 hover:bg-muted'

  return (
    <Card
      className={cn(
        'flex flex-col justify-between gap-3 py-4 transition-colors',
        node.status === 'offline' && 'opacity-75',
      )}
    >
      <CardHeader className="flex flex-row items-start justify-between gap-2 px-4 pb-0">
        <NodeSummaryCell
          region={node.region}
          location={node.location}
          name={node.node_name}
          className="min-w-0 flex-1"
        />
        <Badge variant={variant} className="shrink-0 gap-1.5">
          <span className={cn('size-1.5 rounded-full', dotClass)} />
          <span>{statusLabel}</span>
        </Badge>
      </CardHeader>

      <CardContent className="space-y-3 px-4 py-0">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="text-muted-foreground flex min-w-0 items-center gap-1.5">
            {isLogical ? (
              <GitBranch className="size-3.5 shrink-0" />
            ) : (
              <Server className="size-3.5 shrink-0" />
            )}
            <span className="text-foreground font-medium">
              {isLogical ? t('nodes.types.logical') : t('nodes.types.physical')}
            </span>
            {node.parent_node_name && (
              <span className="truncate text-[11px]">→ {node.parent_node_name}</span>
            )}
          </div>
          {node.peak_downlink_bps > 0 && (
            <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
              ↓ {formatBytesPerSecAsBps(node.peak_downlink_bps)}
            </span>
          )}
        </div>

        <div className="bg-muted/30 space-y-2 rounded-lg border px-3 py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-muted-foreground text-[11px]">{t('portal.nodes.monthTraffic')}</span>
            <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
              {t('portal.nodes.share', { pct: sharePct })}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 font-mono text-xs tabular-nums">
            <span className="text-sm font-semibold">{formatBytes(nodeTotal)}</span>
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[11px]">
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="size-2.5 text-emerald-600 dark:text-emerald-400" />
                {formatBytes(node.uplink_bytes)}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="size-2.5 text-sky-600 dark:text-sky-400" />
                {formatBytes(node.downlink_bytes)}
              </span>
            </span>
          </div>
          <div className="bg-muted h-1 w-full overflow-hidden rounded-full">
            <div
              className="bg-primary/70 h-full rounded-full transition-all"
              style={{ width: `${sharePct}%` }}
            />
          </div>
        </div>
      </CardContent>

      <CardFooter className="flex items-center justify-between gap-2 border-t px-4 pt-3 pb-0">
        <SessionsCellButton
          devicesLabel={String(node.active_devices)}
          connectionsLabel={String(node.active_connections)}
          toneClass={sessionToneClass}
          title={t('portal.sessions.nodeTitle', { name: node.node_name })}
          onClick={onOpenSessions}
        />
        <div className="text-muted-foreground flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums">
          <span className="text-foreground font-medium">
            {formatCurrencyAmount(fixedFee)} {currency}/{t('nodes.form.perMonth')}
          </span>
          <span>·</span>
          <span>
            {formatCurrencyAmount(node.price_per_gb)} {currency}/GB
          </span>
          <span>·</span>
          <span className="text-foreground font-semibold">
            {formatCurrencyAmount(nodeCost)} {currency}
          </span>
        </div>
      </CardFooter>
    </Card>
  )
}
