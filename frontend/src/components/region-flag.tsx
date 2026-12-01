import { Globe } from 'lucide-react'
import { regionToFlag } from '@/lib/region'
import { cn } from '@/lib/utils'

interface RegionFlagProps {
  region: string
  className?: string
  showFallback?: boolean
}

export function RegionFlag({ region, className, showFallback = false }: RegionFlagProps) {
  const flag = regionToFlag(region)
  if (!flag) {
    return showFallback ? (
      <Globe className={cn('text-muted-foreground inline-block size-4 shrink-0', className)} />
    ) : null
  }
  return (
    <span className={cn('font-flag inline-flex shrink-0 items-center leading-none', className)} aria-hidden="true">
      {flag}
    </span>
  )
}
