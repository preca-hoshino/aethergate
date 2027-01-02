import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  Banknote,
  ChevronRight,
  CreditCard,
  ExternalLink,
  Globe,
  Loader2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatStatMonth, isActivePayment, isStatementPayable, providerLabel } from '@/lib/billing'
import { formatCurrencyAmount } from '@/lib/formatters'
import type { BillingCheckoutResponse, BillingPaymentMethods, BillingStatementDetail } from '@/types/api'
import { CurrencyCode } from '@/components/currency-code'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { BillingLoadError } from './billing-load-error'
import { PaymentStatusBadge, StatementStatusBadges } from './statement-status-badge'

interface CheckoutDialogProps {
  statementId: string
  onOpenChange: (open: boolean) => void
}

export function CheckoutDialog({ statementId, onOpenChange }: CheckoutDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [choosing, setChoosing] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const settled = useRef(false)
  const detailKey = ['billing-statement', 'user', statementId]
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => api.get<BillingStatementDetail>(`/api/v1/billing/statements/${statementId}`),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    // The detail includes every payment. A manual settlement may expire the user's original attempt.
    refetchInterval: ({ state }) => {
      const bill = state.data
      if (!bill || !isStatementPayable(bill.statement)) return false
      return bill.payments.some(isActivePayment) ? 3000 : false
    },
  })
  const methods = useQuery({
    queryKey: ['billing-payment-methods'],
    queryFn: () => api.get<BillingPaymentMethods>('/api/v1/billing/payment-methods'),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })
  const checkout = useMutation({
    mutationFn: (provider: string) =>
      api.post<BillingCheckoutResponse>(`/api/v1/billing/statements/${statementId}/checkout`, { provider }),
    onSuccess: async (response) => {
      await queryClient.cancelQueries({ queryKey: detailKey })
      queryClient.setQueryData<BillingStatementDetail>(detailKey, (previous) => {
        if (!previous) return previous
        const payment = {
          ...response.payment,
          checkout_url: response.checkout_url ?? response.payment.checkout_url,
        }
        return {
          ...previous,
          statement: { ...previous.statement, pending_payment: true },
          payments: [payment, ...previous.payments.filter((item) => item.id !== payment.id)],
        }
      })
      setSelectedId(response.payment.id)
      setChoosing(false)
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
    },
    onError: (error) => {
      toast.error(error.message)
      void detail.refetch()
    },
  })

  const statement = detail.data?.statement
  const payments = detail.data?.payments ?? []
  const available =
    methods.data?.methods.filter(
      (method) =>
        method.enabled &&
        method.configured &&
        (method.id !== 'fastspring' || (statement?.amount_due ?? 0) >= 0.005),
    ) ?? []
  const attempts = payments.filter(
    (payment) =>
      payment.amount === statement?.amount_due &&
      available.some((method) => method.id === payment.provider) &&
      isActivePayment(payment),
  )
  const active = choosing ? undefined : (attempts.find((payment) => payment.id === selectedId) ?? attempts[0])
  const hasAlternative = available.some((method) => method.id !== active?.provider)
  const instructions = checkout.data?.instructions?.trim() || methods.data?.manual_instructions.trim()
  const last = payments[0]
  const lastFailed = last?.status === 'failed' || last?.status === 'expired'
  const hostedUrl = active?.checkout_url?.startsWith('https://') ? active.checkout_url : null
  const canSwitch = active && (hasAlternative || (active.provider === 'fastspring' && !hostedUrl))

  useEffect(() => {
    if (!statement || isStatementPayable(statement) || settled.current) return
    settled.current = true
    if (statement.status === 'paid') toast.success(t('billing.checkout.paidToast'))
    void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
    void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
    onOpenChange(false)
  }, [statement, queryClient, onOpenChange, t])

  const retry = () => {
    void detail.refetch()
    void methods.refetch()
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-5 p-5 sm:max-w-sm sm:p-6">
        <DialogHeader className="min-w-0 flex-row flex-wrap items-center gap-2 pe-8 text-start">
          <DialogTitle className="flex items-center gap-2 text-base">
            <CreditCard className="size-4" />
            {t('billing.checkout.title')}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">
            {statement && formatStatMonth(statement.stat_month)}
          </DialogDescription>
        </DialogHeader>
        {detail.isLoading || methods.isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-12" />
          </div>
        ) : !statement || !methods.data ? (
          <BillingLoadError retry={retry} />
        ) : (
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
            <div className="bg-muted/40 space-y-1.5 rounded-lg border p-4 text-center">
              <p className="text-muted-foreground text-xs">{t('billing.kpi.outstanding')}</p>
              <div className="flex flex-wrap items-baseline justify-center gap-x-2">
                <span className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatCurrencyAmount(statement.amount_due)}
                </span>
                <CurrencyCode currency={statement.currency} className="text-muted-foreground text-xs" />
              </div>
            </div>
            {detail.isError || methods.isError ? (
              <BillingLoadError retry={retry} />
            ) : !isStatementPayable(statement) ? (
              <StatementStatusBadges statement={statement} />
            ) : active ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {active.provider === 'manual' ? (
                    <Banknote className="size-4" />
                  ) : (
                    <Globe className="size-4" />
                  )}
                  <span>{providerLabel(active.provider, t)}</span>
                  <PaymentStatusBadge status={active.status} provider={active.provider} />
                  {canSwitch && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="ms-auto size-8"
                      title={t('billing.checkout.changeMethod')}
                      aria-label={t('billing.checkout.changeMethod')}
                      onClick={() => {
                        setChoosing(true)
                      }}
                    >
                      <ArrowLeftRight />
                    </Button>
                  )}
                </div>
                {active.provider === 'manual' ? (
                  <p className="text-muted-foreground text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {instructions || t('billing.checkout.manualFallback')}
                  </p>
                ) : hostedUrl ? (
                  <Button asChild className="w-full">
                    <a href={hostedUrl} target="_blank" rel="noopener noreferrer">
                      {t('billing.checkout.openCheckout')}
                      <ExternalLink />
                    </a>
                  </Button>
                ) : active.status === 'created' ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <BillingLoadError retry={retry} />
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {lastFailed && !choosing && (
                  <p role="status" className="text-muted-foreground text-xs">
                    {t(`billing.detail.paymentStatus.${last.status}`)}
                  </p>
                )}
                {available.length === 0 && (
                  <p className="text-muted-foreground py-2 text-center text-sm">
                    {t('billing.checkout.noMethods')}
                  </p>
                )}
                {available.map(({ id }) => (
                  <Button
                    type="button"
                    variant="outline"
                    key={id}
                    className="h-12 w-full justify-start gap-3 px-4"
                    disabled={checkout.isPending}
                    onClick={() => {
                      const existing = attempts.find((p) => p.provider === id && isActivePayment(p))
                      if (existing && (id === 'manual' || existing.checkout_url?.startsWith('https://'))) {
                        setSelectedId(existing.id)
                        setChoosing(false)
                        return
                      }
                      checkout.mutate(id)
                    }}
                  >
                    {id === 'manual' ? <Banknote /> : <Globe />}
                    {providerLabel(id, t)}
                    {checkout.isPending && checkout.variables === id ? (
                      <Loader2 className="ms-auto motion-safe:animate-spin" />
                    ) : (
                      <ChevronRight className="text-muted-foreground ms-auto" />
                    )}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
