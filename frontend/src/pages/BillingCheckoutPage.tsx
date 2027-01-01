import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatSignedAmount, formatStatMonth, isStatementPayable, providerLabel } from '@/lib/billing'
import { formatBytes, formatCurrencyAmount, formatDateTime } from '@/lib/formatters'
import type {
  BillingCheckoutResponse,
  BillingPayment,
  BillingPaymentMethods,
  BillingStatementDetail,
  BillingStatementItem,
} from '@/types/api'
import { PaymentStatusBadge, StatementStatusBadges } from '@/components/billing/statement-status-badge'
import { CurrencyCode } from '@/components/currency-code'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

type CheckoutView =
  | { kind: 'none' }
  | { kind: 'manual'; payment: BillingPayment; instructions: string }
  | { kind: 'redirect'; payment: BillingPayment; checkoutUrl: string }

const EMPTY_ITEMS: BillingStatementItem[] = []
const EMPTY_PAYMENTS: BillingPayment[] = []

export function BillingCheckoutPage() {
  const { t, i18n } = useTranslation()
  const { statementId } = useParams({ from: '/billing/$statementId/pay' })
  const queryClient = useQueryClient()
  const [checkout, setCheckout] = useState<CheckoutView>({ kind: 'none' })
  const [pollingTradeNo, setPollingTradeNo] = useState<string | null>(null)
  const [hidePending, setHidePending] = useState(false)
  const settledRef = useRef(false)

  const { data: detail, isLoading, refetch } = useQuery({
    queryKey: ['billing-statement', 'user', statementId],
    queryFn: () => api.get<BillingStatementDetail>(`/api/v1/billing/statements/${statementId}`),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  })

  const { data: methods } = useQuery({
    queryKey: ['billing-payment-methods'],
    queryFn: () => api.get<BillingPaymentMethods>('/api/v1/billing/payment-methods'),
  })

  const checkoutMutation = useMutation({
    mutationFn: (provider: string) =>
      api.post<BillingCheckoutResponse>(`/api/v1/billing/statements/${statementId}/checkout`, {
        provider,
      }),
    onSuccess: (res) => {
      settledRef.current = false
      setHidePending(false)
      setPollingTradeNo(res.payment.out_trade_no)
      if (res.mode === 'redirect' && res.checkout_url) {
        setCheckout({ kind: 'redirect', payment: res.payment, checkoutUrl: res.checkout_url })
        toast.success(t('billing.checkout.redirecting'))
      } else {
        setCheckout({
          kind: 'manual',
          payment: res.payment,
          instructions: res.instructions ?? methods?.manual_instructions ?? '',
        })
        toast.success(t('billing.checkout.manualCreated'))
      }
      void queryClient.invalidateQueries({ queryKey: ['billing-statement', 'user', statementId] })
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const statement = detail?.statement
  const items = detail?.items ?? EMPTY_ITEMS
  const payments = detail?.payments ?? EMPTY_PAYMENTS
  const payable = statement ? isStatementPayable(statement) : false
  const trafficItems = items.filter((item) => item.kind === 'traffic')
  const fixedItems = items.filter((item) => item.kind !== 'traffic')
  const currency = statement?.currency ?? 'CNY'
  const pendingPayment = hidePending
    ? undefined
    : payments.find(
        (payment) =>
          (payment.status === 'created' || payment.status === 'pending') &&
          new Date(payment.expires_at).getTime() > Date.now(),
      )
  const pollTarget = pollingTradeNo ?? pendingPayment?.out_trade_no ?? null

  const { data: polledPayment } = useQuery({
    queryKey: ['billing-payment', pollTarget],
    queryFn: () => api.get<BillingPayment>(`/api/v1/billing/payments/${pollTarget ?? ''}`),
    enabled: pollTarget !== null && !settledRef.current,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    const shouldRefreshOnFocus = () => {
      void refetch()
      if (pollTarget) {
        void queryClient.invalidateQueries({ queryKey: ['billing-payment', pollTarget] })
      }
    }
    window.addEventListener('focus', shouldRefreshOnFocus)
    return () => {
      window.removeEventListener('focus', shouldRefreshOnFocus)
    }
  }, [pollTarget, queryClient, refetch])

  useEffect(() => {
    if (!polledPayment || settledRef.current) return
    if (polledPayment.status === 'succeeded') {
      settledRef.current = true
      setPollingTradeNo(null)
      toast.success(t('billing.checkout.paidToast'))
      void queryClient.invalidateQueries({ queryKey: ['billing-statement', 'user', statementId] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
    }
  }, [polledPayment, queryClient, statementId, t])

  const activePayment =
    polledPayment ?? (checkout.kind !== 'none' ? checkout.payment : pendingPayment ?? null)
  const activeView: CheckoutView = !payable
    ? { kind: 'none' }
    : checkout.kind !== 'none'
      ? checkout
      : pendingPayment
        ? pendingPayment.provider === 'manual'
          ? { kind: 'manual', payment: pendingPayment, instructions: methods?.manual_instructions ?? '' }
          : pendingPayment.checkout_url
            ? { kind: 'redirect', payment: pendingPayment, checkoutUrl: pendingPayment.checkout_url }
            : { kind: 'none' }
        : { kind: 'none' }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-44 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  if (!statement) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card>
          <CardHeader>
            <div className="bg-muted text-muted-foreground mb-2 flex size-10 items-center justify-center rounded-lg">
              <AlertCircle className="size-5" />
            </div>
            <CardTitle>{t('billing.checkout.notFoundTitle')}</CardTitle>
            <CardDescription>{t('billing.checkout.notFoundDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link to="/billing">
                <ArrowLeft className="size-4" />
                <span>{t('billing.checkout.backToBilling')}</span>
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const outstanding = Math.max(0, statement.total_cost - statement.paid_cost)

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="-ms-2.5 h-7 px-2.5 text-muted-foreground"
          >
            <Link to="/billing">
              <ArrowLeft className="size-3.5" />
              <span>{t('billing.checkout.backToBilling')}</span>
            </Link>
          </Button>
          <h1 className="text-2xl font-bold tracking-tight">
            {t('billing.checkout.title', { month: formatStatMonth(statement.stat_month) })}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t('billing.checkout.subtitle', {
              due: formatDateTime(statement.due_at, i18n.language),
            })}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void refetch()
          }}
        >
          <RefreshCw className="size-3.5" />
          <span>{t('billing.refresh')}</span>
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <span>{t('billing.checkout.amountTitle')}</span>
            <StatementStatusBadges statement={statement} />
          </CardTitle>
          <CardDescription>{t('billing.checkout.amountDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-bold tabular-nums">{formatCurrencyAmount(outstanding)}</span>
              <CurrencyCode currency={currency} className="text-muted-foreground text-sm font-medium" />
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums">
              <span>
                {t('billing.columns.traffic')}: {formatCurrencyAmount(statement.traffic_cost)}
              </span>
              <span>
                {t('billing.columns.fixedFee')}: {formatCurrencyAmount(statement.fixed_fee)}
              </span>
              {statement.paid_cost > 0 && (
                <span>
                  {t('billing.detail.paid')}: {formatCurrencyAmount(statement.paid_cost)}
                </span>
              )}
            </div>
          </div>

          {statement.status === 'paid' && (
            <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>{t('billing.checkout.alreadyPaid')}</span>
            </div>
          )}

          {!payable && statement.status !== 'paid' && (
            <div className="text-muted-foreground rounded-lg border px-4 py-3 text-sm">
              {t('billing.checkout.notPayable')}
            </div>
          )}

          {payable && activeView.kind === 'none' && (
            <div className="space-y-3">
              <div className="text-sm font-medium">{t('billing.checkout.chooseMethod')}</div>
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={checkoutMutation.isPending || !methods?.manual_enabled}
                  onClick={() => {
                    checkoutMutation.mutate('manual')
                  }}
                  className="hover:border-primary/60 hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50 flex items-start gap-3 rounded-lg border p-4 text-start transition-colors"
                >
                  <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-md">
                    <Banknote className="size-4" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span>{t('billing.detail.providers.manual')}</span>
                      {!methods?.manual_enabled && <Badge variant="secondary">{t('common.disabled')}</Badge>}
                    </div>
                    <p className="text-muted-foreground text-xs">{t('billing.checkout.manualDesc')}</p>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={checkoutMutation.isPending || !methods?.methods.find((m) => m.id === 'fastspring')?.enabled}
                  onClick={() => {
                    checkoutMutation.mutate('fastspring')
                  }}
                  className="hover:border-primary/60 hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50 flex items-start gap-3 rounded-lg border p-4 text-start transition-colors"
                >
                  <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-md">
                    <Globe className="size-4" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span>{t('billing.detail.providers.fastspring')}</span>
                      {!methods?.methods.find((m) => m.id === 'fastspring')?.enabled && (
                        <Badge variant="secondary">{t('common.disabled')}</Badge>
                      )}
                    </div>
                    <p className="text-muted-foreground text-xs">{t('billing.checkout.fastspringDesc')}</p>
                  </div>
                </button>
              </div>
              {methods &&
                !methods.manual_enabled &&
                !methods.methods.find((method) => method.id === 'fastspring')?.enabled && (
                  <p className="text-muted-foreground text-xs">{t('billing.checkout.noMethods')}</p>
                )}
              {checkoutMutation.isPending && (
                <div className="text-muted-foreground flex items-center gap-2 text-xs">
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>{t('billing.checkout.creating')}</span>
                </div>
              )}
            </div>
          )}

          {payable && activeView.kind === 'manual' && (
            <div className="space-y-4 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Banknote className="size-4" />
                  <span>{t('billing.checkout.manualTitle')}</span>
                </div>
                {activePayment && <PaymentStatusBadge status={activePayment.status} />}
              </div>
              {activeView.instructions.trim() ? (
                <p className="bg-muted/40 rounded-md border px-3 py-2.5 text-sm whitespace-pre-wrap">
                  {activeView.instructions}
                </p>
              ) : (
                <p className="text-muted-foreground text-sm">{t('billing.checkout.manualNoInstructions')}</p>
              )}
              {activePayment && (
                <div className="text-muted-foreground space-y-1 font-mono text-[11px]">
                  <div>
                    {t('billing.detail.orderNo')}: {activePayment.out_trade_no}
                  </div>
                  <div>
                    {t('billing.checkout.amount')}: {formatCurrencyAmount(activePayment.amount)}{' '}
                    {activePayment.currency}
                  </div>
                </div>
              )}
              <div className="text-muted-foreground flex items-start gap-2 text-xs">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
                <span>{t('billing.checkout.manualPendingHint')}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void refetch()
                    if (pollTarget) {
                      void queryClient.invalidateQueries({ queryKey: ['billing-payment', pollTarget] })
                    }
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  <span>{t('billing.checkout.refreshStatus')}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setHidePending(true)
                    setCheckout({ kind: 'none' })
                    setPollingTradeNo(null)
                  }}
                >
                  {t('billing.checkout.changeMethod')}
                </Button>
              </div>
            </div>
          )}

          {payable && activeView.kind === 'redirect' && (
            <div className="space-y-4 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Globe className="size-4" />
                  <span>{t('billing.detail.providers.fastspring')}</span>
                </div>
                {activePayment && <PaymentStatusBadge status={activePayment.status} />}
              </div>
              <p className="text-muted-foreground text-sm">{t('billing.checkout.redirectHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    window.location.assign(activeView.checkoutUrl)
                  }}
                >
                  <ExternalLink className="size-4" />
                  <span>{t('billing.checkout.openCheckout')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void refetch()
                    if (pollTarget) {
                      void queryClient.invalidateQueries({ queryKey: ['billing-payment', pollTarget] })
                    }
                  }}
                >
                  <RefreshCw className="size-3.5" />
                  <span>{t('billing.checkout.refreshStatus')}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setHidePending(true)
                    setCheckout({ kind: 'none' })
                    setPollingTradeNo(null)
                  }}
                >
                  {t('billing.checkout.changeMethod')}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('billing.detail.trafficSection')}</CardTitle>
            <CardDescription>{t('billing.checkout.trafficDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {trafficItems.length === 0 ? (
              <div className="text-muted-foreground rounded-lg border py-6 text-center text-xs">
                {t('billing.detail.emptyItems')}
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="h-8 px-3 text-xs">{t('billing.detail.node')}</TableHead>
                      <TableHead className="h-8 px-3 text-right text-xs">{t('billing.detail.traffic')}</TableHead>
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
                        <TableCell className="px-3 py-2 text-right font-mono text-xs font-medium tabular-nums">
                          {formatCurrencyAmount(item.amount)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('billing.detail.fixedSection')}</CardTitle>
            <CardDescription>{t('billing.checkout.fixedDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {fixedItems.length === 0 ? (
              <div className="text-muted-foreground rounded-lg border py-6 text-center text-xs">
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
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('billing.detail.paymentsTitle')}</CardTitle>
          <CardDescription>{t('billing.checkout.paymentsDesc')}</CardDescription>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <div className="text-muted-foreground rounded-lg border py-6 text-center text-xs">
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
                  <span className="shrink-0 font-mono text-xs font-medium tabular-nums">
                    {formatCurrencyAmount(payment.amount)} {payment.currency}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex justify-start">
        <Button asChild variant="outline">
          <Link to="/billing">
            <ArrowLeft className="size-4" />
            <span>{t('billing.checkout.backToBilling')}</span>
          </Link>
        </Button>
      </div>
    </div>
  )
}
