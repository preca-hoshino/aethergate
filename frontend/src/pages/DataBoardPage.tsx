import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Calendar, ChevronLeft, ChevronRight, Clock, LineChart as LineChartIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api-client'
import { currentStatMonth } from '@/lib/formatters'
import type { AuthUser, DataBoardTimeSeries } from '@/types/api'
import { resolveDataBoardCapabilities } from '@/components/data-board/capabilities'
import { DataBoardChart } from '@/components/data-board/data-board-chart'
import { DataBoardFilterPanel } from '@/components/data-board/data-board-filter-panel'
import { DataBoardToolbar } from '@/components/data-board/data-board-toolbar'
import { useDataBoardModel } from '@/components/data-board/use-data-board-model'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const parts = ym.split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return currentStatMonth()
  }
  const d = new Date(year, month - 1 + deltaMonths, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function buildMonthOptions(selectedMonth: string, count = 12): string[] {
  const current = currentStatMonth()
  const months: string[] = []
  for (let i = 0; i < count; i += 1) {
    months.push(shiftYearMonth(current, -i))
  }
  if (!months.includes(selectedMonth)) {
    months.push(selectedMonth)
    months.sort((a, b) => b.localeCompare(a))
  }
  return months
}

export function DataBoardPage() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [month, setSelectedMonth] = useState<string>(() => currentStatMonth())

  const authUser = queryClient.getQueryData<AuthUser>(['auth-me'])
  const currentMonth = currentStatMonth()
  const monthOptions = useMemo(() => buildMonthOptions(month), [month])

  const { data, isLoading } = useQuery({
    queryKey: ['analytics-data-board', month],
    queryFn: () =>
      api.get<DataBoardTimeSeries>(`/api/v1/analytics/data-board?month=${month}`),
  })

  const effectiveScope = data?.scope ?? (authUser?.role === 'admin' ? 'admin' : 'self')
  const capabilities = useMemo(
    () => resolveDataBoardCapabilities(effectiveScope),
    [effectiveScope],
  )

  const model = useDataBoardModel({
    data,
    capabilities,
    locale: i18n.language,
    deletedLabel: t('common.deleted'),
    aggregateSeriesLabel: t('dataBoard.aggregateSeriesName'),
  })

  const isPendingNoData =
    capabilities.showPendingHint &&
    data !== undefined &&
    !data.proxy_enabled &&
    data.nodes.length === 0 &&
    data.points.length === 0

  if (isPendingNoData) {
    const username = data.users[0]?.proxy_username ?? authUser?.proxy_username ?? ''
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card>
          <CardHeader>
            <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Clock className="size-5" />
            </div>
            <CardTitle>{t('dataBoard.pendingTitle')}</CardTitle>
            <CardDescription>{t('dataBoard.pendingDesc', { username })}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <LineChartIcon className="size-6" />
            <span>{t('dataBoard.title')}</span>
          </h1>
          <p className="text-muted-foreground text-sm">
            {capabilities.scope === 'admin'
              ? t('dataBoard.subtitleAdmin', { month })
              : t('dataBoard.subtitleSelf', { month })}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="icon"
            title={t('dataBoard.prevMonth')}
            aria-label={t('dataBoard.prevMonth')}
            onClick={() => {
              setSelectedMonth(shiftYearMonth(month, -1))
            }}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Select
            value={month}
            onValueChange={(value) => {
              setSelectedMonth(value)
            }}
          >
            <SelectTrigger className="w-36 font-mono text-xs" aria-label={t('dataBoard.monthLabel')}>
              <Calendar className="text-muted-foreground me-1.5 size-3.5" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {monthOptions.map((m) => (
                <SelectItem key={m} value={m} className="font-mono text-xs">
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon"
            title={t('dataBoard.nextMonth')}
            aria-label={t('dataBoard.nextMonth')}
            disabled={month >= currentMonth}
            onClick={() => {
              setSelectedMonth(shiftYearMonth(month, 1))
            }}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="border-b pb-4">
          <DataBoardToolbar
            capabilities={capabilities}
            measure={model.measure}
            direction={model.direction}
            seriesBy={model.seriesBy}
            aggregateSelected={model.aggregateSelected}
            summaryTrafficTotal={model.summaryTrafficTotal}
            summaryUplinkBytes={model.summaryUplinkBytes}
            summaryDownlinkBytes={model.summaryDownlinkBytes}
            summaryPeakBps={model.summaryPeakBps}
            selectedUserCount={model.selectedUserCount}
            totalUserCount={model.totalUserCount}
            selectedNodeCount={model.selectedNodeCount}
            totalNodeCount={model.totalNodeCount}
            hasActiveFilters={model.hasActiveFilters}
            onMeasureChange={model.setMeasure}
            onDirectionChange={model.setDirection}
            onSeriesByChange={model.setSeriesBy}
            onAggregateChange={model.setAggregateSelected}
            onResetFilters={model.resetAllFilters}
          />
        </CardHeader>

        <CardContent className="pt-5">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px] xl:grid-cols-[minmax(0,1fr)_310px]">
            <DataBoardChart
              isLoading={isLoading}
              hasRawPoints={(data?.points.length ?? 0) > 0}
              month={month}
              measure={model.measure}
              chartRows={model.chartRows}
              chartSeries={model.chartSeries}
              seriesMetaMap={model.seriesMetaMap}
              bucketStatsByTs={model.bucketStatsByTs}
            />

            <DataBoardFilterPanel
              capabilities={capabilities}
              seriesBy={model.seriesBy}
              aggregateSelected={model.aggregateSelected}
              measure={model.measure}
              userItems={model.userItems}
              nodeItems={model.nodeItems}
              selectedUserCount={model.selectedUserCount}
              totalUserCount={model.totalUserCount}
              selectedNodeCount={model.selectedNodeCount}
              totalNodeCount={model.totalNodeCount}
              isUserFiltered={model.isUserFiltered}
              isNodeFiltered={model.isNodeFiltered}
              onToggleUser={model.toggleUser}
              onToggleNode={model.toggleNode}
              onSelectOnlyUser={model.selectOnlyUser}
              onSelectOnlyNode={model.selectOnlyNode}
              onSelectAllUsers={model.selectAllUsers}
              onSelectAllNodes={model.selectAllNodes}
              onClearUsers={model.clearUsers}
              onClearNodes={model.clearNodes}
              onSelectActiveUsers={model.selectActiveUsers}
              onSelectActiveNodes={model.selectActiveNodes}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
