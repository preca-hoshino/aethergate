import { useTranslation } from 'react-i18next'
import { statementStatus } from '@/lib/billing'
import type { BillingPaymentStatus, BillingStatement } from '@/types/api'
import { Badge, type BadgeProps } from '@/components/ui/badge'

const statementTones = {
  live: 'secondary',
  pending: 'warning',
  pendingPayment: 'outline',
  overdue: 'destructive',
  paid: 'success',
  void: 'secondary',
  noCharge: 'secondary',
  refunded: 'outline',
} satisfies Record<ReturnType<typeof statementStatus>, BadgeProps['variant']>

export function StatementStatusBadges({ statement }: { statement: BillingStatement }) {
  const { t } = useTranslation()
  const status = statementStatus(statement)
  return (
    <span className="inline-flex max-w-28 flex-wrap items-center gap-1">
      <Badge variant={statementTones[status]}>{t(`billing.status.${status}`)}</Badge>
      {status === 'overdue' && statement.pending_payment && (
        <Badge variant="outline">{t('billing.status.pendingPayment')}</Badge>
      )}
    </span>
  )
}

const paymentTones = {
  created: 'secondary',
  pending: 'warning',
  succeeded: 'success',
  failed: 'destructive',
  expired: 'secondary',
  refunded: 'outline',
} satisfies Record<BillingPaymentStatus, BadgeProps['variant']>

export function PaymentStatusBadge({ status, provider }: { status: BillingPaymentStatus; provider: string }) {
  const { t } = useTranslation()
  const label =
    status === 'pending' && provider === 'manual'
      ? t('billing.checkout.awaitingConfirmation')
      : t(`billing.detail.paymentStatus.${status}`)
  return <Badge variant={paymentTones[status]}>{label}</Badge>
}
