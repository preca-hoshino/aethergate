import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Ban,
  CheckCircle2,
  Copy,
  MoreVertical,
  Pencil,
  Server,
  Trash2,
  User,
  UserX,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { formatBytes } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { UserSummary } from '@/types/api'
import { UserSummaryCell } from '@/components/entity-summary-cell'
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

export interface UserCardProps {
  user: UserSummary
  selected: boolean
  onSelectedChange: (checked: boolean) => void
  onToggleAccountType: () => void
  isTogglingAccountType: boolean
  onToggleProxy: () => void
  isTogglingProxy: boolean
  onEdit: () => void
  onOpenSessions: () => void
  onKick: () => void
  onDelete: () => void
}

/**
 * Card representation of a user account matching UsersPage table functionality.
 */
export function UserCard({
  user,
  selected,
  onSelectedChange,
  onToggleAccountType,
  isTogglingAccountType,
  onToggleProxy,
  isTogglingProxy,
  onEdit,
  onOpenSessions,
  onKick,
  onDelete,
}: UserCardProps) {
  const { t } = useTranslation()
  const isRelay = user.account_type === 'relay'
  const accountTypeTooltip = isRelay
    ? t('users.actions.switchToUser')
    : t('users.actions.switchToRelay')

  const overDevices = user.max_devices !== null && user.active_devices > user.max_devices
  const atDevices = !overDevices && user.max_devices !== null && user.active_devices === user.max_devices
  const overConns = user.max_connections !== null && user.active_connections > user.max_connections
  const nearConns =
    !overConns &&
    user.max_connections !== null &&
    user.active_connections >= Math.ceil(user.max_connections * 0.9)
  const isActive = user.active_devices > 0 || user.active_connections > 0

  const sessionToneClass =
    overDevices || overConns
      ? 'text-destructive border-destructive/50 bg-destructive/10 hover:bg-destructive/15 font-semibold'
      : atDevices || nearConns
        ? 'text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/15 font-medium'
        : isActive
          ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/15'
          : 'text-muted-foreground border-border/60 hover:bg-muted'

  const up = user.month_uplink_bytes
  const down = user.month_downlink_bytes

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
          <UserSummaryCell
            displayName={user.display_name}
            email={user.email}
            avatarUrl={user.avatar_url}
            className="min-w-0 flex-1"
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Badge variant={user.proxy_enabled ? 'success' : 'warning'}>
            {user.proxy_enabled ? t('users.accessStates.enabled') : t('users.accessStates.pending')}
          </Badge>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label={t('common.actions')}>
                <MoreVertical className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              <DropdownMenuItem disabled={isTogglingProxy} onClick={onToggleProxy}>
                {user.proxy_enabled ? (
                  <>
                    <Ban className="size-4 text-amber-600 dark:text-amber-400" />
                    <span>{t('users.actions.disable')}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{t('users.actions.enable')}</span>
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onEdit}>
                <Pencil className="size-4" />
                <span>{t('users.actions.edit')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onKick}>
                <UserX className="size-4" />
                <span>{t('users.actions.kick')}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 className="size-4" />
                <span>{t('users.actions.delete')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-4 py-0">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1">
            <span
              className="text-muted-foreground max-w-40 truncate font-mono text-xs"
              title={user.proxy_username}
            >
              {user.proxy_username}
            </span>
            <button
              type="button"
              aria-label={t('common.copy')}
              title={t('common.copy')}
              onClick={() => {
                void navigator.clipboard.writeText(user.proxy_username)
                toast.success(t('common.copied'))
              }}
              className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5 transition-colors"
            >
              <Copy className="size-3" />
            </button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1.5 px-2 text-xs font-normal"
            disabled={isTogglingAccountType}
            title={accountTypeTooltip}
            aria-label={accountTypeTooltip}
            onClick={onToggleAccountType}
          >
            {isRelay ? (
              <ArrowLeftRight className="text-muted-foreground size-3.5" />
            ) : (
              <User className="text-muted-foreground size-3.5" />
            )}
            <span>{isRelay ? t('users.accountTypes.relay') : t('users.accountTypes.user')}</span>
          </Button>
        </div>

        <div className="bg-muted/30 grid grid-cols-2 gap-3 rounded-lg border px-3 py-2">
          <div>
            <div className="text-muted-foreground text-[11px]">{t('users.columns.grantedNodes')}</div>
            <button
              type="button"
              onClick={onEdit}
              className="text-foreground hover:text-primary mt-0.5 inline-flex cursor-pointer items-center gap-1 font-mono text-xs font-medium transition-colors"
            >
              <Server className="text-muted-foreground size-3" />
              <span>{user.granted_node_count}</span>
            </button>
          </div>

          <div>
            <div className="text-muted-foreground text-[11px]">{t('users.columns.monthTraffic')}</div>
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
        <SessionsCellButton
          devicesLabel={`${user.active_devices} / ${user.max_devices ?? '∞'}`}
          connectionsLabel={`${user.active_connections} / ${user.max_connections ?? '∞'}`}
          toneClass={sessionToneClass}
          title={t('users.sessionsDialog.title', { name: user.display_name })}
          onClick={onOpenSessions}
        />

        <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onEdit}>
          <Pencil className="size-3.5" />
          <span>{t('users.actions.edit')}</span>
        </Button>
      </CardFooter>
    </Card>
  )
}
