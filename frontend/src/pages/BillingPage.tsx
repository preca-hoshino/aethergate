import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, CircleCheck, Wallet } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api-client'
import { formatStatMonth, isStatementPayable } from '@/lib/billing'
import { formatCurrencyAmount } from '@/lib/formatters'
import type { BillingList, BillingStatement } from '@/types/api'
import { BillingLoadError } from '@/components/billing/billing-load-error'
import { CheckoutDialog } from '@/components/billing/checkout-dialog'
import { StatementDetailSheet } from '@/components/billing/statement-detail-sheet'
import { StatementTable } from '@/components/billing/statement-table'
import { CurrencyCode } from '@/components/currency-code'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

const EMPTY: BillingStatement[] = []

export function BillingPage() {
  const { t } = useTranslation()
  const [detail, setDetail] = useState<BillingStatement | null>(null)
  const [checkoutId, setCheckoutId] = useState<string | null>(null)
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['billing-statements'],
    queryFn: () => api.get<BillingList>('/api/v1/billing/statements'),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  })
  const statements = data?.statements ?? EMPTY
  const current = statements.find((statement) => statement.is_live)
  const unpaid = statements.filter(isStatementPayable).length
  const stats = [
    { label: t('billing.kpi.outstanding'), value: data?.outstanding_total, icon: Wallet, count: unpaid },
    { label: t('billing.kpi.currentMonth'), value: current?.total_cost, icon: CalendarDays },
    { label: t('billing.kpi.paid'), value: data?.paid_total, icon: CircleCheck },
  ]

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{t('nav.billing')}</h1>
        {data && statements.length > 0 && (
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {formatStatMonth(data.registration_month)} – {formatStatMonth(data.current_month)}
          </span>
        )}
      </header>
      {isError && (
        <BillingLoadError
          retry={() => {
            void refetch()
          }}
        />
      )}
      {(isLoading || data) && (
        <>
          <Card className="grid grid-cols-2 gap-0 overflow-hidden py-0 @2xl/content:grid-cols-3">
            {stats.map(({ label, value, icon: Icon, count }) => (
              <div
                key={label}
                className="min-w-0 space-y-2 border-s p-4 first:col-span-2 first:border-s-0 first:border-b first:bg-muted/30 nth-2:border-s-0 @2xl/content:p-5 @2xl/content:first:col-span-1 @2xl/content:first:border-b-0 @2xl/content:nth-2:border-s"
              >
                <div className="text-muted-foreground flex min-h-5 items-center gap-2 text-sm font-medium">
                  <Icon className="size-4 shrink-0" />
                  {label}
                  {count ? (
                    <Badge variant="secondary" className="px-1.5 py-0 tabular-nums">
                      {count}
                    </Badge>
                  ) : null}
                </div>
                {isLoading ? (
                  <Skeleton className="h-8 w-24" />
                ) : (
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-xl font-semibold tracking-tight tabular-nums @2xl/content:text-2xl">
                      {value == null ? '—' : formatCurrencyAmount(value)}
                    </span>
                    {value != null && (
                      <CurrencyCode currency={data?.currency} className="text-muted-foreground text-xs" />
                    )}
                  </div>
                )}
              </div>
            ))}
          </Card>
          <StatementTable
            data={statements}
            isLoading={isLoading}
            onDetails={setDetail}
            onPay={setCheckoutId}
          />
        </>
      )}
      <StatementDetailSheet
        statementId={detail?.id ?? null}
        onOpenChange={(open) => {
          if (!open) setDetail(null)
        }}
        onPay={setCheckoutId}
      />
      {checkoutId && (
        <CheckoutDialog
          key={checkoutId}
          statementId={checkoutId}
          onOpenChange={(open) => {
            if (!open) setCheckoutId(null)
          }}
        />
      )}
    </div>
  )
}
