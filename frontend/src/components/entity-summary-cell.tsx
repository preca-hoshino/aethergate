import { type ReactNode } from 'react'
import { formatNodeRegionSummary } from '@/lib/region'
import { cn } from '@/lib/utils'
import { RegionFlag } from '@/components/region-flag'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'

export interface NodeSummaryCellProps {
  region: string
  location?: string | null
  name: ReactNode
  className?: string
}

/**
 * Standard two-line node cell with leading region flag, node name, and optional location summary.
 */
export function NodeSummaryCell({ region, location, name, className }: NodeSummaryCellProps) {
  const regionSummary = formatNodeRegionSummary(region, location)
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <RegionFlag region={region} className="text-xl" showFallback />
      <div className="min-w-0">
        <div className="truncate font-medium">{name}</div>
        {regionSummary && (
          <div className="text-muted-foreground truncate text-xs">{regionSummary}</div>
        )}
      </div>
    </div>
  )
}

export interface UserSummaryCellProps {
  displayName: string
  email?: string | null
  avatarUrl?: string | null
  className?: string
}

/**
 * Standard two-line user cell with avatar, display name, and email fallback.
 */
export function UserSummaryCell({ displayName, email, avatarUrl, className }: UserSummaryCellProps) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <Avatar className="size-7">
        <AvatarImage src={avatarUrl ?? undefined} alt={displayName} referrerPolicy="no-referrer" />
        <AvatarFallback className="text-[10px]">
          {displayName.slice(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <div className="truncate font-medium">{displayName}</div>
        <div className="text-muted-foreground truncate text-xs">{email ?? '—'}</div>
      </div>
    </div>
  )
}
