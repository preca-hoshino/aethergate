import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Loader2, Settings2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatStatMonth, isStatementPayable } from '@/lib/billing'
import type { AdminBillingStatement, BillingStatement, BillingStatementDetail } from '@/types/api'
import { BillingLoadError } from '@/components/billing/billing-load-error'
import { StatementDetailSheet } from '@/components/billing/statement-detail-sheet'
import { StatementTable } from '@/components/billing/statement-table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const EMPTY: AdminBillingStatement[] = []

function SettlementCheckbox({ statement }: { statement: AdminBillingStatement }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const submitting = useRef(false)
  const paid = statement.status === 'paid'
  const markPaid = useMutation({
    mutationFn: () =>
      api.post<BillingStatementDetail>(`/api/v1/billing/admin/statements/${statement.id}/payments`, {}),
    onSuccess: (detail) => {
      queryClient.setQueryData(['billing-statement', 'admin', statement.id], detail)
      queryClient.setQueriesData<AdminBillingStatement[]>(
        { queryKey: ['billing-admin-statements'] },
        (rows) => rows?.map((row) => (row.id === statement.id ? { ...row, ...detail.statement } : row)),
      )
      toast.success(t('billingAdmin.markPaidSuccess'))
    },
    onError: (error) => {
      toast.error(error.message)
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] }),
        queryClient.invalidateQueries({ queryKey: ['billing-statement'] }),
        queryClient.invalidateQueries({ queryKey: ['billing-statements'] }),
      ])
    },
  })
  const label = paid ? t('billing.status.paid') : t('billingAdmin.actions.markPaid')
  if (!paid && !isStatementPayable(statement)) return <span className="text-muted-foreground">—</span>
  if (markPaid.isPending && !paid) {
    return (
      <Loader2 className="size-4 motion-safe:animate-spin" role="status" aria-label={t('common.saving')} />
    )
  }
  return (
    <Checkbox
      className="relative size-4.5 touch-manipulation after:absolute after:-inset-2 disabled:data-[state=checked]:opacity-100"
      title={label}
      aria-label={`${label} · ${statement.display_name} · ${formatStatMonth(statement.stat_month)}`}
      checked={paid}
      disabled={paid || markPaid.isPending}
      onCheckedChange={(checked) => {
        if (checked !== true || submitting.current || paid) return
        submitting.current = true
        markPaid.mutate(undefined, {
          onSettled: () => {
            submitting.current = false
          },
        })
      }}
    />
  )
}

function renderSettlement(statement: AdminBillingStatement) {
  return <SettlementCheckbox statement={statement} />
}

function buildMonthOptions() {
  const now = new Date()
  return Array.from({ length: 12 }, (_, offset) => {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
  })
}

export function BillingAdminPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate({ from: '/admin/billing' })
  const { userId, month } = useSearch({ from: '/admin/billing' })
  const [detail, setDetail] = useState<BillingStatement | null>(null)
  const [voidTarget, setVoidTarget] = useState<AdminBillingStatement | null>(null)
  const {
    data: statements = EMPTY,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['billing-admin-statements', month, userId],
    queryFn: () => {
      const params = new URLSearchParams()
      if (month) params.set('month', month)
      if (userId) params.set('user_id', userId)
      const qs = params.toString()
      return api.get<AdminBillingStatement[]>(`/api/v1/billing/admin/statements${qs ? `?${qs}` : ''}`)
    },
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  })
  const voidMutation = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/billing/admin/statements/${id}/void`, {}),
    onSuccess: () => {
      setVoidTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['billing-admin-statements'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statement'] })
      void queryClient.invalidateQueries({ queryKey: ['billing-statements'] })
      toast.success(t('billingAdmin.voidConfirm.successToast'))
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })
  const months = buildMonthOptions()
  if (month && !months.includes(month)) months.push(month)
  const owner = statements.find((row) => row.id === detail?.id)
  const settingsLabel = t('settings.sections.billing')

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">{t('nav.billingAdmin')}</h1>
          {userId && (
            <Button
              variant="secondary"
              size="sm"
              className="h-7 max-w-48 gap-1 rounded-full px-2 text-xs"
              title={t('table.clearFilters')}
              aria-label={t('table.clearFilters')}
              onClick={() => {
                void navigate({ search: { month } })
              }}
            >
              <span className="truncate">
                {statements[0]?.display_name ?? t('billingAdmin.columns.user')}
              </span>
              <X className="size-3.5" />
            </Button>
          )}
        </div>
        <Button
          asChild
          variant="outline"
          size="icon"
          className="size-8"
          title={settingsLabel}
          aria-label={settingsLabel}
        >
          <Link to="/settings" search={{ section: 'billing' }}>
            <Settings2 />
          </Link>
        </Button>
      </header>
      {isError && (
        <BillingLoadError
          retry={() => {
            void refetch()
          }}
        />
      )}
      <StatementTable
        data={statements}
        isLoading={isLoading}
        onDetails={setDetail}
        onVoid={setVoidTarget}
        renderSettlement={renderSettlement}
        toolbar={
          <Select
            value={month ?? 'all'}
            onValueChange={(value) => {
              void navigate({ search: { userId, month: value === 'all' ? undefined : value } })
            }}
          >
            <SelectTrigger
              className="h-8 w-28 px-2 text-xs whitespace-nowrap tabular-nums sm:w-32 sm:px-3"
              aria-label={t('billing.columns.month')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('billingAdmin.allMonths')}</SelectItem>
              {months.map((period) => (
                <SelectItem key={period} value={period} className="text-xs tabular-nums">
                  {period}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <StatementDetailSheet
        statementId={detail?.id ?? null}
        onOpenChange={(open) => {
          if (!open) setDetail(null)
        }}
        adminMode
        owner={owner}
      />
      <ConfirmDialog
        open={voidTarget !== null}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null)
        }}
        title={t('billingAdmin.voidConfirm.title', {
          name: voidTarget?.display_name ?? '',
          month: voidTarget ? formatStatMonth(voidTarget.stat_month) : '',
        })}
        desc={t('billingAdmin.voidConfirm.desc')}
        confirmText={t('billingAdmin.actions.void')}
        destructive
        isLoading={voidMutation.isPending}
        handleConfirm={() => {
          if (voidTarget) voidMutation.mutate(voidTarget.id)
        }}
      />
    </div>
  )
}
