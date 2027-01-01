import { useTranslation } from 'react-i18next'
import type { BillingPaymentStatus, BillingStatement } from '@/types/api'
import { Badge } from '@/components/ui/badge'

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning'

type StatementStatusKey =
  | 'billing.status.paid'
  | 'billing.status.partial'
  | 'billing.status.refunded'
  | 'billing.status.noCharge'
  | 'billing.status.void'
  | 'billing.status.overdue'
  | 'billing.status.live'
  | 'billing.status.pending'

interface StatementStatusView {
  key: StatementStatusKey
  variant: BadgeVariant
}

function resolveStatementStatus(statement: BillingStatement): StatementStatusView {
  if (statement.status === 'paid') {
    return { key: 'billing.status.paid', variant: 'success' }
  }
  if (statement.status === 'partial') {
    return { key: 'billing.status.partial', variant: 'warning' }
  }
  if (statement.status === 'refunded') {
    return { key: 'billing.status.refunded', variant: 'warning' }
  }
  if (statement.status === 'void') {
    return statement.total_cost <= 0
      ? { key: 'billing.status.noCharge', variant: 'secondary' }
      : { key: 'billing.status.void', variant: 'secondary' }
  }
  if (statement.overdue) {
    return { key: 'billing.status.overdue', variant: 'destructive' }
  }
  if (statement.is_live) {
    return { key: 'billing.status.live', variant: 'secondary' }
  }
  return { key: 'billing.status.pending', variant: 'warning' }
}

/**
 * Renders the billing statement status badge, plus a secondary badge when a payment is awaiting confirmation.
 */
export function StatementStatusBadges({ statement }: { statement: BillingStatement }) {
  const { t } = useTranslation()
  const view = resolveStatementStatus(statement)
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant={view.variant}>{t(view.key)}</Badge>
      {statement.pending_payment && statement.status !== 'paid' && (
        <Badge variant="outline">{t('billing.status.pendingPayment')}</Badge>
      )}
    </span>
  )
}

type PaymentStatusKey =
  | 'billing.detail.paymentStatus.created'
  | 'billing.detail.paymentStatus.pending'
  | 'billing.detail.paymentStatus.succeeded'
  | 'billing.detail.paymentStatus.failed'
  | 'billing.detail.paymentStatus.expired'
  | 'billing.detail.paymentStatus.refunded'
  | 'common.unknown'

const PAYMENT_STATUS_VIEW: Record<BillingPaymentStatus, { key: PaymentStatusKey; variant: BadgeVariant }> = {
  created: { key: 'billing.detail.paymentStatus.created', variant: 'secondary' },
  pending: { key: 'billing.detail.paymentStatus.pending', variant: 'warning' },
  succeeded: { key: 'billing.detail.paymentStatus.succeeded', variant: 'success' },
  failed: { key: 'billing.detail.paymentStatus.failed', variant: 'destructive' },
  expired: { key: 'billing.detail.paymentStatus.expired', variant: 'secondary' },
  refunded: { key: 'billing.detail.paymentStatus.refunded', variant: 'warning' },
}

/**
 * Renders a payment attempt status badge.
 */
export function PaymentStatusBadge({ status }: { status: BillingPaymentStatus }) {
  const { t } = useTranslation()
  const view = PAYMENT_STATUS_VIEW[status]
  return <Badge variant={view.variant}>{t(view.key)}</Badge>
}
