import type { TFunction } from 'i18next'
import { formatCurrencyAmount } from '@/lib/formatters'
import type { BillingPayment, BillingStatement } from '@/types/api'

export function formatStatMonth(statMonth: string): string {
  return statMonth.slice(0, 7)
}

export function isEstimate(statement: BillingStatement): boolean {
  return statement.is_live || !statement.closed_at
}

export function isStatementPayable(statement: BillingStatement): boolean {
  return !isEstimate(statement) && statement.amount_due > 0
}

export function isActivePayment(payment: BillingPayment): boolean {
  return (
    (payment.status === 'created' || payment.status === 'pending') &&
    Date.parse(payment.expires_at) > Date.now()
  )
}

export function statementStatus(statement: BillingStatement) {
  if (statement.status === 'paid') return 'paid'
  if (isEstimate(statement)) return 'live'
  if (statement.status === 'void') return statement.total_cost > 0 ? 'void' : 'noCharge'
  if (statement.overdue) return 'overdue'
  if (statement.pending_payment) return 'pendingPayment'
  return statement.status
}

export function formatBillingDate(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function providerLabel(provider: string, t: TFunction): string {
  if (provider === 'manual') return t('billing.detail.providers.manual')
  if (provider === 'fastspring') return t('billing.detail.providers.fastspring')
  return provider
}

export function formatSignedAmount(value: number): string {
  if (!Number.isFinite(value) || value === 0) return formatCurrencyAmount(0)
  return `${value < 0 ? '-' : '+'}${formatCurrencyAmount(Math.abs(value))}`
}
