import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, GitBranch, Laptop, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { currentStatMonth, formatCurrencyAmount } from '@/lib/formatters'
import type { AuthUser, PortalNodeUsage, PortalSummary, UserSessionRow } from '@/types/api'
import { NodeSummaryCell, UserSummaryCell } from '@/components/entity-summary-cell'
import { LiveSessionsDialog, type LiveSessionEntry } from '@/components/live-sessions-dialog'
import { PortalKpiGrid } from '@/components/portal/portal-kpi-grid'
import { PortalNodeCard } from '@/components/portal/portal-node-card'
import { PortalSubscriptionHub } from '@/components/portal/portal-subscription-hub'
import { Badge } from '@/components/ui/badge'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

type NodeSort = 'default' | 'traffic' | 'active'

function sortNodes(nodes: PortalNodeUsage[], sortBy: NodeSort): PortalNodeUsage[] {
  const list = [...nodes]
  list.sort((a, b) => {
    if (sortBy === 'traffic') {
      const diff = b.uplink_bytes + b.downlink_bytes - (a.uplink_bytes + a.downlink_bytes)
      return diff !== 0 ? diff : a.node_name.localeCompare(b.node_name)
    }
    if (sortBy === 'active') {
      const diff = b.active_connections - a.active_connections
      if (diff !== 0) return diff
      const devDiff = b.active_devices - a.active_devices
      return devDiff !== 0 ? devDiff : a.node_name.localeCompare(b.node_name)
    }
    const onlineRank = (s: string) => (s === 'online' ? 0 : s === 'degraded' ? 1 : 2)
    const rankDiff = onlineRank(a.status) - onlineRank(b.status)
    if (rankDiff !== 0) return rankDiff
    const activeDiff = b.active_connections - a.active_connections
    if (activeDiff !== 0) return activeDiff
    const trafficDiff = b.uplink_bytes + b.downlink_bytes - (a.uplink_bytes + a.downlink_bytes)
    return trafficDiff !== 0 ? trafficDiff : a.node_name.localeCompare(b.node_name)
  })
  return list
}

