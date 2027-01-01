import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, CreditCard, ReceiptText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatSignedAmount, formatStatMonth, isStatementPayable, providerLabel } from '@/lib/billing'
import { formatBytes, formatCurrencyAmount, formatDateTime } from '@/lib/formatters'
import type { BillingPayment, BillingStatementDetail } from '@/types/api'
import { PaymentStatusBadge, StatementStatusBadges } from '@/components/billing/statement-status-badge'
import { Badge } from '@/components/ui/badge'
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

interface StatementDetailSheetProps {
  statementId: string | null
  onOpenChange: (open: boolean) => void
  adminMode?: boolean
}

/**
 * Right-side drawer showing a statement's itemized charges, payment history, and pay shortcut.
 */
export function StatementDetailSheet({
  statementId,
  onOpenChange,
  adminMode = false,
}: StatementDetailSheetProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const enabled = statementId !== null
  const endpoint = adminMode
    ? `/api/v1/billing/admin/statements/${statementId ?? ''}`
    : `/api/v1/billing/statements/${statementId ?? ''}`

  const { data: detail, isLoading } = useQuery({
    queryKey: ['billing-statement', adminMode ? 'admin' : 'user', statementId],
    queryFn: () => api.get<BillingStatementDetail>(endpoint),
    enabled,
    refetchInterval: enabled ? 5000 : false,
    refetchIntervalInBackground: false,
  })

  const confirmPaymentMutation = useMutation({
    mutationFn: (paymentId: string) =>
      api.post<BillingPayment>(`/api/v1/billing/admin/payments/${paymentId}/confirm`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.confirmPaymentSuccess'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const statement = detail?.statement
  const items = detail?.items ?? []
  const payments = detail?.payments ?? []
  const trafficItems = items.filter((item) => item.kind === 'traffic')
  const fixedItems = items.filter((item) => item.kind !== 'traffic')
  const currency = statement?.currency ?? 'CNY'

  return (
    <Sheet open={statementId !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl">
        <SheetHeader className="border-b p-5 pe-12">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <ReceiptText className="size-4 shrink-0" />
            <span>{t('billing.detail.title', { month: statement ? formatStatMonth(statement.stat_month) : '—' })}</span>
            {statement && <StatementStatusBadges statement={statement} />}
          </SheetTitle>
          <SheetDescription>
            {statement
              ? t('billing.detail.description', {
                  issued: formatDateTime(statement.issued_at, i18n.language),
                  due: formatDateTime(statement.due_at, i18n.language),
                })
              : ''}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 p-5">
          {isLoading && (
            <div className="space-y-3">
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-32 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
            </div>
          )}

          {detail && statement && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="bg-muted/30 rounded-lg border px-3 py-2.5">
                  <div className="text-muted-foreground text-[11px]">{t('billing.detail.trafficTotal')}</div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                    {formatCurrencyAmount(statement.traffic_cost)}
                  </div>
                </div>
                <div className="bg-muted/30 rounded-lg border px-3 py-2.5">
                  <div className="text-muted-foreground text-[11px]">{t('billing.detail.fixedTotal')}</div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                    {formatCurrencyAmount(statement.fixed_fee)}
                  </div>
                </div>
                <div className="bg-muted/30 rounded-lg border px-3 py-2.5">
                  <div className="text-muted-foreground text-[11px]">{t('billing.detail.total')}</div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                    {formatCurrencyAmount(statement.total_cost)}{' '}
                    <span className="text-muted-foreground text-[11px] font-normal">{currency}</span>
                  </div>
                </div>
                <div className="bg-muted/30 rounded-lg border px-3 py-2.5">
                  <div className="text-muted-foreground text-[11px]">{t('billing.detail.paid')}</div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                    {formatCurrencyAmount(statement.paid_cost)}
                  </div>
                </div>
              </div>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{t('billing.detail.trafficSection')}</h3>
                {trafficItems.length === 0 ? (
                  <div className="text-muted-foreground rounded-lg border py-4 text-center text-xs">
                    {t('billing.detail.emptyItems')}
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-8 px-3 text-xs">{t('billing.detail.node')}</TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">{t('billing.detail.traffic')}</TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">{t('billing.detail.unitPrice')}</TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">{t('billing.detail.amount')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {trafficItems.map((item, idx) => (
                          <TableRow key={`${item.node_id ?? item.node_name}-${idx}`}>
                            <TableCell className="px-3 py-2 text-xs">{item.node_name}</TableCell>
                            <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                              {formatBytes(item.quantity)}
                            </TableCell>
                            <TableCell className="text-muted-foreground px-3 py-2 text-right font-mono text-xs tabular-nums">
                              {formatCurrencyAmount(item.unit_price)} {currency}/GB
                            </TableCell>
                            <TableCell className="px-3 py-2 text-right font-mono text-xs font-medium tabular-nums">
                              {formatCurrencyAmount(item.amount)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{t('billing.detail.fixedSection')}</h3>
                {fixedItems.length === 0 ? (
                  <div className="text-muted-foreground rounded-lg border py-4 text-center text-xs">
                    {t('billing.detail.emptyItems')}
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-8 px-3 text-xs">{t('billing.detail.node')}</TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">
                            {t('billing.detail.payerCount')}
                          </TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">
                            {t('billing.detail.monthlyFee')}
                          </TableHead>
                          <TableHead className="h-8 px-3 text-right text-xs">{t('billing.detail.amount')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {fixedItems.map((item, idx) => (
                          <TableRow key={`${item.node_id ?? item.node_name}-${idx}`}>
                            <TableCell className="px-3 py-2 text-xs">
                              <span>{item.node_name}</span>
                              {item.kind === 'logical_fee' && (
                                <span className="text-muted-foreground ms-1.5 text-[11px]">
                                  ({t('nodes.types.logical')})
                                </span>
                              )}
                              {item.kind === 'adjustment' && (
                                <Badge variant="outline" className="ms-1.5 h-4 px-1.5 text-[10px]">
                                  {t('billing.detail.adjustment')}
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                              {item.kind === 'adjustment' ? '—' : item.quantity}
                            </TableCell>
                            <TableCell className="text-muted-foreground px-3 py-2 text-right font-mono text-xs tabular-nums">
                              {item.kind === 'adjustment'
                                ? '—'
                                : `${formatCurrencyAmount(item.unit_price)} ${currency}/${t('nodes.form.perMonth')}`}
                            </TableCell>
                            <TableCell className="px-3 py-2 text-right font-mono text-xs font-medium tabular-nums">
                              {item.kind === 'adjustment'
                                ? formatSignedAmount(item.amount)
                                : formatCurrencyAmount(item.amount)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{t('billing.detail.paymentsTitle')}</h3>
                {payments.length === 0 ? (
                  <div className="text-muted-foreground rounded-lg border py-4 text-center text-xs">
                    {t('billing.detail.paymentsEmpty')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {payments.map((payment) => (
                      <div
                        key={payment.id}
                        className="bg-muted/25 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-medium">{providerLabel(payment.provider, t)}</span>
                            <PaymentStatusBadge status={payment.status} />
                          </div>
                          <div className="text-muted-foreground font-mono text-[11px]">{payment.out_trade_no}</div>
                          <div className="text-muted-foreground text-[11px]">
                            {payment.paid_at
                              ? t('billing.detail.paidAt') + ': ' + formatDateTime(payment.paid_at, i18n.language)
                              : t('billing.detail.createdAt') + ': ' + formatDateTime(payment.created_at, i18n.language)}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs font-medium tabular-nums">
                            {formatCurrencyAmount(payment.amount)} {payment.currency}
                          </span>
                          {adminMode && payment.provider === 'manual' && payment.status === 'pending' && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-xs"
                              disabled={confirmPaymentMutation.isPending}
                              onClick={() => {
                                confirmPaymentMutation.mutate(payment.id)
                              }}
                            >
                              {t('billing.actions.confirmPayment')}
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        <SheetFooter className="flex-row items-center justify-between gap-2 border-t p-4 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
          >
            {t('common.close')}
          </Button>
          {statement && isStatementPayable(statement) && (
            <Button asChild>
              <Link to="/billing/$statementId/pay" params={{ statementId: statement.id }}>
                <CreditCard className="size-4" />
                <span>{t('billing.actions.pay')}</span>
                <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
