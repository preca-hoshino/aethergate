import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CreditCard, ReceiptText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import {
  formatBillingDate,
  formatSignedAmount,
  formatStatMonth,
  isActivePayment,
  isEstimate,
  isStatementPayable,
  providerLabel,
} from '@/lib/billing'
import { BYTES_PER_GB, formatCurrencyAmount, formatDateTime } from '@/lib/formatters'
import type {
  AdminBillingStatement,
  BillingPayment,
  BillingStatementDetail,
  BillingStatementItem,
} from '@/types/api'
import { CurrencyCode } from '@/components/currency-code'
import { UserSummaryCell } from '@/components/entity-summary-cell'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { BillingLoadError } from './billing-load-error'
import { PaymentStatusBadge, StatementStatusBadges } from './statement-status-badge'

interface StatementDetailSheetProps {
  statementId: string | null
  onOpenChange: (open: boolean) => void
  adminMode?: boolean
  owner?: AdminBillingStatement
  onPay?: (statementId: string) => void
}

function ChargeList({
  title,
  items,
  total,
}: {
  title: string
  items: BillingStatementItem[]
  total: number
}) {
  const { t, i18n } = useTranslation()
  if (!items.length && !total) return null
  const quantity = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 4 })
  return (
    <section className="space-y-2">
      <h3 className="flex items-center justify-between gap-2 text-sm font-semibold">
        {title}
        <span className="tabular-nums">
          {total < 0 ? formatSignedAmount(total) : formatCurrencyAmount(total)}
        </span>
      </h3>
      {items.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-lg border">
          {items.map((item, index) => (
            <li
              key={`${item.kind}-${item.node_id ?? index}`}
              className="flex items-center justify-between gap-4 px-3 py-2.5 text-sm"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="[overflow-wrap:anywhere]">
                  {item.node_name ||
                    (item.kind === 'adjustment' ? t('billing.detail.adjustment') : t('common.unknown'))}
                  {item.kind === 'logical_fee' && (
                    <span className="text-muted-foreground ms-1.5 text-xs">{t('nodes.types.logical')}</span>
                  )}
                </div>
                {item.kind !== 'adjustment' && (
                  <div className="text-muted-foreground text-xs tabular-nums">
                    {item.kind === 'traffic'
                      ? `${quantity.format(item.quantity / BYTES_PER_GB)} GB × ${formatCurrencyAmount(item.unit_price)}/GB`
                      : `${formatCurrencyAmount(item.unit_price)}/${t('nodes.form.perMonth')} ÷ ${t('billing.detail.payers', { count: item.quantity })}`}
                  </div>
                )}
              </div>
              <span className="shrink-0 tabular-nums">
                {item.kind === 'adjustment'
                  ? formatSignedAmount(item.amount)
                  : formatCurrencyAmount(item.amount)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function StatementDetailSheet({
  statementId,
  onOpenChange,
  adminMode = false,
  owner,
  onPay,
}: StatementDetailSheetProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['billing-statement', adminMode ? 'admin' : 'user', statementId],
    queryFn: () =>
      api.get<BillingStatementDetail>(
        `/api/v1/billing/${adminMode ? 'admin/' : ''}statements/${statementId ?? ''}`,
      ),
    enabled: statementId !== null,
    refetchInterval: (query) => (query.state.data?.statement.pending_payment ? 5000 : false),
    refetchOnWindowFocus: true,
  })
  const confirm = useMutation({
    mutationFn: (id: string) => api.post<BillingPayment>(`/api/v1/billing/admin/payments/${id}/confirm`),
    onSuccess: () => {
      toast.success(t('billingAdmin.markPaidSuccess'))
    },
    onError: (error) => {
      toast.error(error.message)
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing-statement'] }),
        queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] }),
        queryClient.invalidateQueries({ queryKey: ['billing-statements'] }),
      ])
    },
  })
  const statement = data?.statement
  const items = data?.items ?? []
  const adjustments = items.filter((item) => item.kind === 'adjustment')
  const payments = data?.payments ?? []
  const payable = statement && isStatementPayable(statement)

  return (
    <Sheet open={statementId !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="gap-2 border-b p-5 pe-12">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <ReceiptText className="size-4" />
            {t('billing.detail.title', { month: statement ? formatStatMonth(statement.stat_month) : '' })}
            {statement && <StatementStatusBadges statement={statement} />}
          </SheetTitle>
          <SheetDescription className="text-xs tabular-nums">
            {statement &&
              !isEstimate(statement) &&
              statement.status !== 'void' &&
              t('billing.detail.description', {
                issued: formatBillingDate(statement.issued_at, i18n.language),
                due: formatBillingDate(statement.due_at, i18n.language),
              })}
          </SheetDescription>
          {owner && (
            <UserSummaryCell
              displayName={owner.display_name}
              email={owner.email ?? owner.proxy_username}
              avatarUrl={owner.avatar_url}
            />
          )}
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {isLoading && (
            <>
              <Skeleton className="h-24" />
              <Skeleton className="h-40" />
            </>
          )}
          {isError && (
            <BillingLoadError
              retry={() => {
                void refetch()
              }}
            />
          )}
          {statement && (
            <>
              <div className="bg-muted/35 rounded-lg border p-4">
                <div className="space-y-1">
                  <div className="text-muted-foreground text-xs">
                    {isEstimate(statement) ? t('billing.kpi.currentMonth') : t('billing.columns.total')}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-2xl font-semibold tabular-nums">
                      {formatCurrencyAmount(statement.total_cost)}
                    </span>
                    <CurrencyCode currency={statement.currency} className="text-muted-foreground text-xs" />
                  </div>
                </div>
              </div>
              <ChargeList
                title={t('billing.columns.traffic')}
                total={statement.traffic_cost}
                items={items.filter((item) => item.kind === 'traffic')}
              />
              <ChargeList
                title={t('billing.detail.fixedSection')}
                total={statement.fixed_fee}
                items={items.filter((item) => item.kind === 'machine_fee' || item.kind === 'logical_fee')}
              />
              {adjustments.length > 0 && (
                <ChargeList
                  title={t('billing.detail.adjustment')}
                  items={adjustments}
                  total={adjustments.reduce((sum, item) => sum + item.amount, 0)}
                />
              )}
              {payments.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">{t('billing.detail.paymentsTitle')}</h3>
                  <ul className="divide-y rounded-lg border">
                    {payments.map((payment) => {
                      const active = isActivePayment(payment)
                      const expired =
                        !active && (payment.status === 'pending' || payment.status === 'created')
                      return (
                        <li key={payment.id} className="space-y-1.5 px-3 py-3 text-xs">
                          <div className="flex flex-wrap items-center gap-2 font-medium">
                            <span>{providerLabel(payment.provider, t)}</span>
                            <PaymentStatusBadge
                              status={expired ? 'expired' : payment.status}
                              provider={payment.provider}
                            />
                            <span className="ms-auto text-sm tabular-nums">
                              {formatCurrencyAmount(payment.amount)} {payment.currency}
                            </span>
                            {adminMode &&
                              payable &&
                              active &&
                              payment.provider === 'manual' &&
                              payment.amount === statement.amount_due && (
                                <Button
                                  size="icon"
                                  variant="outline"
                                  className="size-8"
                                  title={t('billing.actions.confirmPayment')}
                                  aria-label={t('billing.actions.confirmPayment')}
                                  disabled={confirm.isPending || isError}
                                  onClick={() => {
                                    confirm.mutate(payment.id)
                                  }}
                                >
                                  <Check />
                                </Button>
                              )}
                          </div>
                          <div className="text-muted-foreground flex flex-wrap justify-between gap-x-2 gap-y-1">
                            <span className="font-mono text-[11px] [overflow-wrap:anywhere]">
                              {payment.out_trade_no}
                            </span>
                            <span className="tabular-nums">
                              {formatDateTime(payment.paid_at ?? payment.created_at, i18n.language)}
                            </span>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
        {statement && payable && !adminMode && onPay && (
          <SheetFooter className="border-t px-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button
              onClick={() => {
                onOpenChange(false)
                onPay(statement.id)
              }}
              disabled={isError}
            >
              <CreditCard />{' '}
              {statement.pending_payment ? t('billing.checkout.title') : t('billing.actions.pay')}
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
