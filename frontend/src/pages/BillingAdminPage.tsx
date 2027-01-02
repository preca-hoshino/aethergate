import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import {
  Ban,
  CheckCircle2,
  Eye,
  MoreVertical,
  RefreshCw,
  X,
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

function buildMonthOptions(): string[] {
  const now = new Date()
  const months: string[] = []
  for (let i = 0; i < 12; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return months
}

export function BillingAdminPage() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const search = useSearch({ from: '/admin/billing' })
  const userFilter = search.userId
  const [monthFilter, setMonthFilter] = useState<string>('all')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [payTarget, setPayTarget] = useState<AdminBillingStatement | null>(null)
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

  const markPaidMutation = useMutation({
    mutationFn: (id: string) =>
      api.post(`/api/v1/billing/admin/statements/${id}/payments`, {}),
    onSuccess: () => {
      setPayTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.markPaid.successToast'))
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
          const canPay = statement.status !== 'void' && statement.total_cost > statement.paid_cost
          const canVoid = statement.status !== 'void' && statement.paid_cost <= 0
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                    <MoreVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem
                    onClick={() => {
                      setDetailId(statement.id)
                    }}
                  >
                    <Eye className="size-4" />
                    <span>{t('billingAdmin.actions.details')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canPay}
                    onClick={() => {
                      setPayTarget(statement)
                    }}
                  >
                    <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                    <span>{t('billingAdmin.actions.markPaid')}</span>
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

  const payOutstanding = payTarget ? Math.max(0, payTarget.total_cost - payTarget.paid_cost) : 0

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
            size="icon"
            title={t('billing.refresh')}
            aria-label={t('billing.refresh')}
            disabled={isFetching}
            onClick={() => {
              void refetch()
            }}
          >
            <RefreshCw className={isFetching ? 'size-4 animate-spin' : 'size-4'} />
          </Button>
        </div>
      </div>

      {userFilter && (
        <div className="bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
          <span className="font-mono text-xs">{statements[0]?.display_name ?? userFilter}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6"
            title={t('table.clearFilters')}
            aria-label={t('table.clearFilters')}
            onClick={() => {
              void navigate({ to: '/admin/billing', search: {} })
            }}
          >
            <X className="size-3.5" />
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

      <ConfirmDialog
        open={payTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPayTarget(null)
        }}
        title={t('billingAdmin.markPaid.title')}
        desc={
          payTarget
            ? t('billingAdmin.markPaid.desc', {
                name: payTarget.display_name,
                month: formatStatMonth(payTarget.stat_month),
                outstanding: formatCurrencyAmount(payOutstanding),
              })
            : ''
        }
        confirmText={t('billingAdmin.markPaid.confirmBtn')}
        isLoading={markPaidMutation.isPending}
        handleConfirm={() => {
          if (payTarget) {
            markPaidMutation.mutate(payTarget.id)
          }
        }}
      />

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
