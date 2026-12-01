import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef, type Table as ReactTable } from '@tanstack/react-table'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Copy,
  GitBranch,
  KeyRound,
  Laptop,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { currentStatMonth, formatBytes, formatDateTime } from '@/lib/formatters'
import { formatNodeRegionSummary } from '@/lib/region'
import { cn } from '@/lib/utils'
import { useLiveMetricsStore } from '@/stores/use-live-metrics-store'
import type { BatchNodesResponse, NodeDetail, NodeSessionRow, NodeSummary } from '@/types/api'
import { AgentConfigSnippet } from '@/components/agent-config-snippet'
import { ConfirmDialog } from '@/components/confirm-dialog'
import {
  DataTable,
  DataTableBulkActions,
  DataTableColumnHeader,
  type DataTableFilterConfig,
} from '@/components/data-table'
import { NodeBasicDialog } from '@/components/node-basic-dialog'
import { RegionFlag } from '@/components/region-flag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

interface BootstrapResult {
  node_id: string
  name: string
  hmac_secret: string
}

export function NodesPage() {
  const { t, i18n } = useTranslation()
  const month = currentStatMonth()
  const liveNodes = useLiveMetricsStore((s) => s.nodes)
  const queryClient = useQueryClient()

  const [createOpen, setCreateOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<NodeSummary | null>(null)
  const [configTarget, setConfigTarget] = useState<NodeSummary | null>(null)
  const [rotateTarget, setRotateTarget] = useState<NodeSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NodeSummary | null>(null)
  const [sessionTarget, setSessionTarget] = useState<NodeSummary | null>(null)
  const [bulkDeleteState, setBulkDeleteState] = useState<{
    ids: string[]
    resetSelection: () => void
  } | null>(null)

  const { data: nodes = [], isLoading } = useQuery({
    queryKey: ['nodes', month],
    queryFn: () => api.get<NodeSummary[]>(`/api/v1/nodes?month=${month}`),
  })

  const nodeNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const n of nodes) {
      map.set(n.id, n.name)
    }
    return map
  }, [nodes])

  const { data: configDetail, isLoading: configLoading } = useQuery({
    queryKey: ['node-detail', configTarget?.id],
    queryFn: () => api.get<NodeDetail>(`/api/v1/nodes/${configTarget?.id ?? ''}`),
    enabled: configTarget !== null,
  })

  const { data: nodeSessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ['node-sessions', sessionTarget?.id],
    queryFn: () => api.get<NodeSessionRow[]>(`/api/v1/nodes/${sessionTarget?.id ?? ''}/sessions`),
    enabled: sessionTarget !== null,
    refetchInterval: sessionTarget ? 5000 : false,
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete<undefined>(`/api/v1/nodes/${id}`),
    onSuccess: () => {
      setDeleteTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(t('nodes.nodeDeleted'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const rotateMutation = useMutation({
    mutationFn: (id: string) => api.post<BootstrapResult>(`/api/v1/nodes/${id}/rotate-secret`),
    onSuccess: (res) => {
      setRotateTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['node-detail', res.node_id] })
      toast.success(t('nodes.secretRotated'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const reloadMutation = useMutation({
    mutationFn: (id: string) =>
      api.post<{ command_id: string }>(`/api/v1/nodes/${id}/commands`, {
        action: 'reload_singbox',
      }),
    onSuccess: () => {
      toast.success(t('nodes.reloadDispatched'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const batchMutation = useMutation({
    mutationFn: (payload: { node_ids: string[]; action: 'reload' | 'delete' }) =>
      api.post<BatchNodesResponse>('/api/v1/nodes/batch', payload),
    onSuccess: (res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      if (vars.action === 'reload') {
        toast.success(
          t('nodes.bulk.reloadedToast', { count: res.affected_count, nodes: res.notified_nodes }),
        )
      } else {
        setBulkDeleteState(null)
        toast.success(t('nodes.bulk.deletedToast', { count: res.affected_count }))
      }
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const kickSessionMutation = useMutation({
    mutationFn: ({ userId, nodeId, clientIp }: { userId: string; nodeId: string; clientIp: string }) =>
      api.post<Record<string, unknown>>(`/api/v1/users/${userId}/kick`, {
        node_id: nodeId,
        client_ip: clientIp,
      }),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['node-sessions', vars.nodeId] })
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      toast.success(t('nodes.sessionsDialog.ipKicked', { ip: vars.clientIp }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const columns = useMemo<ColumnDef<NodeSummary>[]>(
    () => [
      {
        id: 'select',
        enableSorting: false,
        enableHiding: false,
        header: ({ table }) => (
          <Checkbox
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && 'indeterminate')
            }
            onCheckedChange={(value) => {
              table.toggleAllPageRowsSelected(!!value)
            }}
            aria-label={t('table.selectAll')}
            className="translate-y-[2px]"
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => {
              row.toggleSelected(!!value)
            }}
            aria-label={t('table.selectRow')}
            className="translate-y-[2px]"
          />
        ),
      },
      {
        id: 'name',
        accessorFn: (row) => `${row.name} ${row.region} ${row.location} ${row.host}`,
        meta: { label: t('nodes.columns.name') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('nodes.columns.name')} />,
        cell: ({ row }) => {
          const node = row.original
          return (
            <div className="flex items-center gap-2.5">
              <div className="bg-muted/60 flex size-8 shrink-0 items-center justify-center rounded-md border text-lg">
                <RegionFlag region={node.region} showFallback />
              </div>
              <div className="min-w-0">
                <div className="truncate font-medium">
                  <Link to="/nodes/$nodeId" params={{ nodeId: node.id }} className="hover:underline">
                    {node.name}
                  </Link>
                </div>
                <div className="text-muted-foreground truncate text-xs">
                  {formatNodeRegionSummary(node.region, node.location)}
                </div>
              </div>
            </div>
          )
        },
      },
      {
        id: 'node_type',
        accessorFn: (row) => (row.parent_node_id ? 'logical' : 'physical'),
        meta: { label: t('nodes.columns.type') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('nodes.columns.type')} />,
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        cell: ({ row }) => {
          const node = row.original
          const isLogical = Boolean(node.parent_node_id)
          const parentName = node.parent_node_id ? nodeNameById.get(node.parent_node_id) : undefined
          return (
            <div className="flex items-center gap-2">
              {isLogical ? (
                <GitBranch className="text-muted-foreground size-4 shrink-0" />
              ) : (
                <Server className="text-muted-foreground size-4 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-medium">
                  {isLogical ? t('nodes.types.logical') : t('nodes.types.physical')}
                </div>
                {parentName && (
                  <div className="text-muted-foreground max-w-28 truncate text-[11px]">
                    → {parentName}
                  </div>
                )}
              </div>
            </div>
          )
        },
      },
      {
        accessorKey: 'host',
        meta: { label: t('nodes.columns.host') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('nodes.columns.host')} />,
        cell: ({ row }) => {
          const host = row.original.host
          return (
            <div className="group flex items-center gap-1">
              <span className="max-w-44 truncate font-mono text-xs" title={host}>
                {host}
              </span>
              <button
                type="button"
                aria-label={t('common.copy')}
                title={t('common.copy')}
                onClick={() => {
                  void navigator.clipboard.writeText(host)
                  toast.success(t('nodes.hostCopied'))
                }}
                className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Copy className="size-3" />
              </button>
            </div>
          )
        },
      },
      {
        id: 'status',
        accessorFn: (row) => liveNodes[row.id]?.status ?? row.status,
        meta: { label: t('nodes.columns.status') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('nodes.columns.status')} />,
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        cell: ({ row }) => {
          const status = liveNodes[row.original.id]?.status ?? row.original.status
          const variant = status === 'online' ? 'success' : status === 'degraded' ? 'warning' : 'secondary'
          const dotClass =
            status === 'online'
              ? 'bg-emerald-500'
              : status === 'degraded'
                ? 'bg-amber-500'
                : 'bg-muted-foreground/50'
          const label =
            status === 'online'
              ? t('common.online')
              : status === 'degraded'
                ? t('common.degraded')
                : t('common.offline')
          return (
            <Badge variant={variant} className="gap-1.5">
              <span className={cn('size-1.5 rounded-full', dotClass)} />
              <span>{label}</span>
            </Badge>
          )
        },
      },
      {
        id: 'cpu_ram',
        accessorFn: (row) => liveNodes[row.id]?.cpu_pct ?? row.cpu_pct,
        meta: { label: t('nodes.columns.cpuRam') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('nodes.columns.cpuRam')} />,
        cell: ({ row }) => {
          const live = liveNodes[row.original.id]
          const status = live?.status ?? row.original.status
          if (status === 'offline') {
            return <span className="text-muted-foreground font-mono text-xs">—</span>
          }
          const cpu = live?.cpu_pct ?? row.original.cpu_pct
          const mem = live?.mem_pct ?? row.original.mem_pct
          const cpuTone = cpu >= 90 ? 'text-destructive' : cpu >= 80 ? 'text-amber-600 dark:text-amber-400' : ''
          const memTone = mem >= 90 ? 'text-destructive' : mem >= 80 ? 'text-amber-600 dark:text-amber-400' : ''
          return (
            <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-tight tabular-nums">
              <span className={cpuTone}>CPU {cpu.toFixed(1)}%</span>
              <span className={cn('text-muted-foreground', memTone)}>MEM {mem.toFixed(1)}%</span>
            </div>
          )
        },
      },
      {
        id: 'active_devices',
        accessorFn: (row) => liveNodes[row.id]?.active_devices ?? row.active_devices,
        meta: { label: t('nodes.columns.activeDevices') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodes.columns.activeDevices')} />
        ),
        cell: ({ row }) => {
          const node = row.original
          const devices = liveNodes[node.id]?.active_devices ?? node.active_devices
          const toneClass =
            devices > 0
              ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
              : 'text-muted-foreground border-transparent'
          return (
            <button
              type="button"
              onClick={() => {
                setSessionTarget(node)
              }}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs transition-colors hover:bg-muted',
                toneClass,
              )}
              title={t('nodes.sessionsDialog.title', { name: node.name })}
            >
              <Laptop className="size-3.5 shrink-0" />
              <span>{devices}</span>
            </button>
          )
        },
      },
      {
        id: 'active_connections',
        accessorFn: (row) => liveNodes[row.id]?.active_connections ?? row.active_connections,
        meta: { label: t('nodes.columns.connections') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodes.columns.connections')} />
        ),
        cell: ({ row }) => {
          const node = row.original
          const connections = liveNodes[node.id]?.active_connections ?? node.active_connections
          return (
            <button
              type="button"
              onClick={() => {
                setSessionTarget(node)
              }}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 font-mono text-xs hover:underline',
                connections > 0 ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <Activity className="size-3.5 shrink-0" />
              <span>{connections}</span>
            </button>
          )
        },
      },
      {
        id: 'month_traffic',
        accessorFn: (row) => row.month_uplink_bytes + row.month_downlink_bytes,
        meta: { label: t('nodes.columns.monthTraffic') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodes.columns.monthTraffic')} />
        ),
        cell: ({ row }) => {
          const up = row.original.month_uplink_bytes
          const down = row.original.month_downlink_bytes
          return (
            <div className="flex items-center gap-2.5 font-mono text-xs whitespace-nowrap">
              <span className="font-medium">{formatBytes(up + down)}</span>
              <div className="text-muted-foreground flex flex-col gap-0.5 text-[11px] leading-none">
                <span className="inline-flex items-center gap-0.5" title={t('dataBoard.metrics.uplink')}>
                  <ArrowUp className="size-3 text-emerald-600 dark:text-emerald-400" />
                  {formatBytes(up)}
                </span>
                <span className="inline-flex items-center gap-0.5" title={t('dataBoard.metrics.downlink')}>
                  <ArrowDown className="size-3 text-sky-600 dark:text-sky-400" />
                  {formatBytes(down)}
                </span>
              </div>
            </div>
          )
        },
      },
      {
        id: 'actions',
        enableHiding: false,
        header: () => <div className="text-right">{t('common.actions')}</div>,
        cell: ({ row }) => {
          const node = row.original
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                    <MoreVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem asChild>
                    <Link to="/nodes/$nodeId" params={{ nodeId: node.id }}>
                      <SlidersHorizontal className="size-4" />
                      <span>{t('nodes.actions.configure')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setEditTarget(node)
                    }}
                  >
                    <Pencil className="size-4" />
                    <span>{t('nodes.actions.edit')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setConfigTarget(node)
                    }}
                  >
                    <KeyRound className="size-4" />
                    <span>{t('nodes.actions.credentials')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={reloadMutation.isPending && reloadMutation.variables === node.id}
                    onClick={() => {
                      reloadMutation.mutate(node.id)
                    }}
                  >
                    <RefreshCw className="size-4" />
                    <span>{t('nodes.actions.reload')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      setDeleteTarget(node)
                    }}
                  >
                    <Trash2 className="size-4" />
                    <span>{t('nodes.actions.delete')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    [liveNodes, nodeNameById, reloadMutation, t],
  )

  const filters = useMemo<ReadonlyArray<DataTableFilterConfig>>(
    () => [
      {
        columnId: 'node_type',
        title: t('nodes.columns.type'),
        options: [
          { label: t('nodes.types.physical'), value: 'physical' },
          { label: t('nodes.types.logical'), value: 'logical' },
        ],
      },
      {
        columnId: 'status',
        title: t('common.status'),
        options: [
          { label: t('common.online'), value: 'online' },
          { label: t('common.degraded'), value: 'degraded' },
          { label: t('common.offline'), value: 'offline' },
        ],
      },
    ],
    [t],
  )

  const renderBulkActions = (table: ReactTable<NodeSummary>) => {
    const selectedIds = table.getFilteredSelectedRowModel().rows.map((r) => r.original.id)
    return (
      <DataTableBulkActions table={table} entityName={t('nodes.entityName')}>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1"
          disabled={batchMutation.isPending}
          onClick={() => {
            batchMutation.mutate(
              { node_ids: selectedIds, action: 'reload' },
              {
                onSuccess: () => {
                  table.resetRowSelection()
                },
              },
            )
          }}
        >
          <RefreshCw className="size-3.5" />
          <span>{t('nodes.bulk.reload')}</span>
        </Button>

        <Button
          size="sm"
          variant="destructive"
          className="h-8 gap-1"
          disabled={batchMutation.isPending}
          onClick={() => {
            setBulkDeleteState({
              ids: selectedIds,
              resetSelection: () => {
                table.resetRowSelection()
              },
            })
          }}
        >
          <Trash2 className="size-3.5" />
          <span>{t('nodes.bulk.delete')}</span>
        </Button>
      </DataTableBulkActions>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('nodes.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('nodes.subtitle')}</p>
        </div>

        <Button
          onClick={() => {
            setCreateOpen(true)
          }}
        >
          <Plus className="size-4" />
          <span>{t('nodes.addNode')}</span>
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={nodes}
        isLoading={isLoading}
        searchPlaceholder={t('nodes.searchPlaceholder')}
        filters={filters}
        emptyMessage={t('nodes.empty')}
        enableRowSelection
        getRowId={(row) => row.id}
        renderBulkActions={renderBulkActions}
      />

      <NodeBasicDialog open={createOpen} onOpenChange={setCreateOpen} allNodes={nodes} />

      <NodeBasicDialog
        open={editTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditTarget(null)
        }}
        node={editTarget}
        allNodes={nodes}
      />

      <Dialog
        open={configTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setConfigTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('nodes.configDialogTitle', { name: configTarget?.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('nodes.configDialogDesc')}</DialogDescription>
          </DialogHeader>
          {configLoading || !configDetail ? (
            <div className="text-muted-foreground py-6 text-center text-sm">{t('common.loading')}</div>
          ) : (
            <AgentConfigSnippet
              nodeId={configDetail.id}
              hmacSecret={configDetail.hmac_secret}
              isRotating={rotateMutation.isPending}
              onRotateSecret={() => {
                if (configTarget) {
                  setRotateTarget(configTarget)
                }
              }}
            />
          )}
          <DialogFooter>
            <Button
              onClick={() => {
                setConfigTarget(null)
              }}
            >
              {t('common.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRotateTarget(null)
        }}
        title={t('nodes.rotateConfirmTitle', { name: rotateTarget?.name ?? '' })}
        desc={t('nodes.rotateConfirmDesc')}
        confirmText={t('nodes.rotateSecret')}
        destructive
        isLoading={rotateMutation.isPending}
        handleConfirm={() => {
          if (rotateTarget) {
            rotateMutation.mutate(rotateTarget.id)
          }
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null)
        }}
        title={t('nodes.deleteConfirmTitle', { name: deleteTarget?.name ?? '' })}
        desc={t('nodes.deleteConfirmDesc')}
        confirmText={t('common.delete')}
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleteTarget) {
            deleteMutation.mutate(deleteTarget.id)
          }
        }}
      />

      <ConfirmDialog
        open={bulkDeleteState !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setBulkDeleteState(null)
        }}
        title={t('nodes.bulk.deleteConfirmTitle', { count: bulkDeleteState?.ids.length ?? 0 })}
        desc={t('nodes.bulk.deleteConfirmDesc')}
        confirmText={t('nodes.bulk.deleteConfirmBtn')}
        destructive
        isLoading={batchMutation.isPending}
        handleConfirm={() => {
          if (bulkDeleteState) {
            batchMutation.mutate(
              { node_ids: bulkDeleteState.ids, action: 'delete' },
              {
                onSuccess: () => {
                  bulkDeleteState.resetSelection()
                },
              },
            )
          }
        }}
      />

      <Dialog
        open={sessionTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setSessionTarget(null)
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Laptop className="size-4" />
              <RegionFlag region={sessionTarget?.region ?? ''} />
              <span>{t('nodes.sessionsDialog.title', { name: sessionTarget?.name ?? '' })}</span>
            </DialogTitle>
            <DialogDescription>
              {sessionTarget ? formatNodeRegionSummary(sessionTarget.region, sessionTarget.location) : ''} ·{' '}
              {t('nodes.sessionsDialog.desc')}
            </DialogDescription>
          </DialogHeader>

          {sessionsLoading ? (
            <div className="text-muted-foreground py-8 text-center text-sm">{t('common.loading')}</div>
          ) : nodeSessions.length === 0 ? (
            <div className="text-muted-foreground rounded-md border py-8 text-center text-sm">
              {t('nodes.sessionsDialog.empty')}
            </div>
          ) : (
            <div className="max-h-80 overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('nodes.sessionsDialog.user')}</TableHead>
                    <TableHead>{t('nodes.sessionsDialog.clientIp')}</TableHead>
                    <TableHead>{t('nodes.sessionsDialog.connections')}</TableHead>
                    <TableHead>{t('nodes.sessionsDialog.lastSeen')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {nodeSessions.map((sess) => (
                    <TableRow key={`${sess.user_id}-${sess.client_ip}`}>
                      <TableCell>
                        <div className="font-medium">{sess.display_name}</div>
                        <div className="text-muted-foreground font-mono text-xs">{sess.proxy_username}</div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{sess.client_ip || '—'}</TableCell>
                      <TableCell className="font-mono text-xs">{sess.connection_count}</TableCell>
                      <TableCell className="text-muted-foreground text-xs">
                        {formatDateTime(sess.last_seen_at, i18n.language)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!sess.client_ip || kickSessionMutation.isPending}
                          onClick={() => {
                            if (sessionTarget && sess.client_ip) {
                              kickSessionMutation.mutate({
                                userId: sess.user_id,
                                nodeId: sessionTarget.id,
                                clientIp: sess.client_ip,
                              })
                            }
                          }}
                        >
                          {t('nodes.sessionsDialog.kickIp')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