export function PortalPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const authUser = queryClient.getQueryData<AuthUser>(['auth-me'])
  const month = currentStatMonth()

  const [nodeSearch, setNodeSearch] = useState('')
  const [nodeSort, setNodeSort] = useState<NodeSort>('default')
  const [sessionsOpen, setSessionsOpen] = useState(false)
  const [sessionsNodeFilter, setSessionsNodeFilter] = useState<{
    nodeId: string
    nodeName: string
  } | null>(null)

  const { data: summary, isLoading } = useQuery({
    queryKey: ['portal-summary', month],
    queryFn: () => api.get<PortalSummary>(`/api/v1/portal/summary?month=${month}`),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })

  const { data: sessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ['portal-sessions'],
    queryFn: () => api.get<UserSessionRow[]>('/api/v1/portal/sessions'),
    enabled: sessionsOpen && Boolean(summary?.proxy_enabled),
  })

  const resetTokenMutation = useMutation({
    mutationFn: () => api.post<{ subscription_url: string }>('/api/v1/portal/reset-sub-token'),
    onSuccess: (res) => {
      queryClient.setQueryData<PortalSummary>(['portal-summary', month], (prev) =>
        prev ? { ...prev, subscription_url: res.subscription_url } : prev,
      )
      toast.success(t('portal.subscription.resetSuccess'))
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t('common.error'))
    },
  })

  const kickSessionMutation = useMutation({
    mutationFn: (payload: { nodeId: string; clientIp: string }) =>
      api.post('/api/v1/portal/sessions/kick', {
        node_id: payload.nodeId,
        client_ip: payload.clientIp,
      }),
    onSuccess: (_res, vars) => {
      toast.success(t('portal.sessions.kickedToast', { ip: vars.clientIp }))
      void queryClient.invalidateQueries({ queryKey: ['portal-sessions'] })
      void queryClient.invalidateQueries({ queryKey: ['portal-summary', month] })
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t('common.error'))
    },
  })

  const filteredNodes = useMemo(() => {
    const nodes = summary?.node_usage ?? []
    const q = nodeSearch.trim().toLowerCase()
    const filtered = q
      ? nodes.filter(
          (node) =>
            node.node_name.toLowerCase().includes(q) ||
            node.region.toLowerCase().includes(q) ||
            node.location.toLowerCase().includes(q),
        )
      : nodes
    return sortNodes(filtered, nodeSort)
  }, [summary?.node_usage, nodeSearch, nodeSort])

  const sessionEntries: LiveSessionEntry[] = useMemo(() => {
    const scoped = sessionsNodeFilter
      ? sessions.filter((s) => s.node_id === sessionsNodeFilter.nodeId)
      : sessions
    return scoped.map((sess) => ({
      key: `${sess.node_id}:${sess.client_ip}`,
      primaryTitle: sess.node_name,
      primarySubtitle: sess.node_location,
      primaryContent: (
        <NodeSummaryCell region={sess.node_region} location={sess.node_location} name={sess.node_name} />
      ),
      clientIp: sess.client_ip,
      connectionCount: sess.connection_count,
      lastSeenAt: sess.last_seen_at,
      canKick: true,
      onKick: () => {
        kickSessionMutation.mutate({ nodeId: sess.node_id, clientIp: sess.client_ip })
      },
    }))
  }, [sessions, sessionsNodeFilter, kickSessionMutation])

  if (isLoading || !summary) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-56" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
        </div>
        <Skeleton className="h-44 w-full rounded-xl" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
          <Skeleton className="h-44 rounded-xl" />
        </div>
      </div>
    )
  }

  if (!summary.proxy_enabled) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card>
          <CardHeader>
            <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Clock className="size-5" />
            </div>
            <CardTitle>{t('portal.pendingTitle')}</CardTitle>
            <CardDescription>{t('portal.pendingDesc', { username: summary.proxy_username })}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    )
  }

  if (summary.account_type === 'relay') {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card>
          <CardHeader>
            <div className="bg-muted text-muted-foreground mb-2 flex size-10 items-center justify-center rounded-lg">
              <GitBranch className="size-5" />
            </div>
            <CardTitle>{t('portal.relayTitle')}</CardTitle>
            <CardDescription>{t('portal.relayDesc')}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    )
  }

  const activeNodeContext = sessionsNodeFilter
    ? (summary.node_usage.find((n) => n.node_id === sessionsNodeFilter.nodeId) ?? null)
    : null

  const totalUserTraffic = summary.uplink_bytes + summary.downlink_bytes

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t('portal.title')}</h1>
        <p className="text-muted-foreground text-sm">{t('portal.subtitle', { month })}</p>
      </div>

      <PortalKpiGrid
        summary={summary}
        onOpenSessions={() => {
          setSessionsNodeFilter(null)
          setSessionsOpen(true)
        }}
      />

      {summary.machine_fees.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs">
            {t('portal.kpi.machineFees')}:
          </span>
          {summary.machine_fees.map((fee) => (
            <Badge
              key={fee.node_id}
              variant="outline"
              className="font-mono text-[11px] font-normal tabular-nums"
            >
              {t('portal.kpi.machineFeeShare', {
                name: fee.node_name,
                fee: formatCurrencyAmount(fee.fixed_fee_monthly),
                count: fee.payer_count,
                share: formatCurrencyAmount(fee.amortized_fee),
              })}
            </Badge>
          ))}
        </div>
      )}

      <PortalSubscriptionHub
        subscriptionUrl={summary.subscription_url}
        isResetting={resetTokenMutation.isPending}
        onResetToken={() => {
          resetTokenMutation.mutate()
        }}
      />

      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-base font-semibold tracking-tight">
            {t('portal.nodes.title', { count: summary.node_usage.length })}
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-44 flex-1 sm:w-48 sm:flex-initial">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                value={nodeSearch}
                onChange={(e) => {
                  setNodeSearch(e.target.value)
                }}
                placeholder={t('portal.nodes.searchPlaceholder')}
                className="h-8 ps-8 text-xs"
              />
            </div>

            <Tabs
              value={nodeSort}
              onValueChange={(v) => {
                setNodeSort(v as NodeSort)
              }}
            >
              <TabsList className="h-8">
                <TabsTrigger value="default" className="px-2.5 text-xs">
                  {t('portal.nodes.sortDefault')}
                </TabsTrigger>
                <TabsTrigger value="traffic" className="px-2.5 text-xs">
                  {t('portal.nodes.sortTraffic')}
                </TabsTrigger>
                <TabsTrigger value="active" className="px-2.5 text-xs">
                  {t('portal.nodes.sortActive')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>

        {summary.node_usage.length === 0 ? (
          <div className="text-muted-foreground rounded-xl border py-10 text-center text-sm">
            {t('portal.nodes.empty')}
          </div>
        ) : filteredNodes.length === 0 ? (
          <div className="text-muted-foreground rounded-xl border py-10 text-center text-sm">
            {t('portal.nodes.emptyFiltered')}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredNodes.map((node) => (
              <PortalNodeCard
                key={node.node_id}
                node={node}
                currency={summary.currency}
                totalUserTraffic={totalUserTraffic}
                onOpenSessions={() => {
                  setSessionsNodeFilter({ nodeId: node.node_id, nodeName: node.node_name })
                  setSessionsOpen(true)
                }}
              />
            ))}
          </div>
        )}
      </div>

      <LiveSessionsDialog
        open={sessionsOpen}
        onOpenChange={setSessionsOpen}
        title={
          <>
            <Laptop className="size-4 shrink-0" />
            <span className="truncate">
              {sessionsNodeFilter
                ? t('portal.sessions.nodeTitle', { name: sessionsNodeFilter.nodeName })
                : t('portal.sessions.title')}
            </span>
          </>
        }
        description={t('portal.sessions.desc')}
        contextSection={
          activeNodeContext ? (
            <NodeSummaryCell
              region={activeNodeContext.region}
              location={activeNodeContext.location}
              name={activeNodeContext.node_name}
              className="bg-muted/30 rounded-md border px-3 py-2"
            />
          ) : authUser ? (
            <UserSummaryCell
              displayName={authUser.display_name}
              email={authUser.email}
              avatarUrl={authUser.avatar_url}
              className="bg-muted/30 rounded-md border px-3 py-2"
            />
          ) : undefined
        }
        isLoading={sessionsLoading}
        loadingLabel={t('portal.loading')}
        emptyLabel={t('portal.sessions.empty')}
        doneLabel={t('common.done')}
        primaryColumnLabel={t('users.sessionsDialog.node')}
        clientIpLabel={t('users.sessionsDialog.clientIp')}
        connectionsLabel={t('users.sessionsDialog.connections')}
        lastSeenLabel={t('users.sessionsDialog.lastSeen')}
        actionsLabel={t('common.actions')}
        kickLabel={t('portal.sessions.kick')}
        isKicking={kickSessionMutation.isPending}
        rows={sessionEntries}
      />
    </div>
  )
}
