import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef, type Table as ReactTable } from '@tanstack/react-table'
import {
  Activity,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Ban,
  CheckCircle2,
  ChevronDown,
  Copy,
  Laptop,
  MoreVertical,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  User,
  UserX,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { currentStatMonth, formatBytes, formatDateTime } from '@/lib/formatters'
import type {
  BatchUsersResponse,
  NodeGroup,
  NodeSummary,
  UserDetail,
  UserSessionRow,
  UserSummary,
} from '@/types/api'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { RegionFlag } from '@/components/region-flag'
import {
  DataTable,
  DataTableBulkActions,
  DataTableColumnHeader,
  type DataTableFilterConfig,
} from '@/components/data-table'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

interface CreatedUserResult {
  id: string
  proxy_username: string
  proxy_uuid: string
  proxy_password: string
  account_type: 'user' | 'relay'
}

type BatchActionPayload =
  | { user_ids: string[]; action: 'set_account_type'; account_type: 'user' | 'relay' }
  | { user_ids: string[]; action: 'enable_proxy' | 'disable_proxy' | 'delete' }

function parseOptionalPositiveInt(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { valid: true, value: null }
  }
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < 1) {
    return { valid: false, value: null }
  }
  return { valid: true, value: num }
}

export function UsersPage() {
  const { t, i18n } = useTranslation()
  const month = currentStatMonth()
  const queryClient = useQueryClient()

  const [editTarget, setEditTarget] = useState<UserSummary | null>(null)
  const [editDisplayName, setEditDisplayName] = useState('')
  const [editAccountType, setEditAccountType] = useState<'user' | 'relay'>('user')
  const [editMaxDevices, setEditMaxDevices] = useState('')
  const [editMaxConnections, setEditMaxConnections] = useState('')
  const [editDetailLoaded, setEditDetailLoaded] = useState(false)
  const [nodeIds, setNodeIds] = useState<string[]>([])
  const [groupIds, setGroupIds] = useState<string[]>([])
  const [sessionTarget, setSessionTarget] = useState<UserSummary | null>(null)
  const [kickTarget, setKickTarget] = useState<UserSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserSummary | null>(null)
  const [bulkDeleteState, setBulkDeleteState] = useState<{
    ids: string[]
    resetSelection: () => void
  } | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [accountType, setAccountType] = useState<'relay' | 'user'>('relay')
  const [proxyUsername, setProxyUsername] = useState('')
  const [proxyUuid, setProxyUuid] = useState('')
  const [proxyPassword, setProxyPassword] = useState('')
  const [createMaxDevices, setCreateMaxDevices] = useState('')
  const [createMaxConnections, setCreateMaxConnections] = useState('')
  const [createNodeIds, setCreateNodeIds] = useState<string[]>([])
  const [createdUser, setCreatedUser] = useState<CreatedUserResult | null>(null)

  const { data: users = [], isLoading } = useQuery({
    queryKey: ['users', month],
    queryFn: () => api.get<UserSummary[]>(`/api/v1/users?month=${month}`),
    refetchInterval: 5000,
  })

  const { data: userSessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ['user-sessions', sessionTarget?.id],
    queryFn: () => api.get<UserSessionRow[]>(`/api/v1/users/${sessionTarget?.id ?? ''}/sessions`),
    enabled: sessionTarget !== null,
    refetchInterval: 3000,
  })

  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes-list'],
    queryFn: () => api.get<NodeSummary[]>('/api/v1/nodes'),
  })

  const { data: groups = [] } = useQuery({
    queryKey: ['node-groups-list'],
    queryFn: () => api.get<NodeGroup[]>('/api/v1/node-groups'),
  })

  const openEditModal = async (u: UserSummary) => {
    setEditTarget(u)
    setEditDisplayName(u.display_name)
    setEditAccountType(u.account_type)
    setEditMaxDevices(u.max_devices !== null ? String(u.max_devices) : '')
    setEditMaxConnections(u.max_connections !== null ? String(u.max_connections) : '')
    setEditDetailLoaded(false)
    setNodeIds([])
    setGroupIds([])
    try {
      const detail = await api.get<UserDetail>(`/api/v1/users/${u.id}`)
      setEditDisplayName(detail.display_name)
      setEditAccountType(detail.account_type)
      setEditMaxDevices(detail.max_devices !== null ? String(detail.max_devices) : '')
      setEditMaxConnections(detail.max_connections !== null ? String(detail.max_connections) : '')
      setNodeIds(detail.node_ids)
      setGroupIds(detail.group_ids)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setEditDetailLoaded(true)
    }
  }

  const saveEditMutation = useMutation({
    mutationFn: async (target: UserSummary) => {
      const parsedDevices = parseOptionalPositiveInt(editMaxDevices)
      const parsedConns = parseOptionalPositiveInt(editMaxConnections)
      if (!parsedDevices.valid || !parsedConns.valid) {
        throw new Error(t('users.limits.invalidPositiveInt'))
      }

      const trimmedName = editDisplayName.trim()
      const limitsChanged =
        parsedDevices.value !== target.max_devices || parsedConns.value !== target.max_connections
      if (
        trimmedName !== target.display_name ||
        editAccountType !== target.account_type ||
        limitsChanged
      ) {
        await api.patch(`/api/v1/users/${target.id}`, {
          display_name: trimmedName,
          account_type: editAccountType,
          max_devices: parsedDevices.value,
          max_connections: parsedConns.value,
        })
      }
      if (!target.proxy_enabled) {
        await api.post(`/api/v1/users/${target.id}/approve`, {
          node_ids: nodeIds,
          group_ids: groupIds,
        })
      } else {
        await api.put(`/api/v1/users/${target.id}/grants`, {
          node_ids: nodeIds,
          group_ids: groupIds,
        })
      }
    },
    onSuccess: (_data, target) => {
      setEditTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-overview'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(target.proxy_enabled ? t('users.toasts.grantsUpdated') : t('users.toasts.approved'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const toggleProxyMutation = useMutation({
    mutationFn: ({ id, proxy_enabled }: { id: string; proxy_enabled: boolean }) =>
      api.patch(`/api/v1/users/${id}`, { proxy_enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('users.toasts.statusUpdated'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const toggleAccountTypeMutation = useMutation({
    mutationFn: ({ id, account_type }: { id: string; account_type: 'user' | 'relay' }) =>
      api.patch(`/api/v1/users/${id}`, { account_type }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-overview'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(
        t('users.toasts.accountTypeUpdated', {
          type:
            variables.account_type === 'relay'
              ? t('users.accountTypes.relay')
              : t('users.accountTypes.user'),
        }),
      )
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const kickMutation = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/users/${id}/kick`),
    onSuccess: () => {
      setKickTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('users.toasts.kickDispatched'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const kickIpMutation = useMutation({
    mutationFn: ({ userId, nodeId, clientIp }: { userId: string; nodeId: string; clientIp: string }) =>
      api.post(`/api/v1/users/${userId}/kick`, { node_id: nodeId, client_ip: clientIp }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['user-sessions', variables.userId] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('users.sessionsDialog.ipKicked', { ip: variables.clientIp }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/v1/users/${id}`),
    onSuccess: () => {
      setDeleteTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-overview'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(t('users.toasts.deleted'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const batchMutation = useMutation({
    mutationFn: (payload: BatchActionPayload) => api.post<BatchUsersResponse>('/api/v1/users/batch', payload),
    onSuccess: (res, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-overview'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-users'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      if (variables.action === 'set_account_type') {
        toast.success(
          t('users.toasts.batchAccountType', {
            count: res.affected_count,
            type:
              variables.account_type === 'relay'
                ? t('users.accountTypes.relay')
                : t('users.accountTypes.user'),
          }),
        )
      } else if (variables.action === 'enable_proxy') {
        toast.success(
          t('users.toasts.batchEnabled', { count: res.affected_count, nodes: res.notified_nodes }),
        )
      } else if (variables.action === 'disable_proxy') {
        toast.success(
          t('users.toasts.batchDisabled', { count: res.affected_count, nodes: res.notified_nodes }),
        )
      } else {
        setBulkDeleteState(null)
        toast.success(
          t('users.toasts.batchDeleted', { count: res.affected_count, nodes: res.notified_nodes }),
        )
      }
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const createUserMutation = useMutation({
    mutationFn: () => {
      const parsedDevices = parseOptionalPositiveInt(createMaxDevices)
      const parsedConns = parseOptionalPositiveInt(createMaxConnections)
      if (!parsedDevices.valid || !parsedConns.valid) {
        throw new Error(t('users.limits.invalidPositiveInt'))
      }
      return api.post<CreatedUserResult>('/api/v1/users', {
        display_name: displayName.trim(),
        account_type: accountType,
        proxy_username: proxyUsername.trim() || undefined,
        proxy_uuid: proxyUuid.trim() || undefined,
        proxy_password: proxyPassword || undefined,
        max_devices: parsedDevices.value ?? undefined,
        max_connections: parsedConns.value ?? undefined,
        node_ids: createNodeIds,
      })
    },
    onSuccess: (res) => {
      setCreatedUser(res)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(
        t('users.toasts.accountCreated', {
          type: res.account_type === 'relay' ? t('users.accountTypes.relay') : t('users.accountTypes.user'),
          username: res.proxy_username,
        }),
      )
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const columns = useMemo<ColumnDef<UserSummary>[]>(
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
        accessorKey: 'proxy_username',
        meta: { label: t('users.columns.proxyUsername') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.proxyUsername')} />
        ),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.proxy_username}</span>,
      },
      {
        id: 'user',
        accessorFn: (row) => `${row.display_name} ${row.email ?? ''}`,
        meta: { label: t('users.columns.user') },
        header: ({ column }) => <DataTableColumnHeader column={column} title={t('users.columns.user')} />,
        cell: ({ row }) => {
          const u = row.original
          return (
            <div className="flex items-center gap-2.5">
              <Avatar className="size-7">
                <AvatarImage src={u.avatar_url ?? undefined} alt={u.display_name} referrerPolicy="no-referrer" />
                <AvatarFallback className="text-[10px]">
                  {u.display_name.slice(0, 2).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <div className="truncate font-medium">{u.display_name}</div>
                <div className="text-muted-foreground truncate text-xs">{u.email ?? '—'}</div>
              </div>
            </div>
          )
        },
      },
      {
        accessorKey: 'account_type',
        meta: { label: t('users.columns.accountType') },
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.accountType')} />
        ),
        cell: ({ row }) => {
          const u = row.original
          const isRelay = u.account_type === 'relay'
          const nextType: 'user' | 'relay' = isRelay ? 'user' : 'relay'
          const tooltip = isRelay ? t('users.actions.switchToUser') : t('users.actions.switchToRelay')
          const isUpdating =
            toggleAccountTypeMutation.isPending && toggleAccountTypeMutation.variables.id === u.id
          return (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ms-2 h-8 gap-2 px-2 font-normal"
              disabled={isUpdating}
              title={tooltip}
              aria-label={tooltip}
              onClick={() => {
                toggleAccountTypeMutation.mutate({ id: u.id, account_type: nextType })
              }}
            >
              {isRelay ? (
                <ArrowLeftRight className="text-muted-foreground size-4" />
              ) : (
                <User className="text-muted-foreground size-4" />
              )}
              <span>{isRelay ? t('users.accountTypes.relay') : t('users.accountTypes.user')}</span>
            </Button>
          )
        },
      },
      {
        id: 'proxy_access',
        accessorFn: (row) => (row.proxy_enabled ? 'enabled' : 'pending'),
        meta: { label: t('users.columns.proxyAccess') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.proxyAccess')} />
        ),
        filterFn: (row, id, value: string[]) => value.includes(String(row.getValue(id))),
        cell: ({ row }) => {
          const enabled = row.original.proxy_enabled
          return (
            <Badge variant={enabled ? 'success' : 'warning'}>
              {enabled ? t('users.accessStates.enabled') : t('users.accessStates.pending')}
            </Badge>
          )
        },
      },
      {
        accessorKey: 'granted_node_count',
        meta: { label: t('users.columns.grantedNodes') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.grantedNodes')} />
        ),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.granted_node_count}</span>,
      },
      {
        id: 'active_devices',
        accessorFn: (row) => row.active_devices,
        meta: { label: t('users.columns.activeDevices') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.activeDevices')} />
        ),
        cell: ({ row }) => {
          const u = row.original
          const overLimit = u.max_devices !== null && u.active_devices > u.max_devices
          const atLimit = u.max_devices !== null && u.active_devices === u.max_devices
          const toneClass = overLimit
            ? 'text-destructive border-destructive/50 bg-destructive/10'
            : atLimit
              ? 'text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10'
              : u.active_devices > 0
                ? 'text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
                : 'text-muted-foreground border-transparent'
          return (
            <button
              type="button"
              onClick={() => {
                setSessionTarget(u)
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs transition-colors hover:bg-muted ${toneClass}`}
              title={t('users.sessionsDialog.title', { name: u.display_name })}
            >
              <Laptop className="size-3.5 shrink-0" />
              <span>
                {u.active_devices} / {u.max_devices ?? '∞'}
              </span>
            </button>
          )
        },
      },
      {
        id: 'active_connections',
        accessorFn: (row) => row.active_connections,
        meta: { label: t('users.columns.activeConnections') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.activeConnections')} />
        ),
        cell: ({ row }) => {
          const u = row.original
          const overLimit = u.max_connections !== null && u.active_connections > u.max_connections
          const nearLimit =
            !overLimit &&
            u.max_connections !== null &&
            u.active_connections >= Math.ceil(u.max_connections * 0.9)
          const toneClass = overLimit
            ? 'text-destructive font-semibold'
            : nearLimit
              ? 'text-amber-600 dark:text-amber-400 font-medium'
              : u.active_connections > 0
                ? 'text-foreground'
                : 'text-muted-foreground'
          return (
            <button
              type="button"
              onClick={() => {
                setSessionTarget(u)
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 font-mono text-xs hover:underline ${toneClass}`}
            >
              <Activity className="size-3.5 shrink-0" />
              <span>
                {u.active_connections} / {u.max_connections ?? '∞'}
              </span>
            </button>
          )
        },
      },
      {
        id: 'month_traffic',
        accessorFn: (row) => row.month_uplink_bytes + row.month_downlink_bytes,
        meta: { label: t('users.columns.monthTraffic') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('users.columns.monthTraffic')} />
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
          const u = row.original
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                    <MoreVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36">
                  <DropdownMenuItem
                    disabled={toggleProxyMutation.isPending && toggleProxyMutation.variables.id === u.id}
                    onClick={() => {
                      toggleProxyMutation.mutate({ id: u.id, proxy_enabled: !u.proxy_enabled })
                    }}
                  >
                    {u.proxy_enabled ? (
                      <>
                        <Ban className="size-4 text-amber-600 dark:text-amber-400" />
                        <span>{t('users.actions.disable')}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                        <span>{t('users.actions.enable')}</span>
                      </>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      void openEditModal(u)
                    }}
                  >
                    <Pencil className="size-4" />
                    <span>{t('users.actions.edit')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setKickTarget(u)
                    }}
                  >
                    <UserX className="size-4" />
                    <span>{t('users.actions.kick')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      setDeleteTarget(u)
                    }}
                  >
                    <Trash2 className="size-4" />
                    <span>{t('users.actions.delete')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    [t, toggleAccountTypeMutation, toggleProxyMutation],
  )

  const filters = useMemo<ReadonlyArray<DataTableFilterConfig>>(
    () => [
      {
        columnId: 'proxy_access',
        title: t('users.columns.proxyAccess'),
        options: [
          { label: t('users.accessStates.enabled'), value: 'enabled' },
          { label: t('users.accessStates.pending'), value: 'pending' },
        ],
      },
      {
        columnId: 'account_type',
        title: t('users.columns.accountType'),
        options: [
          { label: t('users.accountTypes.user'), value: 'user' },
          { label: t('users.accountTypes.relay'), value: 'relay' },
        ],
      },
    ],
    [t],
  )

  const renderBulkActions = (table: ReactTable<UserSummary>) => {
    const selectedIds = table.getFilteredSelectedRowModel().rows.map((r) => r.original.id)
    return (
      <DataTableBulkActions table={table} entityName={t('users.entityName')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" className="h-8 gap-1" disabled={batchMutation.isPending}>
              <ArrowLeftRight className="size-3.5" />
              <span>{t('users.bulk.accountType')}</span>
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            <DropdownMenuItem
              onClick={() => {
                batchMutation.mutate(
                  { user_ids: selectedIds, action: 'set_account_type', account_type: 'user' },
                  {
                    onSuccess: () => {
                      table.resetRowSelection()
                    },
                  },
                )
              }}
            >
              <User className="size-4" />
              <span>{t('users.bulk.setAsUser')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                batchMutation.mutate(
                  { user_ids: selectedIds, action: 'set_account_type', account_type: 'relay' },
                  {
                    onSuccess: () => {
                      table.resetRowSelection()
                    },
                  },
                )
              }}
            >
              <ArrowLeftRight className="size-4" />
              <span>{t('users.bulk.setAsRelay')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1"
          disabled={batchMutation.isPending}
          onClick={() => {
            batchMutation.mutate(
              { user_ids: selectedIds, action: 'enable_proxy' },
              {
                onSuccess: () => {
                  table.resetRowSelection()
                },
              },
            )
          }}
        >
          <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>{t('users.bulk.enable')}</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1"
          disabled={batchMutation.isPending}
          onClick={() => {
            batchMutation.mutate(
              { user_ids: selectedIds, action: 'disable_proxy' },
              {
                onSuccess: () => {
                  table.resetRowSelection()
                },
              },
            )
          }}
        >
          <Ban className="size-3.5 text-amber-600 dark:text-amber-400" />
          <span>{t('users.bulk.disable')}</span>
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
          <span>{t('users.bulk.delete')}</span>
        </Button>
      </DataTableBulkActions>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('users.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('users.subtitle')}</p>
        </div>
        <Button
          onClick={() => {
            setCreatedUser(null)
            setDisplayName('')
            setAccountType('relay')
            setProxyUsername('')
            setProxyUuid('')
            setProxyPassword('')
            setCreateMaxDevices('')
            setCreateMaxConnections('')
            setCreateNodeIds([])
            setCreateOpen(true)
          }}
        >
          <Plus className="size-4" />
          <span>{t('users.createRelayBtn')}</span>
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={users}
        isLoading={isLoading}
        searchPlaceholder={t('users.searchPlaceholder')}
        filters={filters}
        enableRowSelection
        getRowId={(row) => row.id}
        renderBulkActions={renderBulkActions}
      />

      {/* Edit User & Node Grants Dialog */}
      <Dialog
        open={editTarget !== null}
        onOpenChange={(o) => {
          if (!o) {
            setEditTarget(null)
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4" />
              <span>
                {editTarget?.proxy_enabled ? t('users.grantsDialog.editTitle') : t('users.grantsDialog.approveTitle')}
              </span>
            </DialogTitle>
            <DialogDescription>
              {editTarget?.proxy_username}
              {editTarget?.email ? ` · ${editTarget.email}` : ''}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label>{t('users.grantsDialog.displayName')}</Label>
                <Input
                  value={editDisplayName}
                  onChange={(e) => {
                    setEditDisplayName(e.target.value)
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('users.grantsDialog.accountType')}</Label>
                <Select
                  value={editAccountType}
                  onValueChange={(v) => {
                    setEditAccountType(v as 'user' | 'relay')
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="user">{t('users.accountTypes.user')}</SelectItem>
                    <SelectItem value="relay">{t('users.accountTypes.relay')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label>{t('users.limits.maxDevices')}</Label>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={editMaxDevices}
                  onChange={(e) => {
                    setEditMaxDevices(e.target.value)
                  }}
                  placeholder={t('users.limits.unlimitedPlaceholder')}
                />
              </div>
              <div className="space-y-1">
                <Label>{t('users.limits.maxConnections')}</Label>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={editMaxConnections}
                  onChange={(e) => {
                    setEditMaxConnections(e.target.value)
                  }}
                  placeholder={t('users.limits.unlimitedPlaceholder')}
                />
              </div>
            </div>

            {!editDetailLoaded ? (
              <div className="text-muted-foreground py-4 text-center text-xs">
                {t('users.grantsDialog.loadingDetails')}
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <div className="text-muted-foreground text-xs font-medium uppercase">
                    {t('users.grantsDialog.directNodes')}
                  </div>
                  <div className="max-h-36 space-y-2 overflow-y-auto rounded-md border p-2">
                    {nodes.length === 0 ? (
                      <div className="text-muted-foreground py-2 text-center text-xs">
                        {t('users.grantsDialog.noNodes')}
                      </div>
                    ) : (
                      nodes.map((n) => (
                        <label key={n.id} className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox
                            checked={nodeIds.includes(n.id)}
                            onCheckedChange={(checked) => {
                              setNodeIds((prev) =>
                                checked ? [...prev, n.id] : prev.filter((id) => id !== n.id),
                              )
                            }}
                          />
                          <RegionFlag region={n.region} />
                          <span>{n.name}</span>
                        </label>
                      ))
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-muted-foreground text-xs font-medium uppercase">
                    {t('users.grantsDialog.nodeGroups')}
                  </div>
                  <div className="max-h-36 space-y-2 overflow-y-auto rounded-md border p-2">
                    {groups.length === 0 ? (
                      <div className="text-muted-foreground py-2 text-center text-xs">
                        {t('users.grantsDialog.noGroups')}
                      </div>
                    ) : (
                      groups.map((g) => (
                        <label key={g.id} className="flex cursor-pointer items-center gap-2 text-sm">
                          <Checkbox
                            checked={groupIds.includes(g.id)}
                            onCheckedChange={(checked) => {
                              setGroupIds((prev) =>
                                checked ? [...prev, g.id] : prev.filter((id) => id !== g.id),
                              )
                            }}
                          />
                          <span>{g.name}</span>
                        </label>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setEditTarget(null)
              }}
            >
              {t('common.cancel')}
            </Button>
            {editTarget && (
              <Button
                disabled={!editDetailLoaded || !editDisplayName.trim() || saveEditMutation.isPending}
                onClick={() => {
                  saveEditMutation.mutate(editTarget)
                }}
              >
                {editTarget.proxy_enabled ? t('users.grantsDialog.saveBtn') : t('users.grantsDialog.approveBtn')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Relay / Bridge User Dialog */}
      <Dialog
        open={createOpen}
        onOpenChange={(o) => {
          setCreateOpen(o)
          if (!o) {
            setCreatedUser(null)
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('users.createDialog.title')}</DialogTitle>
            <DialogDescription>{t('users.createDialog.desc')}</DialogDescription>
          </DialogHeader>

          {createdUser ? (
            <div className="space-y-3 rounded-md border p-3 text-sm">
              <div className="font-medium text-emerald-600 dark:text-emerald-400">
                {t('users.createDialog.createdBadge', { type: createdUser.account_type })}
              </div>
              <div className="space-y-1 font-mono text-xs">
                <div>
                  {t('users.createDialog.usernameLabel')}: {createdUser.proxy_username}
                </div>
                <div>
                  {t('users.createDialog.uuidLabel')}: {createdUser.proxy_uuid}
                </div>
                <div>
                  {t('users.createDialog.passwordLabel')}: {createdUser.proxy_password}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(
                    `username=${createdUser.proxy_username}\nuuid=${createdUser.proxy_uuid}\npassword=${createdUser.proxy_password}`,
                  )
                  toast.success(t('users.createDialog.copiedCredentials'))
                }}
              >
                <Copy className="size-3.5" />
                <span>{t('users.createDialog.copyCredentials')}</span>
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t('users.createDialog.displayName')}</Label>
                  <Input
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value)
                    }}
                    placeholder="cn-sha-02 -> jp-hnd-01 relay"
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t('users.createDialog.accountType')}</Label>
                  <Select
                    value={accountType}
                    onValueChange={(v) => {
                      setAccountType(v as 'relay' | 'user')
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="relay">{t('users.createDialog.typeRelay')}</SelectItem>
                      <SelectItem value="user">{t('users.createDialog.typeUser')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t('users.createDialog.proxyUsernameOpt')}</Label>
                  <Input
                    value={proxyUsername}
                    onChange={(e) => {
                      setProxyUsername(e.target.value)
                    }}
                    placeholder="relay_cn_sha_02"
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t('users.createDialog.proxyUuidOpt')}</Label>
                  <Input
                    value={proxyUuid}
                    onChange={(e) => {
                      setProxyUuid(e.target.value)
                    }}
                    placeholder={t('users.createDialog.proxyUuidPlaceholder')}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label>{t('users.createDialog.proxyPasswordOpt')}</Label>
                <Input
                  value={proxyPassword}
                  onChange={(e) => {
                    setProxyPassword(e.target.value)
                  }}
                  placeholder={t('users.createDialog.proxyPasswordPlaceholder')}
                />
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>{t('users.limits.maxDevices')}</Label>
                  <Input
                    type="number"
                    min={1}
                    step={1}
                    value={createMaxDevices}
                    onChange={(e) => {
                      setCreateMaxDevices(e.target.value)
                    }}
                    placeholder={t('users.limits.unlimitedPlaceholder')}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t('users.limits.maxConnections')}</Label>
                  <Input
                    type="number"
                    min={1}
                    step={1}
                    value={createMaxConnections}
                    onChange={(e) => {
                      setCreateMaxConnections(e.target.value)
                    }}
                    placeholder={t('users.limits.unlimitedPlaceholder')}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>{t('users.createDialog.authorizedNodes')}</Label>
                <div className="max-h-36 space-y-2 overflow-y-auto rounded-md border p-2">
                  {nodes.length === 0 ? (
                    <div className="text-muted-foreground py-2 text-center text-xs">
                      {t('users.grantsDialog.noNodes')}
                    </div>
                  ) : (
                    nodes.map((n) => (
                      <label key={n.id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={createNodeIds.includes(n.id)}
                          onCheckedChange={(checked) => {
                            setCreateNodeIds((prev) =>
                              checked ? [...prev, n.id] : prev.filter((id) => id !== n.id),
                            )
                          }}
                        />
                        <span>{n.name}</span>
                      </label>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            {createdUser ? (
              <Button
                onClick={() => {
                  setCreateOpen(false)
                }}
              >
                {t('common.done')}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCreateOpen(false)
                  }}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={!displayName.trim() || createUserMutation.isPending}
                  onClick={() => {
                    createUserMutation.mutate()
                  }}
                >
                  {t('users.createDialog.createBtn')}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Kick Connections Confirm */}
      <ConfirmDialog
        open={kickTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setKickTarget(null)
        }}
        title={t('users.kickConfirmTitle', { name: kickTarget?.display_name ?? '' })}
        desc={t('users.kickConfirmDesc')}
        confirmText={t('users.kickAction')}
        destructive
        isLoading={kickMutation.isPending}
        handleConfirm={() => {
          if (kickTarget) {
            kickMutation.mutate(kickTarget.id)
          }
        }}
      />

      {/* Delete User Confirm */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null)
        }}
        title={t('users.deleteConfirmTitle', { name: deleteTarget?.display_name ?? '' })}
        desc={t('users.deleteConfirmDesc')}
        confirmText={t('users.deleteAction')}
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => {
          if (deleteTarget) {
            deleteMutation.mutate(deleteTarget.id)
          }
        }}
      />

      {/* Bulk Delete Confirm */}
      <ConfirmDialog
        open={bulkDeleteState !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setBulkDeleteState(null)
        }}
        title={t('users.bulk.deleteConfirmTitle', { count: bulkDeleteState?.ids.length ?? 0 })}
        desc={t('users.bulk.deleteConfirmDesc')}
        confirmText={t('users.bulk.deleteConfirmBtn')}
        destructive
        isLoading={batchMutation.isPending}
        handleConfirm={() => {
          if (bulkDeleteState) {
            batchMutation.mutate(
              { user_ids: bulkDeleteState.ids, action: 'delete' },
              {
                onSuccess: () => {
                  bulkDeleteState.resetSelection()
                },
              },
            )
          }
        }}
      />

      {/* Active Devices & Sessions Dialog */}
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
              <span>{t('users.sessionsDialog.title', { name: sessionTarget?.display_name ?? '' })}</span>
            </DialogTitle>
            <DialogDescription>
              {sessionTarget?.proxy_username} · {t('users.sessionsDialog.desc')}
            </DialogDescription>
          </DialogHeader>

          {sessionsLoading ? (
            <div className="text-muted-foreground py-8 text-center text-sm">
              {t('users.grantsDialog.loadingDetails')}
            </div>
          ) : userSessions.length === 0 ? (
            <div className="text-muted-foreground rounded-md border py-8 text-center text-sm">
              {t('users.sessionsDialog.empty')}
            </div>
          ) : (
            <div className="max-h-80 overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('users.sessionsDialog.node')}</TableHead>
                    <TableHead>{t('users.sessionsDialog.clientIp')}</TableHead>
                    <TableHead>{t('users.sessionsDialog.connections')}</TableHead>
                    <TableHead>{t('users.sessionsDialog.lastSeen')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {userSessions.map((sess) => (
                    <TableRow key={`${sess.node_id}-${sess.client_ip}`}>
                      <TableCell className="font-medium">{sess.node_name}</TableCell>
                      <TableCell className="font-mono text-xs">{sess.client_ip || '—'}</TableCell>
                      <TableCell className="font-mono text-xs">{sess.connection_count}</TableCell>
                      <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                        {formatDateTime(sess.last_seen_at, i18n.language)}
                      </TableCell>
                      <TableCell className="text-right">
                        {sess.client_ip ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:text-destructive h-7 px-2 text-xs"
                            disabled={kickIpMutation.isPending}
                            onClick={() => {
                              if (!sessionTarget) return
                              kickIpMutation.mutate({
                                userId: sessionTarget.id,
                                nodeId: sess.node_id,
                                clientIp: sess.client_ip,
                              })
                            }}
                          >
                            <UserX className="size-3.5" />
                            <span>{t('users.sessionsDialog.kickIp')}</span>
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setSessionTarget(null)
              }}
            >
              {t('common.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
