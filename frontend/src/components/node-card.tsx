import { Link } from '@tanstack/react-router'
import {
  ArrowDown,
  ArrowUp,
  Copy,
  GitBranch,
  KeyRound,
  MoreVertical,
  Pencil,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { formatBytes, formatCurrencyAmount } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { LiveNodeMetric } from '@/stores/use-live-metrics-store'
import type { NodeSummary } from '@/types/api'
import { CurrencyCode } from '@/components/currency-code'
import { NodeSummaryCell } from '@/components/entity-summary-cell'
import { SessionsCellButton } from '@/components/live-sessions-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export interface NodeCardProps {
  node: NodeSummary
  live?: LiveNodeMetric
  parentName?: string
  selected: boolean
  onSelectedChange: (checked: boolean) => void
  onOpenSessions: () => void
  onEdit: () => void
  onCredentials: () => void
  onReload: () => void
  isReloading: boolean
  onDelete: () => void
}

/**
 * Card representation of an edge or logical node matching NodesPage table functionality.
 */
export function NodeCard({
  node,
  live,
  parentName,
  selected,
  onSelectedChange,
  onOpenSessions,
  onEdit,
  onCredentials,
  onReload,
  isReloading,
  onDelete,
}: NodeCardProps) {
  const { t } = useTranslation()
  const isLogical = Boolean(node.parent_node_id)
  const status = live?.status ?? node.status
  const cpu = live?.cpu_pct ?? node.cpu_pct
  const mem = live?.mem_pct ?? node.mem_pct
  const devices = live?.active_devices ?? node.active_devices
  const connections = live?.active_connections ?? node.active_connections

  const variant = status === 'online' ? 'success' : status === 'degraded' ? 'warning' : 'secondary'
  const dotClass =
    status === 'online'
      ? 'bg-emerald-500'
      : status === 'degraded'
        ? 'bg-amber-500'
        : 'bg-muted-foreground/50'
  const statusLabel =
    status === 'online'
      ? t('common.online')
      : status === 'degraded'
        ? t('common.degraded')
        : t('common.offline')

  const cpuTone = cpu >= 90 ? 'text-destructive' : cpu >= 80 ? 'text-amber-600 dark:text-amber-400' : ''
  const memTone = mem >= 90 ? 'text-destructive' : mem >= 80 ? 'text-amber-600 dark:text-amber-400' : ''

  const isActive = devices > 0 || connections > 0
  const sessionToneClass = isActive
    ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15'
    : 'text-muted-foreground border-border/60 hover:bg-muted'

  const up = node.month_uplink_bytes
  const down = node.month_downlink_bytes

  return (
    <Card
      className={cn(
        'flex flex-col justify-between gap-3 py-4 transition-colors',
        selected && 'border-primary ring-primary/20 ring-1',
      )}
    >
      <CardHeader className="flex flex-row items-start justify-between gap-2 px-4 pb-0">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <Checkbox
            checked={selected}
            onCheckedChange={(value) => {
              onSelectedChange(!!value)
            }}
            aria-label={t('table.selectRow')}
            className="mt-1 shrink-0"
          />
          <NodeSummaryCell
            region={node.region}
            location={node.location}
            className="min-w-0 flex-1"
            name={
              <Link to="/nodes/$nodeId" params={{ nodeId: node.id }} className="hover:underline">
                {node.name}
              </Link>
            }
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Badge variant={variant} className="gap-1.5">
            <span className={cn('size-1.5 rounded-full', dotClass)} />
            <span>{statusLabel}</span>
          </Badge>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label={t('common.actions')}>
                <MoreVertical className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              <DropdownMenuItem asChild>
                <Link to="/nodes/$nodeId" params={{ nodeId: node.id }}>
                  <SlidersHorizontal className="size-4" />
                  <span>{t('nodes.actions.configure')}</span>
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onEdit}>
                <Pencil className="size-4" />
                <span>{t('nodes.actions.edit')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onCredentials}>
                <KeyRound className="size-4" />
                <span>{t('nodes.actions.credentials')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isReloading} onClick={onReload}>
                <RefreshCw className="size-4" />
                <span>{t('nodes.actions.reload')}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 className="size-4" />
                <span>{t('nodes.actions.delete')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-4 py-0">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-muted-foreground flex min-w-0 items-center gap-1.5">
            {isLogical ? (
              <GitBranch className="size-3.5 shrink-0" />
            ) : (
              <Server className="size-3.5 shrink-0" />
            )}
            <span className="text-foreground font-medium">
              {isLogical ? t('nodes.types.logical') : t('nodes.types.physical')}
            </span>
            {parentName && (
              <span className="truncate text-[11px]">→ {parentName}</span>
            )}
          </div>

          <div className="flex min-w-0 items-center gap-1">
            <span className="text-muted-foreground max-w-40 truncate font-mono text-xs" title={node.host}>
              {node.host}
            </span>
            <button
              type="button"
              aria-label={t('common.copy')}
              title={t('common.copy')}
              onClick={() => {
                void navigator.clipboard.writeText(node.host)
                toast.success(t('nodes.hostCopied'))
              }}
              className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5 transition-colors"
            >
              <Copy className="size-3" />
            </button>
          </div>
        </div>

        <div className="bg-muted/30 grid grid-cols-2 gap-3 rounded-lg border px-3 py-2">
          <div>
            <div className="text-muted-foreground text-[11px]">{t('nodes.columns.cpuRam')}</div>
            {isLogical || status === 'offline' ? (
              <div className="text-muted-foreground mt-0.5 font-mono text-xs">—</div>
            ) : (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-xs tabular-nums">
                <span className={cpuTone}>CPU {cpu.toFixed(1)}%</span>
                <span className={cn('text-muted-foreground', memTone)}>MEM {mem.toFixed(1)}%</span>
              </div>
            )}
          </div>

          <div>
            <div className="text-muted-foreground text-[11px]">{t('nodes.columns.monthTraffic')}</div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 font-mono text-xs tabular-nums">
              <span className="font-medium">{formatBytes(up + down)}</span>
              <span className="text-muted-foreground inline-flex items-center gap-1 text-[11px]">
                <span className="inline-flex items-center gap-0.5">
                  <ArrowUp className="size-2.5 text-emerald-600 dark:text-emerald-400" />
                  {formatBytes(up)}
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <ArrowDown className="size-2.5 text-sky-600 dark:text-sky-400" />
                  {formatBytes(down)}
                </span>
              </span>
            </div>
          </div>
        </div>
      </CardContent>

      <CardFooter className="flex items-center justify-between gap-2 border-t px-4 pt-3 pb-0">
        <div className="flex items-center gap-2">
          <SessionsCellButton
            devicesLabel={String(devices)}
            connectionsLabel={String(connections)}
            toneClass={sessionToneClass}
            title={t('nodes.sessionsDialog.title', { name: node.name })}
            onClick={onOpenSessions}
          />
          <Badge variant="outline" className="h-6 gap-1 px-2 font-mono text-[11px] font-normal">
            <CurrencyCode flagClassName="text-xs" />
            <span>{formatCurrencyAmount(node.price_per_gb)}/GB</span>
          </Badge>
          {node.fixed_fee_monthly > 0 && (
            <Badge variant="outline" className="h-6 gap-1 px-2 font-mono text-[11px] font-normal">
              <span>{formatCurrencyAmount(node.fixed_fee_monthly)}/{t('nodes.form.perMonth')}</span>
            </Badge>
          )}
        </div>

        <Button asChild variant="outline" size="sm" className="h-7 px-2.5 text-xs">
          <Link to="/nodes/$nodeId" params={{ nodeId: node.id }}>
            <SlidersHorizontal className="size-3.5" />
            <span>{t('nodes.actions.configure')}</span>
          </Link>
        </Button>
      </CardFooter>
    </Card>
  )
}
