import { useMemo, useState } from 'react'
import { Activity, CheckCheck, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatBytes, formatBytesPerSecAsBps, formatCurrencyAmount } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import { CurrencyCode } from '@/components/currency-code'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { MeasureKind, SelectableEntity } from './types'

interface EntitySelectorListProps {
  items: ReadonlyArray<SelectableEntity>
  indicatorMode: 'legend' | 'checkbox'
  measure: MeasureKind
  currency: string
  searchPlaceholder: string
  onToggle: (id: string) => void
  onSelectAll: () => void
  onClear: () => void
  onSelectActive: () => void
}

function StatusDot({ status }: { status: string }) {
  return (
    <span
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        status === 'online'
          ? 'bg-emerald-500'
          : status === 'degraded'
            ? 'bg-amber-500'
            : 'bg-muted-foreground/40',
      )}
    />
  )
}

export function EntitySelectorList({
  items,
  indicatorMode,
  measure,
  currency,
  searchPlaceholder,
  onToggle,
  onSelectAll,
  onClear,
  onSelectActive,
}: EntitySelectorListProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subLabel?.toLowerCase().includes(q) ?? false) ||
        (item.badge?.toLowerCase().includes(q) ?? false),
    )
  }, [items, query])

  const allSelected = items.length > 0 && items.every((item) => item.selected)
  const noneSelected = items.every((item) => !item.selected)
  const hasActiveItems = items.some((item) => item.trafficBytes > 0)

  const renderPrimaryValue = (val: number) => {
    if (measure === 'bandwidth') return formatBytesPerSecAsBps(val)
    if (measure === 'cost') {
      return (
        <span className="inline-flex items-center gap-1">
          <span>{formatCurrencyAmount(val)}</span>
          <CurrencyCode currency={currency} flagClassName="text-xs" className="text-muted-foreground text-[10px]" />
        </span>
      )
    }
    return formatBytes(val)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="relative">
        <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
        <Input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
          }}
          placeholder={searchPlaceholder}
          className="h-8 pl-8 text-xs"
        />
      </div>

      <div className="bg-muted/40 grid grid-cols-3 gap-1 rounded-lg border p-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={allSelected}
          className="hover:bg-background h-7 justify-center gap-1 px-1.5 text-xs font-normal shadow-none"
          onClick={onSelectAll}
        >
          <CheckCheck className="size-3.5 shrink-0" />
          <span className="truncate">{t('dataBoard.filter.selectAll')}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={noneSelected}
          className="hover:bg-background h-7 justify-center gap-1 px-1.5 text-xs font-normal shadow-none"
          onClick={onClear}
        >
          <X className="size-3.5 shrink-0" />
          <span className="truncate">{t('dataBoard.filter.clear')}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!hasActiveItems}
          className="hover:bg-background h-7 justify-center gap-1 px-1.5 text-xs font-normal shadow-none"
          onClick={onSelectActive}
        >
          <Activity className="size-3.5 shrink-0" />
          <span className="truncate">{t('dataBoard.filter.activeOnly')}</span>
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1 rounded-md border">
        <div className="divide-y">
          {filteredItems.length === 0 ? (
            <div className="text-muted-foreground py-8 text-center text-xs">
              {t('dataBoard.filter.emptyList')}
            </div>
          ) : (
            filteredItems.map((item) => (
              <div
                key={item.id}
                className={cn(
                  'group hover:bg-muted/60 flex items-center gap-2 px-2.5 py-2.5 transition-colors',
                  !item.selected && indicatorMode === 'legend' && 'opacity-45',
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    onToggle(item.id)
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                >
                  {indicatorMode === 'checkbox' ? (
                    <Checkbox
                      checked={item.selected}
                      tabIndex={-1}
                      aria-hidden="true"
                      className="pointer-events-none"
                    />
                  ) : item.kind === 'user' ? (
                    <span
                      className="h-8 w-1 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                  ) : (
                    <span
                      className="inline-block size-2.5 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                      style={{ backgroundColor: item.color }}
                    />
                  )}

                  {item.kind === 'user' ? (
                    <>
                      <Avatar className="size-9 shrink-0">
                        <AvatarImage
                          src={item.avatarUrl ?? undefined}
                          alt={item.label}
                          referrerPolicy="no-referrer"
                        />
                        <AvatarFallback>{item.label.slice(0, 2).toUpperCase()}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm leading-none font-medium">{item.label}</span>
                          {item.isDeleted && (
                            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                              {t('common.deleted')}
                            </Badge>
                          )}
                        </div>
                        {item.subLabel && (
                          <div
                            className={cn(
                              'text-muted-foreground mt-1 truncate text-xs',
                              item.subLabelMono && 'font-mono',
                            )}
                          >
                            {item.subLabel}
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      {item.flag && (
                        <span className="font-flag shrink-0 text-xl leading-none" aria-hidden="true">
                          {item.flag}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm leading-none font-medium">{item.label}</span>
                          {item.status && <StatusDot status={item.status} />}
                        </div>
                        {item.badge && (
                          <div className="text-muted-foreground mt-1 truncate text-xs">
                            {item.badge}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </button>

                <span className="shrink-0 font-mono text-xs font-medium tabular-nums">
                  {renderPrimaryValue(item.primaryValue)}
                </span>
              </div>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
