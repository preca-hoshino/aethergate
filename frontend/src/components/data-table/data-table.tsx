import { Fragment, useMemo, useState, type ReactNode } from 'react'
import {
  type ColumnDef,
  type ColumnFiltersState,
  type Row,
  type RowSelectionState,
  type SortingState,
  type Table as ReactTable,
  type VisibilityState,
  flexRender,
  getCoreRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DataTablePagination } from './pagination'
import {
  DataTableToolbar,
  type DataTableFilterConfig,
  type DataTableViewMode,
} from './toolbar'

export type { DataTableViewMode }

function readStoredViewMode(
  storageKey: string | undefined,
  fallback: DataTableViewMode,
): DataTableViewMode {
  if (!storageKey || typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === 'table' || raw === 'cards') return raw
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return fallback
}

interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  isLoading?: boolean
  searchKey?: string
  searchPlaceholder?: string
  filters?: ReadonlyArray<DataTableFilterConfig>
  emptyMessage?: string
  initialPageSize?: number
  pageSizeOptions?: ReadonlyArray<number>
  initialSorting?: SortingState
  extraToolbarActions?: ReactNode
  enableRowSelection?: boolean | ((row: Row<TData>) => boolean)
  getRowId?: (originalRow: TData, index: number) => string
  renderBulkActions?: (table: ReactTable<TData>) => ReactNode
  renderCard?: (row: Row<TData>, table: ReactTable<TData>) => ReactNode
  defaultViewMode?: DataTableViewMode
  viewModeStorageKey?: string
  cardGridClassName?: string
  cardSkeletonCount?: number
}

export function DataTable<TData, TValue>({
  columns,
  data,
  isLoading = false,
  searchKey,
  searchPlaceholder,
  filters,
  emptyMessage,
  initialPageSize = 10,
  pageSizeOptions,
  initialSorting = [],
  extraToolbarActions,
  enableRowSelection = false,
  getRowId,
  renderBulkActions,
  renderCard,
  defaultViewMode = 'table',
  viewModeStorageKey,
  cardGridClassName = 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3',
  cardSkeletonCount = 6,
}: DataTableProps<TData, TValue>) {
  const { t } = useTranslation()
  const [sorting, setSorting] = useState<SortingState>(initialSorting)
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])
  const [globalFilter, setGlobalFilter] = useState('')
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  // Keep filters and pagination when a responsive table changes its view preference key.
  const storedMode = useMemo(
    () => readStoredViewMode(viewModeStorageKey, defaultViewMode),
    [viewModeStorageKey, defaultViewMode],
  )
  const [viewModes, setViewModes] = useState<Record<string, DataTableViewMode>>({})
  const viewKey = viewModeStorageKey ?? ''
  const viewMode = viewModes[viewKey] ?? storedMode

  const supportsCards = Boolean(renderCard)
  const activeViewMode: DataTableViewMode = supportsCards ? viewMode : 'table'

  const handleViewModeChange = (nextMode: DataTableViewMode) => {
    setViewModes((modes) => ({ ...modes, [viewKey]: nextMode }))
    if (viewModeStorageKey && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(viewModeStorageKey, nextMode)
      } catch {
        // Ignore storage access errors in restricted environments.
      }
    }
  }

  const table = useReactTable({
    data,
    columns,
    enableRowSelection,
    getRowId,
    state: {
      sorting,
      columnFilters,
      globalFilter,
      columnVisibility,
      rowSelection,
    },
    initialState: {
      pagination: {
        pageSize: initialPageSize,
      },
    },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onGlobalFilterChange: setGlobalFilter,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
  })

  const rows = table.getRowModel().rows

  return (
    <div className="flex flex-1 flex-col gap-4">
      <DataTableToolbar
        table={table}
        searchKey={searchKey}
        searchPlaceholder={searchPlaceholder}
        filters={filters}
        extraActions={extraToolbarActions}
        supportsCards={supportsCards}
        viewMode={activeViewMode}
        onViewModeChange={handleViewModeChange}
        enableRowSelection={Boolean(enableRowSelection)}
      />

      {activeViewMode === 'cards' && renderCard ? (
        isLoading ? (
          <div className={cardGridClassName}>
            {Array.from({ length: cardSkeletonCount }).map((_, idx) => (
              <Skeleton key={`card-skeleton-${idx}`} className="h-44 rounded-xl" />
            ))}
          </div>
        ) : rows.length > 0 ? (
          <div className={cardGridClassName}>
            {rows.map((row) => (
              <Fragment key={row.id}>{renderCard(row, table)}</Fragment>
            ))}
          </div>
        ) : (
          <div className="text-muted-foreground flex h-32 items-center justify-center rounded-md border text-sm">
            {emptyMessage ?? t('table.noResults')}
          </div>
        )
      ) : (
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead key={header.id} colSpan={header.colSpan}>
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, rowIdx) => (
                  <TableRow key={`skeleton-${rowIdx}`}>
                    {columns.map((_, colIdx) => (
                      <TableCell key={`skeleton-cell-${rowIdx}-${colIdx}`}>
                        <Skeleton className="h-5 w-full min-w-12" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : rows.length > 0 ? (
                rows.map((row) => (
                  <TableRow key={row.id} data-state={row.getIsSelected() && 'selected'}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={columns.length} className="text-muted-foreground h-24 text-center">
                    {emptyMessage ?? t('table.noResults')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <DataTablePagination
        table={table}
        pageSizeOptions={pageSizeOptions}
        isCardView={activeViewMode === 'cards'}
      />
      {renderBulkActions?.(table)}
    </div>
  )
}
