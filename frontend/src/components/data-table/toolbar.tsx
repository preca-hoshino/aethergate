import type * as React from 'react'
import { type Table } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, LayoutGrid, List, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { DataTableFacetedFilter, type FacetedFilterOption } from './faceted-filter'
import { DataTableViewOptions } from './view-options'

export type DataTableViewMode = 'table' | 'cards'

export interface DataTableFilterConfig {
  columnId: string
  title: string
  options: ReadonlyArray<FacetedFilterOption>
}

interface DataTableToolbarProps<TData> {
  table: Table<TData>
  searchPlaceholder?: string
  searchKey?: string
  filters?: ReadonlyArray<DataTableFilterConfig>
  extraActions?: React.ReactNode
  supportsCards?: boolean
  viewMode?: DataTableViewMode
  onViewModeChange?: (mode: DataTableViewMode) => void
  enableRowSelection?: boolean
}

export function DataTableToolbar<TData>({
  table,
  searchPlaceholder,
  searchKey,
  filters = [],
  extraActions,
  supportsCards = false,
  viewMode = 'table',
  onViewModeChange,
  enableRowSelection = false,
}: DataTableToolbarProps<TData>) {
  const { t } = useTranslation()
  const state = table.getState()
  const globalFilterStr = typeof state.globalFilter === 'string' ? state.globalFilter : ''
  const isFiltered = state.columnFilters.length > 0 || globalFilterStr.length > 0
  const isCardView = supportsCards && viewMode === 'cards'

  const sortableColumns = isCardView
    ? table.getAllColumns().filter((column) => column.getCanSort())
    : []
  const activeSort = state.sorting[0]

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-1 flex-wrap items-center gap-2 max-sm:basis-full max-sm:[&>input]:min-w-36 max-sm:[&>input]:flex-1 @2xl/content:@max-4xl/content:[&>input]:w-[220px]">
        {searchKey ? (
          <Input
            placeholder={searchPlaceholder ?? t('table.searchPlaceholder')}
            aria-label={searchPlaceholder ?? t('table.searchPlaceholder')}
            value={(table.getColumn(searchKey)?.getFilterValue() as string | undefined) ?? ''}
            onChange={(event) => {
              table.getColumn(searchKey)?.setFilterValue(event.target.value)
            }}
            className="h-8 w-[180px] lg:w-[260px]"
          />
        ) : (
          <Input
            placeholder={searchPlaceholder ?? t('table.searchPlaceholder')}
            aria-label={searchPlaceholder ?? t('table.searchPlaceholder')}
            value={globalFilterStr}
            onChange={(event) => {
              table.setGlobalFilter(event.target.value)
            }}
            className="h-8 w-[180px] lg:w-[260px]"
          />
        )}

        {filters.map((filter) => {
          const column = table.getColumn(filter.columnId)
          if (!column) return null
          return (
            <DataTableFacetedFilter
              key={filter.columnId}
              column={column}
              title={filter.title}
              options={filter.options}
            />
          )
        })}

        {isFiltered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              table.resetColumnFilters()
              table.setGlobalFilter('')
            }}
            className="h-8 px-2 lg:px-3"
          >
            <span>{t('table.reset')}</span>
            <X className="size-4" />
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end max-sm:empty:hidden">
        {extraActions}

        {isCardView && enableRowSelection && table.getRowModel().rows.length > 0 && (
          <label className="text-muted-foreground hover:text-foreground inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium select-none">
            <Checkbox
              checked={
                table.getIsAllPageRowsSelected() ||
                (table.getIsSomePageRowsSelected() && 'indeterminate')
              }
              onCheckedChange={(value) => {
                table.toggleAllPageRowsSelected(!!value)
              }}
              aria-label={t('table.selectAll')}
            />
            <span className="hidden sm:inline">{t('table.selectAll')}</span>
          </label>
        )}

        {isCardView ? (
          sortableColumns.length > 0 && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-8 gap-1.5">
                  {activeSort ? (
                    activeSort.desc ? (
                      <ArrowDown className="size-3.5" />
                    ) : (
                      <ArrowUp className="size-3.5" />
                    )
                  ) : (
                    <ArrowUpDown className="size-3.5" />
                  )}
                  <span>
                    {activeSort
                      ? (table.getColumn(activeSort.id)?.columnDef.meta?.label ?? activeSort.id)
                      : t('table.sortBy')}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>{t('table.sortBy')}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {sortableColumns.map((column) => {
                  const label = column.columnDef.meta?.label ?? column.id
                  const isSorted = activeSort?.id === column.id
                  return (
                    <DropdownMenuItem
                      key={column.id}
                      onClick={() => {
                        if (!isSorted) {
                          table.setSorting([{ id: column.id, desc: true }])
                        } else if (activeSort.desc) {
                          table.setSorting([{ id: column.id, desc: false }])
                        } else {
                          table.setSorting([])
                        }
                      }}
                    >
                      <span className="flex-1 truncate">{label}</span>
                      {isSorted &&
                        (activeSort.desc ? (
                          <ArrowDown className="size-3.5 shrink-0" />
                        ) : (
                          <ArrowUp className="size-3.5 shrink-0" />
                        ))}
                    </DropdownMenuItem>
                  )
                })}
                {activeSort && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        table.setSorting([])
                      }}
                    >
                      <span>{t('table.sortClear')}</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        ) : (
          <DataTableViewOptions table={table} />
        )}

        {supportsCards && onViewModeChange && (
          <div
            role="group"
            aria-label={t('table.view')}
            className="bg-muted/40 inline-flex h-8 items-center rounded-md border p-0.5"
          >
            <button
              type="button"
              onClick={() => {
                onViewModeChange('table')
              }}
              aria-pressed={viewMode === 'table'}
              title={t('table.viewTable')}
              aria-label={t('table.viewTable')}
              className={cn(
                'inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors',
                viewMode === 'table'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <List className="size-3.5" />
              <span className="hidden sm:inline">{t('table.viewTable')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onViewModeChange('cards')
              }}
              aria-pressed={viewMode === 'cards'}
              title={t('table.viewCards')}
              aria-label={t('table.viewCards')}
              className={cn(
                'inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors',
                viewMode === 'cards'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <LayoutGrid className="size-3.5" />
              <span className="hidden sm:inline">{t('table.viewCards')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
