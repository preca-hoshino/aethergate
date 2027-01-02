import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { Ban, CalendarDays, CreditCard, Eye } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  formatBillingDate,
  formatStatMonth,
  isEstimate,
  isStatementPayable,
  statementStatus,
} from '@/lib/billing'
import { formatCurrencyAmount } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { AdminBillingStatement, BillingStatement } from '@/types/api'
import { DataTable, DataTableColumnHeader } from '@/components/data-table'
import { UserSummaryCell } from '@/components/entity-summary-cell'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { StatementStatusBadges } from './statement-status-badge'

interface StatementTableProps {
  data: BillingStatement[]
  isLoading: boolean
  onDetails: (statement: BillingStatement) => void
  onPay?: (id: string) => void
  renderSettlement?: (statement: AdminBillingStatement) => ReactNode
  onVoid?: (statement: AdminBillingStatement) => void
  toolbar?: ReactNode
}

const statuses = [
  'pending',
  'pendingPayment',
  'overdue',
  'paid',
  'live',
  'noCharge',
  'void',
  'refunded',
] as const

function hasOwner(statement: BillingStatement): statement is AdminBillingStatement {
  return 'user_id' in statement
}

function StatementOwner({ statement }: { statement: AdminBillingStatement }) {
  return (
    <UserSummaryCell
      className="min-w-0 max-w-44 flex-1 @6xl/content:max-w-56"
      displayName={statement.display_name}
      email={statement.email ?? statement.proxy_username}
      avatarUrl={statement.avatar_url}
    />
  )
}

function DueDate({ statement }: { statement: BillingStatement }) {
  const { i18n } = useTranslation()
  if (isEstimate(statement) || statement.status === 'void') return '—'
  return (
    <time
      dateTime={statement.due_at}
      className={cn('text-xs tabular-nums', statement.overdue ? 'text-destructive' : 'text-muted-foreground')}
    >
      {formatBillingDate(statement.due_at, i18n.language)}
    </time>
  )
}

function StatementTotal({ statement }: { statement: BillingStatement }) {
  return (
    <div className="text-end tabular-nums">
      <span className="font-semibold">{formatCurrencyAmount(statement.total_cost)}</span>{' '}
      <span className="text-muted-foreground font-mono text-xs">{statement.currency}</span>
    </div>
  )
}

function StatementActions({
  statement,
  onDetails,
  onPay,
  onVoid,
}: Pick<StatementTableProps, 'onDetails' | 'onPay' | 'onVoid'> & {
  statement: BillingStatement
}) {
  const { t } = useTranslation()
  const payLabel = statement.pending_payment ? t('billing.checkout.title') : t('billing.actions.pay')
  const month = formatStatMonth(statement.stat_month)
  const context = hasOwner(statement) ? `${statement.display_name} · ${month}` : month
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8"
        title={t('billing.actions.details')}
        aria-label={`${t('billing.actions.details')} · ${context}`}
        onClick={() => {
          onDetails(statement)
        }}
      >
        <Eye />
      </Button>
      {onPay && isStatementPayable(statement) && (
        <Button
          type="button"
          size="icon"
          className="size-8"
          title={payLabel}
          aria-label={`${payLabel} · ${month}`}
          onClick={() => {
            onPay(statement.id)
          }}
        >
          <CreditCard />
        </Button>
      )}
      {onVoid && hasOwner(statement) && isStatementPayable(statement) && statement.paid_cost === 0 && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-destructive size-8"
          title={t('billingAdmin.actions.void')}
          aria-label={`${t('billingAdmin.actions.void')} · ${context}`}
          onClick={() => {
            onVoid(statement)
          }}
        >
          <Ban />
        </Button>
      )}
    </div>
  )
}

