import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Banknote,
  CreditCard,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatStatMonth, isStatementPayable } from '@/lib/billing'
import { formatCurrencyAmount } from '@/lib/formatters'
import type {
  BillingCheckoutResponse,
  BillingPayment,
  BillingPaymentMethods,
  BillingStatementDetail,
} from '@/types/api'
import { PaymentStatusBadge, StatementStatusBadges } from '@/components/billing/statement-status-badge'
import { CurrencyCode } from '@/components/currency-code'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type CheckoutView =
  | { kind: 'none' }
  | { kind: 'manual'; payment: BillingPayment; instructions: string }
  | { kind: 'redirect'; payment: BillingPayment; checkoutUrl: string }

const EMPTY_PAYMENTS: BillingPayment[] = []

interface CheckoutDialogProps {
  statementId: string | null
  onOpenChange: (open: boolean) => void
}

/**
 * Modal cashier dialog: shows the amount due, payment method buttons, and polling status.
 */
export function CheckoutDialog({ statementId, onOpenChange }: CheckoutDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const open = statementId !== null
  const [checkout, setCheckout] = useState<CheckoutView>({ kind: 'none' })
  const [pollingTradeNo, setPollingTradeNo] = useState<string | null>(null)
  const [hidePending, setHidePending] = useState(false)
  const settledRef = useRef(false)

  useEffect(() => {
    if (!open) {
      setCheckout({ kind: 'none' })
      setPollingTradeNo(null)
      setHidePending(false)
      settledRef.current = false
    }
  }, [open])

  const { data: detail, isLoading, refetch } = useQuery({
    queryKey: ['billing-statement', 'user', statementId],
    queryFn: () => api.get<BillingStatementDetail>(`/api/v1/billing/statements/${statementId ?? ''}`),
    enabled: open,
    refetchInterval: open ? 10_000 : false,
    refetchIntervalInBackground: false,
  })

  const { data: methods } = useQuery({
    queryKey: ['billing-payment-methods'],
    queryFn: () => api.get<BillingPaymentMethods>('/api/v1/billing/payment-methods'),
    enabled: open,
  })

  const checkoutMutation = useMutation({
    mutationFn: (provider: string) =>
      api.post<BillingCheckoutResponse>(`/api/v1/billing/statements/${statementId ?? ''}/checkout`, {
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
  const payments = detail?.payments ?? EMPTY_PAYMENTS
  const payable = statement ? isStatementPayable(statement) : false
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
    enabled: open && pollTarget !== null && !settledRef.current,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    if (!open) return undefined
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
  }, [open, pollTarget, queryClient, refetch])

  useEffect(() => {
    if (!polledPayment || settledRef.current) return
    if (polledPayment.status === 'succeeded') {
      settledRef.current = true
      setPollingTradeNo(null)
      toast.success(t('billing.checkout.paidToast'))
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      onOpenChange(false)
    }
  }, [onOpenChange, polledPayment, queryClient, t])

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

  const refreshPayment = () => {
    void refetch()
    if (pollTarget) {
      void queryClient.invalidateQueries({ queryKey: ['billing-payment', pollTarget] })
    }
  }

  const changeMethod = () => {
    setHidePending(true)
    setCheckout({ kind: 'none' })
    setPollingTradeNo(null)
  }

  const outstanding = statement ? Math.max(0, statement.total_cost - statement.paid_cost) : 0
  const fastspringEnabled = Boolean(
    methods?.methods.find((method) => method.id === 'fastspring')?.enabled,
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col gap-4 p-4 sm:max-w-lg sm:p-6">
        <DialogHeader className="min-w-0 pr-10 text-left">
          <DialogTitle className="flex min-w-0 items-center gap-2 leading-snug">
            <CreditCard className="size-4 shrink-0" />
            <span>{t('billing.checkout.title')}</span>
            {statement && <StatementStatusBadges statement={statement} />}
          </DialogTitle>
          <DialogDescription>
            {statement ? t('billing.checkout.subtitle', { month: formatStatMonth(statement.stat_month) }) : ''}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="text-muted-foreground py-8 text-center text-sm">{t('common.loading')}</div>
        ) : !statement ? (
          <div className="text-muted-foreground rounded-md border py-8 text-center text-sm">
            {t('billing.checkout.notFoundDesc')}
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2.5">
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold tabular-nums">{formatCurrencyAmount(outstanding)}</span>
                <CurrencyCode currency={currency} className="text-muted-foreground text-xs font-medium" />
              </div>
              <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                {t('billing.columns.traffic')} {formatCurrencyAmount(statement.traffic_cost)} ·{' '}
                {t('billing.columns.fixedFee')} {formatCurrencyAmount(statement.fixed_fee)}
              </span>
            </div>

            {payable && activeView.kind === 'none' && (
              <div className="grid gap-2">
                <button
                  type="button"
                  disabled={checkoutMutation.isPending || !methods?.manual_enabled}
                  onClick={() => {
                    checkoutMutation.mutate('manual')
                  }}
                  className="hover:border-primary/60 hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50 flex items-center gap-3 rounded-md border p-3 text-start transition-colors"
                >
                  <div className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-md">
                    <Banknote className="size-4" />
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    <span>{t('billing.detail.providers.manual')}</span>
                    {!methods?.manual_enabled && <Badge variant="secondary">{t('common.disabled')}</Badge>}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={checkoutMutation.isPending || !fastspringEnabled}
                  onClick={() => {
                    checkoutMutation.mutate('fastspring')
                  }}
                  className="hover:border-primary/60 hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50 flex items-center gap-3 rounded-md border p-3 text-start transition-colors"
                >
                  <div className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-md">
                    <Globe className="size-4" />
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    <span>{t('billing.detail.providers.fastspring')}</span>
                    {!fastspringEnabled && <Badge variant="secondary">{t('common.disabled')}</Badge>}
                  </div>
                </button>
              </div>
            )}

            {payable && checkoutMutation.isPending && (
              <div className="text-muted-foreground flex items-center gap-2 text-xs">
                <Loader2 className="size-3.5 animate-spin" />
                <span>{t('common.loading')}</span>
              </div>
            )}

            {payable && activeView.kind === 'manual' && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Banknote className="size-4" />
                    <span>{t('billing.detail.providers.manual')}</span>
                  </div>
                  {activePayment && <PaymentStatusBadge status={activePayment.status} />}
                </div>
                {activeView.instructions.trim() ? (
                  <p className="bg-muted/40 rounded-md border px-3 py-2 text-xs whitespace-pre-wrap">
                    {activeView.instructions}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">{t('billing.checkout.manualFallback')}</p>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    title={t('billing.checkout.refreshStatus')}
                    aria-label={t('billing.checkout.refreshStatus')}
                    onClick={refreshPayment}
                  >
                    <RefreshCw className="size-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={changeMethod}>
                    {t('billing.checkout.changeMethod')}
                  </Button>
                </div>
              </div>
            )}

            {payable && activeView.kind === 'redirect' && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Globe className="size-4" />
                    <span>{t('billing.detail.providers.fastspring')}</span>
                  </div>
                  {activePayment && <PaymentStatusBadge status={activePayment.status} />}
                </div>
                <div className="flex flex-wrap items-center gap-2">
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
                    size="icon"
                    title={t('billing.checkout.refreshStatus')}
                    aria-label={t('billing.checkout.refreshStatus')}
                    onClick={refreshPayment}
                  >
                    <RefreshCw className="size-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" onClick={changeMethod}>
                    {t('billing.checkout.changeMethod')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
          >
            {t('common.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
