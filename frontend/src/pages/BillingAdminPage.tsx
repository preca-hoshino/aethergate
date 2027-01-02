import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import {
  Ban,
  CalendarCog,
  CircleDollarSign,
  Eye,
  MoreVertical,
  Pencil,
  RefreshCw,
} from 'lucide-react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatStatMonth } from '@/lib/billing'
import { formatCurrencyAmount, formatDateTime } from '@/lib/formatters'
import type { AdminBillingStatement } from '@/types/api'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatementDetailSheet } from '@/components/billing/statement-detail-sheet'
import { StatementStatusBadges } from '@/components/billing/statement-status-badge'
import { DataTable, DataTableColumnHeader, type DataTableFilterConfig } from '@/components/data-table'
import { UserSummaryCell } from '@/components/entity-summary-cell'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

function buildMonthOptions(): string[] {
  const now = new Date()
  const months: string[] = []
  for (let i = 0; i < 12; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return months
}

function previousMonthLabel(): string {
  const now = new Date()
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function BillingAdminPage() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const search = useSearch({ from: '/admin/billing' })
  const userFilter = search.userId
  const [monthFilter, setMonthFilter] = useState<string>('all')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [recordTarget, setRecordTarget] = useState<AdminBillingStatement | null>(null)
  const [recordAmount, setRecordAmount] = useState('')
  const [recordNote, setRecordNote] = useState('')
  const [adjustTarget, setAdjustTarget] = useState<AdminBillingStatement | null>(null)
  const [adjustAmount, setAdjustAmount] = useState('')
  const [adjustNote, setAdjustNote] = useState('')
  const [voidTarget, setVoidTarget] = useState<AdminBillingStatement | null>(null)

  const monthOptions = useMemo(() => buildMonthOptions(), [])

  const { data: statements = [], isLoading, isFetching, refetch } = useQuery({
    queryKey: ['billing-admin-statements', monthFilter, userFilter ?? ''],
    queryFn: () => {
      const params = new URLSearchParams()
      if (monthFilter !== 'all') params.set('month', monthFilter)
      if (userFilter) params.set('user_id', userFilter)
      const qs = params.toString()
      return api.get<AdminBillingStatement[]>(
        qs ? `/api/v1/billing/admin/statements?${qs}` : '/api/v1/billing/admin/statements',
      )
    },
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  })

  const issueMonth = monthFilter === 'all' ? previousMonthLabel() : monthFilter

  const issueMutation = useMutation({
    mutationFn: (month: string) =>
      api.post<{ month: string; processed: number }>('/api/v1/billing/admin/statements/issue', {
        month,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      toast.success(t('billingAdmin.generateSuccess', { count: res.processed, month: res.month.slice(0, 7) }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const recordMutation = useMutation({
    mutationFn: (payload: { id: string; amount: number; note: string }) =>
      api.post(`/api/v1/billing/admin/statements/${payload.id}/payments`, {
        amount: payload.amount,
        note: payload.note.trim() || undefined,
      }),
    onSuccess: () => {
      setRecordTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.recordDialog.successToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const adjustMutation = useMutation({
    mutationFn: (payload: { id: string; total: number; note: string }) =>
      api.post(`/api/v1/billing/admin/statements/${payload.id}/adjust`, {
        total: payload.total,
        note: payload.note.trim() || undefined,
      }),
    onSuccess: () => {
      setAdjustTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.adjustDialog.successToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const voidMutation = useMutation({
    mutationFn: (id: string) =>
      api.post(`/api/v1/billing/admin/statements/${id}/void`, {}),
    onSuccess: () => {
      setVoidTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.voidConfirm.successToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const openRecordDialog = (statement: AdminBillingStatement) => {
    const outstanding = Math.max(0, statement.total_cost - statement.paid_cost)
    setRecordAmount(outstanding.toFixed(2))
    setRecordNote('')
    setRecordTarget(statement)
  }

  const openAdjustDialog = (statement: AdminBillingStatement) => {
    setAdjustAmount(statement.total_cost.toFixed(2))
    setAdjustNote('')
    setAdjustTarget(statement)
  }

  const columns = useMemo<ColumnDef<AdminBillingStatement>[]>(
    () => [
      {
        id: 'user',
        accessorFn: (row) => `${row.display_name} ${row.email ?? ''} ${row.proxy_username}`,
        meta: { label: t('billingAdmin.columns.user') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.user')} />
        ),
        cell: ({ row }) => (
          <UserSummaryCell
            displayName={row.original.display_name}
            email={row.original.email}
            avatarUrl={row.original.avatar_url}
          />
        ),
      },
      {
        accessorKey: 'stat_month',
        meta: { label: t('billingAdmin.columns.month') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.month')} />
        ),
        cell: ({ row }) => (
          <span className="font-mono text-xs font-medium">{formatStatMonth(row.original.stat_month)}</span>
        ),
      },
      {
        accessorKey: 'traffic_cost',
        meta: { label: t('billingAdmin.columns.traffic') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.traffic')} />
        ),
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums">
            {formatCurrencyAmount(row.original.traffic_cost)}
          </span>
        ),
      },
      {
        accessorKey: 'fixed_fee',
        meta: { label: t('billingAdmin.columns.fixedFee') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.fixedFee')} />
        ),
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums">{formatCurrencyAmount(row.original.fixed_fee)}</span>
        ),
      },
      {
        accessorKey: 'total_cost',
        meta: { label: t('billingAdmin.columns.total') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.total')} />
        ),
        cell: ({ row }) => (
          <span className="font-mono text-xs font-semibold tabular-nums">
            {formatCurrencyAmount(row.original.total_cost)}{' '}
            <span className="text-muted-foreground text-[11px] font-normal">{row.original.currency}</span>
          </span>
        ),
      },
      {
        accessorKey: 'paid_cost',
        meta: { label: t('billingAdmin.columns.paid') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.paid')} />
        ),
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums">{formatCurrencyAmount(row.original.paid_cost)}</span>
        ),
      },
      {
        id: 'status',
        accessorFn: (row) => row.status,
        meta: { label: t('billingAdmin.columns.status') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.status')} />
        ),
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        cell: ({ row }) => <StatementStatusBadges statement={row.original} />,
      },
      {
        accessorKey: 'due_at',
        meta: { label: t('billingAdmin.columns.dueDate') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.dueDate')} />
        ),
        cell: ({ row }) => (
          <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
            {formatDateTime(row.original.due_at, i18n.language)}
          </span>
        ),
      },
      {
        id: 'actions',
        enableSorting: false,
        enableHiding: false,
        header: () => <div className="text-right">{t('common.actions')}</div>,
        cell: ({ row }) => {
          const statement = row.original
          const canRecord = statement.status !== 'void' && statement.total_cost > statement.paid_cost
          const canVoid = statement.status !== 'void' && statement.paid_cost <= 0
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                    <MoreVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem
                    onClick={() => {
                      setDetailId(statement.id)
                    }}
                  >
                    <Eye className="size-4" />
                    <span>{t('billingAdmin.actions.details')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canRecord}
                    onClick={() => {
                      openRecordDialog(statement)
                    }}
                  >
                    <CircleDollarSign className="size-4" />
                    <span>{t('billingAdmin.actions.recordPayment')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={statement.status === 'void'}
                    onClick={() => {
                      openAdjustDialog(statement)
                    }}
                  >
                    <Pencil className="size-4" />
                    <span>{t('billingAdmin.actions.adjust')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={!canVoid}
                    onClick={() => {
                      setVoidTarget(statement)
                    }}
                  >
                    <Ban className="size-4" />
                    <span>{t('billingAdmin.actions.void')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    [i18n.language, t],
  )

  const filters = useMemo<ReadonlyArray<DataTableFilterConfig>>(
    () => [
      {
        columnId: 'status',
        title: t('billingAdmin.columns.status'),
        options: [
          { label: t('billing.status.pending'), value: 'pending' },
          { label: t('billing.status.partial'), value: 'partial' },
          { label: t('billing.status.paid'), value: 'paid' },
          { label: t('billing.status.void'), value: 'void' },
          { label: t('billing.status.refunded'), value: 'refunded' },
        ],
      },
    ],
    [t],
  )

  const recordOutstanding = recordTarget ? Math.max(0, recordTarget.total_cost - recordTarget.paid_cost) : 0

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('billingAdmin.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('billingAdmin.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={monthFilter} onValueChange={setMonthFilter}>
            <SelectTrigger className="w-36 font-mono text-xs" aria-label={t('billingAdmin.monthFilter')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('billingAdmin.allMonths')}</SelectItem>
              {monthOptions.map((month) => (
                <SelectItem key={month} value={month} className="font-mono text-xs">
                  {month}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetching}
            onClick={() => {
              void refetch()
            }}
          >
            <RefreshCw className={isFetching ? 'size-3.5 animate-spin' : 'size-3.5'} />
            <span>{t('billing.refresh')}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={issueMutation.isPending}
            onClick={() => {
              issueMutation.mutate(issueMonth)
            }}
          >
            <CalendarCog className="size-3.5" />
            <span>{t('billingAdmin.generateBtn', { month: issueMonth })}</span>
          </Button>
        </div>
      </div>

      {userFilter && (
        <div className="bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs">
          <span className="text-muted-foreground">
            {t('billingAdmin.userFilterActive', { name: statements[0]?.display_name ?? userFilter })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              void navigate({ to: '/admin/billing', search: {} })
            }}
          >
            {t('table.clearFilters')}
          </Button>
        </div>
      )}

      <DataTable
        columns={columns}
        data={statements}
        isLoading={isLoading}
        searchPlaceholder={t('billingAdmin.searchPlaceholder')}
        filters={filters}
        emptyMessage={t('billingAdmin.empty')}
        initialPageSize={12}
        pageSizeOptions={[12, 24, 36, 48]}
        initialSorting={[{ id: 'stat_month', desc: true }]}
      />

      <StatementDetailSheet
        statementId={detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null)
        }}
        adminMode
      />

      <Dialog
        open={recordTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRecordTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('billingAdmin.recordDialog.title')}</DialogTitle>
            <DialogDescription>
              {recordTarget
                ? t('billingAdmin.recordDialog.desc', {
                    name: recordTarget.display_name,
                    month: formatStatMonth(recordTarget.stat_month),
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="bg-muted/30 flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
              <span className="text-muted-foreground">{t('billing.checkout.outstanding')}</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatCurrencyAmount(recordOutstanding)} {recordTarget?.currency ?? 'CNY'}
              </span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-record-amount">{t('billingAdmin.recordDialog.amount')}</Label>
              <Input
                id="billing-record-amount"
                type="number"
                min={0.01}
                step={0.01}
                value={recordAmount}
                onChange={(e) => {
                  setRecordAmount(e.target.value)
                }}
                className="font-mono text-xs"
              />
              <p className="text-muted-foreground text-xs">
                {t('billingAdmin.recordDialog.amountHint', {
                  outstanding: formatCurrencyAmount(recordOutstanding),
                })}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-record-note">{t('billingAdmin.recordDialog.note')}</Label>
              <Textarea
                id="billing-record-note"
                rows={3}
                value={recordNote}
                onChange={(e) => {
                  setRecordNote(e.target.value)
                }}
                placeholder={t('billingAdmin.recordDialog.notePlaceholder')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRecordTarget(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={recordMutation.isPending || !recordTarget}
              onClick={() => {
                if (!recordTarget) return
                const amount = Number(recordAmount)
                if (!Number.isFinite(amount) || amount <= 0) {
                  toast.error(t('billingAdmin.recordDialog.invalidAmount'))
                  return
                }
                recordMutation.mutate({ id: recordTarget.id, amount, note: recordNote })
              }}
            >
              {t('billingAdmin.recordDialog.confirmBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={adjustTarget !== null}
        onOpenChange={(open) => {
          if (!open) setAdjustTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('billingAdmin.adjustDialog.title')}</DialogTitle>
            <DialogDescription>
              {adjustTarget
                ? t('billingAdmin.adjustDialog.desc', {
                    name: adjustTarget.display_name,
                    month: formatStatMonth(adjustTarget.stat_month),
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="bg-muted/30 flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
              <span className="text-muted-foreground">{t('billing.detail.paid')}</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatCurrencyAmount(adjustTarget?.paid_cost ?? 0)} {adjustTarget?.currency ?? 'CNY'}
              </span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-adjust-amount">{t('billingAdmin.adjustDialog.amount')}</Label>
              <Input
                id="billing-adjust-amount"
                type="number"
                min={0}
                step={0.01}
                value={adjustAmount}
                onChange={(e) => {
                  setAdjustAmount(e.target.value)
                }}
                className="font-mono text-xs"
              />
              <p className="text-muted-foreground text-xs">
                {t('billingAdmin.adjustDialog.amountHint', {
                  paid: formatCurrencyAmount(adjustTarget?.paid_cost ?? 0),
                })}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-adjust-note">{t('billingAdmin.adjustDialog.note')}</Label>
              <Textarea
                id="billing-adjust-note"
                rows={3}
                value={adjustNote}
                onChange={(e) => {
                  setAdjustNote(e.target.value)
                }}
                placeholder={t('billingAdmin.adjustDialog.notePlaceholder')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setAdjustTarget(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={adjustMutation.isPending || !adjustTarget}
              onClick={() => {
                if (!adjustTarget) return
                const total = Number(adjustAmount)
                if (!Number.isFinite(total) || total < 0) {
                  toast.error(t('billingAdmin.adjustDialog.invalidAmount'))
                  return
                }
                adjustMutation.mutate({ id: adjustTarget.id, total, note: adjustNote })
              }}
            >
              {t('billingAdmin.adjustDialog.confirmBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={voidTarget !== null}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null)
        }}
        title={t('billingAdmin.voidConfirm.title', {
          name: voidTarget?.display_name ?? '',
          month: voidTarget ? formatStatMonth(voidTarget.stat_month) : '',
        })}
        desc={t('billingAdmin.voidConfirm.desc')}
        confirmText={t('billingAdmin.voidConfirm.confirmBtn')}
        destructive
        isLoading={voidMutation.isPending}
        handleConfirm={() => {
          if (voidTarget) {
            voidMutation.mutate(voidTarget.id)
          }
        }}
      />
    </div>
  )
}