export function StatementTable({
  data,
  isLoading,
  onDetails,
  onPay,
  onVoid,
  renderSettlement,
  toolbar,
}: StatementTableProps) {
  const { t } = useTranslation()
  const admin = Boolean(renderSettlement)
  const container = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    // Measure the space left by the sidebar, including when it collapses.
    const measure = () => {
      setNarrow(element.clientWidth < (admin ? 960 : 704))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [admin])
  const columns = useMemo<ColumnDef<BillingStatement>[]>(() => {
    const result: ColumnDef<BillingStatement>[] = []
    if (admin) {
      result.push({
        id: 'user',
        accessorFn: (row) =>
          hasOwner(row) ? `${row.display_name} ${row.email ?? ''} ${row.proxy_username}` : '',
        meta: { label: t('billingAdmin.columns.user') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billingAdmin.columns.user')} />
        ),
        cell: ({ row }) => hasOwner(row.original) && <StatementOwner statement={row.original} />,
      })
    }
    result.push({
      id: 'stat_month',
      accessorFn: (row) =>
        `${formatStatMonth(row.stat_month)} ${t(`billing.status.${statementStatus(row)}`)}`,
      sortingFn: (a, b) => a.original.stat_month.localeCompare(b.original.stat_month),
      meta: { label: t('billing.columns.month') },
      header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.month')} />,
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium">{formatStatMonth(row.original.stat_month)}</span>
      ),
    })
    const amounts = [
      ['traffic_cost', t('billing.columns.traffic')],
      ['fixed_fee', t('billing.columns.fixedFee')],
      ['total_cost', t('billing.columns.total')],
    ] as const
    for (const [key, label] of amounts) {
      result.push({
        accessorKey: key,
        meta: { label },
        enableGlobalFilter: false,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={label} className="justify-end [&>button]:-me-2" />
        ),
        cell: ({ row }) =>
          key === 'total_cost' ? (
            <StatementTotal statement={row.original} />
          ) : (
            <div className="text-end text-sm tabular-nums">{formatCurrencyAmount(row.original[key])}</div>
          ),
      })
    }
    result.push(
      {
        id: 'status',
        accessorFn: statementStatus,
        enableGlobalFilter: false,
        meta: { label: t('billing.columns.status') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('billing.columns.status')} />,
        filterFn: (row, id, value: string[]) => value.includes(row.getValue<string>(id)),
        cell: ({ row }) => <StatementStatusBadges statement={row.original} />,
      },
      {
        accessorKey: 'due_at',
        enableGlobalFilter: false,
        meta: { label: t('billing.columns.dueDate') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('billing.columns.dueDate')} />
        ),
        cell: ({ row }) => <DueDate statement={row.original} />,
      },
    )
    if (renderSettlement) {
      result.push({
        id: 'settlement',
        enableHiding: false,
        header: () => <div className="text-center">{t('billingAdmin.actions.markPaid')}</div>,
        cell: ({ row }) =>
          hasOwner(row.original) && (
            <div className="flex justify-center">{renderSettlement(row.original)}</div>
          ),
      })
    }
    result.push({
      id: 'actions',
      enableHiding: false,
      header: () => <div className="text-end">{t('common.actions')}</div>,
      cell: ({ row }) => (
        <StatementActions statement={row.original} onDetails={onDetails} onPay={onPay} onVoid={onVoid} />
      ),
    })
    return result
  }, [admin, onDetails, onPay, onVoid, renderSettlement, t])

  const key = admin ? 'ag-view-mode-billing-admin' : 'ag-view-mode-billing'
  return (
    <div ref={container} className="min-w-0">
      <DataTable
        columns={columns}
        data={data}
        isLoading={isLoading}
        getRowId={(row) => row.id}
        searchPlaceholder={admin ? t('billingAdmin.searchPlaceholder') : t('billing.searchPlaceholder')}
        filters={[
          {
            columnId: 'status',
            title: t('billing.columns.status'),
            options: statuses.map((status) => {
              return { value: status, label: t(`billing.status.${status}`) }
            }),
          },
        ]}
        extraToolbarActions={toolbar}
        emptyMessage={data.length ? t('table.noResults') : t('billing.empty')}
        initialPageSize={12}
        pageSizeOptions={[12, 24, 36, 48]}
        initialSorting={[{ id: 'stat_month', desc: true }]}
        defaultViewMode={narrow ? 'cards' : 'table'}
        viewModeStorageKey={narrow ? `${key}-mobile` : key}
        cardGridClassName="grid gap-3 @2xl/content:grid-cols-2 @5xl/content:grid-cols-3"
        renderCard={({ original: statement }) => (
          <Card className="min-w-0 justify-between gap-3 py-4">
            <CardHeader className="flex min-w-0 flex-row items-center justify-between gap-2 px-4">
              {hasOwner(statement) ? (
                <StatementOwner statement={statement} />
              ) : (
                <span className="font-mono text-sm font-medium">{formatStatMonth(statement.stat_month)}</span>
              )}
              <div className="flex shrink-0 items-center gap-2">
                <StatementStatusBadges statement={statement} />
                {!isStatementPayable(statement) && !(admin && statement.status === 'paid') && (
                  <StatementActions statement={statement} onDetails={onDetails} />
                )}
              </div>
            </CardHeader>
            <CardContent className="flex-1 space-y-2 px-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium">
                  {admin ? formatStatMonth(statement.stat_month) : t('billing.columns.total')}
                </span>
                <StatementTotal statement={statement} />
              </div>
              <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs tabular-nums">
                <span>
                  {t('billing.columns.traffic')} {formatCurrencyAmount(statement.traffic_cost)}
                </span>
                <span>
                  {t('billing.columns.fixedFee')} {formatCurrencyAmount(statement.fixed_fee)}
                </span>
              </div>
            </CardContent>
            {(isStatementPayable(statement) || (admin && statement.status === 'paid')) && (
              <CardFooter className="flex-wrap justify-between gap-2 border-t px-4 pt-3">
                {renderSettlement && hasOwner(statement) ? (
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium">
                    {renderSettlement(statement)}{' '}
                    {statement.status === 'paid'
                      ? t('billing.status.paid')
                      : t('billingAdmin.actions.markPaid')}
                  </label>
                ) : (
                  <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                    <CalendarDays className="size-3.5" /> {t('billing.columns.dueDate')}{' '}
                    <DueDate statement={statement} />
                  </span>
                )}
                <StatementActions statement={statement} onDetails={onDetails} onPay={onPay} onVoid={onVoid} />
              </CardFooter>
            )}
          </Card>
        )}
      />
    </div>
  )
}
