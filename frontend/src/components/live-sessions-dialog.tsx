import { type ReactNode } from 'react'
import { Activity, Laptop, UserX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatDateTime } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

export interface SessionsCellButtonProps {
  devicesLabel: string
  connectionsLabel: string
  toneClass: string
  title: string
  onClick: () => void
}

/**
 * Merged single-button trigger for devices + connections arranged side-by-side inside a status-tinted pill.
 */
export function SessionsCellButton({
  devicesLabel,
  connectionsLabel,
  toneClass,
  title,
  onClick,
}: SessionsCellButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        'inline-flex cursor-pointer items-center gap-2 rounded-md border px-2 py-0.5 font-mono text-xs whitespace-nowrap tabular-nums transition-colors',
        toneClass,
      )}
    >
      <span className="inline-flex items-center gap-1">
        <Laptop className="size-3.5 shrink-0" />
        <span>{devicesLabel}</span>
      </span>
      <span aria-hidden="true" className="h-3 w-px bg-current/25" />
      <span className="inline-flex items-center gap-1">
        <Activity className="size-3.5 shrink-0" />
        <span>{connectionsLabel}</span>
      </span>
    </button>
  )
}

export interface LiveSessionEntry {
  key: string
  primaryTitle: string
  primarySubtitle?: string
  primaryContent?: ReactNode
  clientIp: string
  connectionCount: number
  lastSeenAt: string
  canKick: boolean
  onKick: () => void
}

export interface LiveSessionsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  contextSection?: ReactNode
  isLoading: boolean
  loadingLabel: string
  emptyLabel: string
  doneLabel: string
  primaryColumnLabel: string
  clientIpLabel: string
  connectionsLabel: string
  lastSeenLabel: string
  actionsLabel: string
  kickLabel: string
  isKicking: boolean
  rows: LiveSessionEntry[]
}

/**
 * Responsive dialog displaying active client sessions as a wide table on desktop and cards on mobile.
 */
export function LiveSessionsDialog({
  open,
  onOpenChange,
  title,
  description,
  contextSection,
  isLoading,
  loadingLabel,
  emptyLabel,
  doneLabel,
  primaryColumnLabel,
  clientIpLabel,
  connectionsLabel,
  lastSeenLabel,
  actionsLabel,
  kickLabel,
  isKicking,
  rows,
}: LiveSessionsDialogProps) {
  const { i18n } = useTranslation()
  const hasKickAction = rows.some((sess) => sess.canKick)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col gap-4 p-4 sm:max-w-3xl sm:p-6 lg:max-w-4xl">
        <DialogHeader className="min-w-0 pr-10 text-left">
          <DialogTitle className="flex min-w-0 items-center gap-2 leading-snug">{title}</DialogTitle>
          <DialogDescription className="break-words">{description}</DialogDescription>
        </DialogHeader>

        {contextSection}

        {isLoading ? (
          <div className="text-muted-foreground py-8 text-center text-sm">{loadingLabel}</div>
        ) : rows.length === 0 ? (
          <div className="text-muted-foreground rounded-md border py-8 text-center text-sm">{emptyLabel}</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* Desktop / Tablet wide table */}
            <div className="hidden rounded-md border sm:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{clientIpLabel}</TableHead>
                    <TableHead>{primaryColumnLabel}</TableHead>
                    <TableHead>{connectionsLabel}</TableHead>
                    <TableHead>{lastSeenLabel}</TableHead>
                    {hasKickAction && <TableHead className="text-right">{actionsLabel}</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((sess) => (
                    <TableRow key={sess.key}>
                      <TableCell className="font-mono text-xs whitespace-nowrap">{sess.clientIp || '—'}</TableCell>
                      <TableCell>
                        {sess.primaryContent ?? (
                          <>
                            <div className="font-medium">{sess.primaryTitle}</div>
                            {sess.primarySubtitle ? (
                              <div className="text-muted-foreground font-mono text-xs">{sess.primarySubtitle}</div>
                            ) : null}
                          </>
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">{sess.connectionCount}</TableCell>
                      <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                        {formatDateTime(sess.lastSeenAt, i18n.language)}
                      </TableCell>
                      {hasKickAction && (
                        <TableCell className="text-right">
                          {sess.canKick ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-destructive hover:text-destructive h-7 px-2 text-xs"
                              disabled={isKicking}
                              onClick={sess.onKick}
                            >
                              <UserX className="size-3.5" />
                              <span>{kickLabel}</span>
                            </Button>
                          ) : null}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Mobile card list */}
            <div className="space-y-2.5 sm:hidden">
              {rows.map((sess) => (
                <div key={sess.key} className="space-y-2 rounded-md border p-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-muted-foreground text-[11px]">{clientIpLabel}</div>
                      <div className="truncate font-mono text-sm font-medium">{sess.clientIp || '—'}</div>
                    </div>
                    {sess.canKick ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive hover:text-destructive h-7 shrink-0 px-2 text-xs"
                        disabled={isKicking}
                        onClick={sess.onKick}
                      >
                        <UserX className="size-3.5" />
                        <span>{kickLabel}</span>
                      </Button>
                    ) : null}
                  </div>
                  <div className="min-w-0">
                    <div className="text-muted-foreground mb-1 text-[11px]">{primaryColumnLabel}</div>
                    {sess.primaryContent ?? (
                      <>
                        <div className="truncate text-sm font-medium">{sess.primaryTitle}</div>
                        {sess.primarySubtitle ? (
                          <div className="text-muted-foreground truncate font-mono text-xs">
                            {sess.primarySubtitle}
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                    <div>
                      <div className="text-muted-foreground text-[11px]">{connectionsLabel}</div>
                      <div className="font-mono tabular-nums">{sess.connectionCount}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground text-[11px]">{lastSeenLabel}</div>
                      <div className="text-muted-foreground">{formatDateTime(sess.lastSeenAt, i18n.language)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
          >
            {doneLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
