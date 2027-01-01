import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { CalendarRange, CheckCircle2, Coins, RefreshCw, Wallet } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api-client'
import { formatStatMonth, isStatementPayable } from '@/lib/billing'
import { formatCurrencyAmount, formatDateTime } from '@/lib/formatters'
import type { BillingList, BillingStatement } from '@/types/api'
import { StatementDetailSheet } from '@/components/billing/statement-detail-sheet'
import { StatementStatusBadges } from '@/components/billing/statement-status-badge'
import { CurrencyCode } from '@/components/currency-code'
import { DataTable, DataTableColumnHeader, type DataTableFilterConfig } from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

export function BillingPage() {
  const { t, i18n } = useTranslation()
  const [detailId, setDetailId] = useState<string | null>(null)

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['billing-statements'],
    queryFn: () => api.get<BillingList>('/api/v1/billing/statements'),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })

  const statements = data?.statements ?? []
  const currentStatement = statements.find((statement) => statement.is_live)
  const unpaidCount = statements.filter(
    (statement) => statement.status === 'pending' || statement.status === 'partial',
  ).length
  const currency = data?.currency ?? 'CNY'

  const columns = useMemo<ColumnDef<BillingStatement>[]>(
    () => [
      {
        accessorKey: 'stat_month',
        meta: { label: t('billing.columns.month') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.month')} />,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-medium">{formatStatMonth(row.original.stat_month)}</span>
            {row.original.is_live && (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                {t('billing.status.live')}
              </Badge>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'traffic_cost',
        meta: { label: t('billing.columns.traffic') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.traffic')} />,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums">{formatCurrencyAmount(row.original.traffic_cost)}</span>
        ),
      },
      {
        accessorKey: 'fixed_fee',
        meta: { label: t('billing.columns.fixedFee') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.fixedFee')} />,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums">{formatCurrencyAmount(row.original.fixed_fee)}</span>
        ),
      },
      {
        accessorKey: 'total_cost',
        meta: { label: t('billing.columns.total') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.total')} />,
        cell: ({ row }) => (
          <span className="font-mono text-xs font-semibold tabular-nums">
            {formatCurrencyAmount(row.original.total_cost)}{' '}
            <span className="text-muted-foreground text-[11px] font-normal">{row.original.currency}</span>
          </span>
        ),
      },
      {
        id: 'status',
        accessorFn: (row) => row.status,
        meta: { label: t('billing.columns.status') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.status')} />,
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        cell: ({ row }) => <StatementStatusBadges statement={row.original} />,
      },
      {
        accessorKey: 'due_at',
        meta: { label: t('billing.columns.dueDate') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.dueDate')} />,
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
          const payable = isStatementPayable(statement)
          return (
            <div className="flex justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  setDetailId(statement.id)
                }}
              >
                {t('billing.actions.details')}
              </Button>
              {payable && (
                <Button asChild size="sm" className="h-7 px-2.5 text-xs">
                  <Link to="/billing/$statementId/pay" params={{ statementId: statement.id }}>
                    {t('billing.actions.pay')}
                  </Link>
                </Button>
              )}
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
        title: t('billing.columns.status'),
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

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-56" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('billing.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('billing.subtitle')}</p>
        </div>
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
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('billing.kpi.outstanding')}</CardTitle>
            <Wallet className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums">
                {formatCurrencyAmount(data?.outstanding_total ?? 0)}
              </span>
              <CurrencyCode currency={currency} className="text-muted-foreground text-xs font-medium" />
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              {t('billing.kpi.unpaidCount', { count: unpaidCount })}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('billing.kpi.paid')}</CardTitle>
            <CheckCircle2 className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums">
                {formatCurrencyAmount(data?.paid_total ?? 0)}
              </span>
              <CurrencyCode currency={currency} className="text-muted-foreground text-xs font-medium" />
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              {t('billing.kpi.monthsCount', { count: statements.length })}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('billing.kpi.currentMonth')}</CardTitle>
            <Coins className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums">
                {formatCurrencyAmount(currentStatement?.total_cost ?? 0)}
              </span>
              <CurrencyCode currency={currency} className="text-muted-foreground text-xs font-medium" />
            </div>
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {t('billing.kpi.currentMonthHint', {
                traffic: formatCurrencyAmount(currentStatement?.traffic_cost ?? 0),
                rent: formatCurrencyAmount(currentStatement?.fixed_fee ?? 0),
              })}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium">{t('billing.kpi.months')}</CardTitle>
            <CalendarRange className="text-muted-foreground size-4" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{statements.length}</div>
            <p className="text-muted-foreground mt-1 text-xs">
              {t('billing.kpi.registrationSince', {
                month: data?.registration_month ? formatStatMonth(data.registration_month) : '—',
              })}
            </p>
          </CardContent>
        </Card>
      </div>

      <DataTable
        columns={columns}
        data={statements}
        isLoading={isLoading}
        searchPlaceholder={t('billing.searchPlaceholder')}
        filters={filters}
        emptyMessage={t('billing.empty')}
        initialPageSize={12}
        pageSizeOptions={[12, 24, 36]}
        initialSorting={[{ id: 'stat_month', desc: true }]}
        defaultViewMode="table"
        viewModeStorageKey="ag-view-mode-billing"
        cardGridClassName="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
        renderCard={(row) => {
          const statement = row.original
          const payable = isStatementPayable(statement)
          return (
            <Card className="flex flex-col justify-between gap-3 py-4">
              <CardHeader className="flex flex-row items-center justify-between gap-2 px-4 pb-0">
                <span className="font-mono text-sm font-semibold">{formatStatMonth(statement.stat_month)}</span>
                <StatementStatusBadges statement={statement} />
              </CardHeader>
              <CardContent className="space-y-2 px-4 py-0 text-xs">
                <div className="bg-muted/30 space-y-2 rounded-lg border px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('billing.columns.traffic')}</span>
                    <span className="font-mono tabular-nums">{formatCurrencyAmount(statement.traffic_cost)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('billing.columns.fixedFee')}</span>
                    <span className="font-mono tabular-nums">{formatCurrencyAmount(statement.fixed_fee)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t pt-2">
                    <span className="font-medium">{t('billing.columns.total')}</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {formatCurrencyAmount(statement.total_cost)} {statement.currency}
                    </span>
                  </div>
                </div>
                <div className="text-muted-foreground flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span>{t('billing.columns.dueDate')}</span>
                  <span className="tabular-nums">{formatDateTime(statement.due_at, i18n.language)}</span>
                </div>
              </CardContent>
              <CardFooter className="flex items-center justify-end gap-2 border-t px-4 pt-3 pb-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => {
                    setDetailId(statement.id)
                  }}
                >
                  {t('billing.actions.details')}
                </Button>
                {payable && (
                  <Button asChild size="sm" className="h-8">
                    <Link to="/billing/$statementId/pay" params={{ statementId: statement.id }}>
                      {t('billing.actions.pay')}
                    </Link>
                  </Button>
                )}
              </CardFooter>
            </Card>
          )
        }}
      />

      <StatementDetailSheet
        statementId={detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null)
        }}
      />
    </div>
  )
}
