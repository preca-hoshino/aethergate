import type { TFunction } from 'i18next'
import { formatCurrencyAmount } from '@/lib/formatters'
import type { BillingStatement } from '@/types/api'

export function formatStatMonth(statMonth: string): string {
  return statMonth.slice(0, 7)
}

export function isStatementPayable(statement: BillingStatement): boolean {
  return statement.status !== 'void' && statement.total_cost > statement.paid_cost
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
