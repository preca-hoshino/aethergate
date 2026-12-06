import { currencyToRegion, DEFAULT_BILLING_CURRENCY } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import { RegionFlag } from '@/components/region-flag'

interface CurrencyCodeProps {
  currency?: string
  className?: string
  flagClassName?: string
}

/**
 * Renders the active billing currency with its region flag and ISO code (e.g. CN flag + CNY).
 */
export function CurrencyCode({
  currency = DEFAULT_BILLING_CURRENCY,
  className,
  flagClassName,
}: CurrencyCodeProps) {
  const code = (currency || DEFAULT_BILLING_CURRENCY).toUpperCase()
  return (
    <span className={cn('inline-flex items-center gap-1 font-mono', className)}>
      <RegionFlag region={currencyToRegion(code)} className={cn('text-sm', flagClassName)} />
      <span>{code}</span>
    </span>
  )
}
