import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef, type Table as ReactTable } from '@tanstack/react-table'
import { Boxes, MoreVertical, Pencil, Plus, Server, Trash2, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatDateTime } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { NodeGroup, NodeSummary } from '@/types/api'
import { ConfirmDialog } from '@/components/confirm-dialog'
import {
  DataTable,
  DataTableBulkActions,
  DataTableColumnHeader,
} from '@/components/data-table'
import { NodeGroupCard } from '@/components/node-group-card'
import {
  NodeGroupEditorDialog,
  type NodeGroupEditorMode,
  NodeGroupUsersDialog,
} from '@/components/node-group-dialogs'
import { RegionFlag } from '@/components/region-flag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

interface BatchNodeGroupsResponse {
  affected_count: number
  notified_nodes: number
}

interface EditorState {
  mode: NodeGroupEditorMode
  group: NodeGroup | null
}

const MAX_TABLE_PREVIEW_MEMBERS = 4

export function NodeGroupsPage() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()

  const [editorState, setEditorState] = useState<EditorState | null>(null)
  const [usersTarget, setUsersTarget] = useState<NodeGroup | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NodeGroup | null>(null)
  const [bulkDeleteState, setBulkDeleteState] = useState<{
    ids: string[]
    resetSelection: () => void
  } | null>(null)

  const { data: groups = [], isLoading: groupsLoading } = useQuery({
    queryKey: ['node-groups'],
    queryFn: () => api.get<NodeGroup[]>('/api/v1/node-groups'),
  })

  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes-for-groups'],
    queryFn: () => api.get<NodeSummary[]>('/api/v1/nodes'),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete<undefined>(`/api/v1/node-groups/${id}`),
    onSuccess: () => {
      setDeleteTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['node-groups'] })
      void queryClient.invalidateQueries({ queryKey: ['node-groups-list'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('nodeGroups.deletedToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const batchDeleteMutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<BatchNodeGroupsResponse>('/api/v1/node-groups/batch', {
        group_ids: ids,
        action: 'delete',
      }),
    onSuccess: (res) => {
      toast.success(
        t('nodeGroups.bulk.deletedToast', {
          count: res.affected_count,
          nodes: res.notified_nodes,
        }),
      )
      bulkDeleteState?.resetSelection()
      setBulkDeleteState(null)
      void queryClient.invalidateQueries({ queryKey: ['node-groups'] })
      void queryClient.invalidateQueries({ queryKey: ['node-groups-list'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const columns = useMemo<ColumnDef<NodeGroup>[]>(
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
        accessorFn: (row) =>
          `${row.name} ${row.description} ${row.members.map((m) => `${m.name} ${m.region} ${m.location}`).join(' ')}`,
        meta: { label: t('nodeGroups.columns.name') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodeGroups.columns.name')} />
        ),
        cell: ({ row }) => {
          const g = row.original
          return (
            <div className="flex items-start gap-2.5">
              <Boxes className="text-muted-foreground mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setEditorState({ mode: 'edit', group: g })
                  }}
                  className="cursor-pointer truncate font-medium hover:underline"
                >
                  {g.name}
                </button>
                <div className="text-muted-foreground max-w-xs truncate text-xs">
                  {g.description || t('common.noDescription')}
                </div>
              </div>
            </div>
          )
        },
      },
      {
        id: 'members',
        accessorFn: (row) => row.member_count,
        meta: { label: t('nodeGroups.columns.members') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodeGroups.columns.members')} />
        ),
        cell: ({ row }) => {
          const g = row.original
          const preview = g.members.slice(0, MAX_TABLE_PREVIEW_MEMBERS)
          const overflow = Math.max(0, g.members.length - preview.length)
          const onlineCount = g.members.filter((m) => m.status === 'online').length
          return (
            <button
              type="button"
              onClick={() => {
                setEditorState({ mode: 'members', group: g })
              }}
              className="group flex max-w-sm cursor-pointer flex-wrap items-center gap-1.5 text-left"
            >
              {preview.length > 0 ? (
                <>
                  {preview.map((m) => (
                    <Badge
                      key={m.id}
                      variant="outline"
                      className="group-hover:border-foreground/30 h-5 gap-1 px-1.5 text-[11px] font-normal"
                    >
                      <RegionFlag region={m.region} className="text-xs" />
                      <span className="max-w-28 truncate">{m.name}</span>
                    </Badge>
                  ))}
                  {overflow > 0 && (
                    <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[11px]">
                      +{overflow}
                    </Badge>
                  )}
                  <span className="text-muted-foreground font-mono text-[11px] whitespace-nowrap">
                    {t('nodeGroups.onlineRatio', { online: onlineCount, total: g.members.length })}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground text-xs group-hover:underline">
                  {t('nodeGroups.noMembers')}
                </span>
              )}
            </button>
          )
        },
      },
      {
        id: 'granted_user_count',
        accessorFn: (row) => row.granted_user_count,
        meta: { label: t('nodeGroups.columns.users') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodeGroups.columns.users')} />
        ),
        cell: ({ row }) => {
          const g = row.original
          return (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setUsersTarget(g)
              }}
              className={cn(
                'h-7 gap-1.5 px-2 font-mono text-xs tabular-nums',
                g.granted_user_count > 0
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/15 dark:text-emerald-400'
                  : 'text-muted-foreground border-transparent hover:border-border/60',
              )}
            >
              <Users className="size-3.5" />
              <span>{g.granted_user_count}</span>
            </Button>
          )
        },
      },
      {
        accessorKey: 'created_at',
        meta: { label: t('nodeGroups.columns.createdAt') },
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title={t('nodeGroups.columns.createdAt')} />
        ),
        cell: ({ row }) => (
          <span className="text-muted-foreground font-mono text-xs whitespace-nowrap">
            {formatDateTime(row.original.created_at, i18n.language)}
          </span>
        ),
      },
      {
        id: 'actions',
        enableHiding: false,
        header: () => <div className="text-right">{t('common.actions')}</div>,
        cell: ({ row }) => {
          const g = row.original
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                    <MoreVertical className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem
                    onClick={() => {
                      setEditorState({ mode: 'edit', group: g })
                    }}
                  >
                    <Pencil className="size-4" />
                    <span>{t('nodeGroups.actions.edit')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setEditorState({ mode: 'members', group: g })
                    }}
                  >
                    <Server className="size-4" />
                    <span>{t('nodeGroups.actions.manageMembers')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setUsersTarget(g)
                    }}
                  >
                    <Users className="size-4" />
                    <span>{t('nodeGroups.actions.manageUsers')}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      setDeleteTarget(g)
                    }}
                  >
                    <Trash2 className="size-4" />
                    <span>{t('nodeGroups.actions.delete')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
      },
    ],
    [i18n.language, t],
  )

  const renderBulkActions = (table: ReactTable<NodeGroup>) => {
    const selectedIds = table.getFilteredSelectedRowModel().rows.map((r) => r.original.id)
    return (
      <DataTableBulkActions table={table} entityName={t('nodeGroups.entityName')}>
        <Button
          size="sm"
          variant="destructive"
          className="h-8 gap-1"
          disabled={batchDeleteMutation.isPending}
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
          <span>{t('nodeGroups.bulk.delete')}</span>
        </Button>
      </DataTableBulkActions>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('nodeGroups.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('nodeGroups.subtitle')}</p>
        </div>

        <Button
          onClick={() => {
            setEditorState({ mode: 'create', group: null })
          }}
        >
          <Plus className="size-4" />
          <span>{t('nodeGroups.newGroup')}</span>
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={groups}
        isLoading={groupsLoading}
        searchPlaceholder={t('nodeGroups.searchPlaceholder')}
        emptyMessage={t('nodeGroups.empty')}
        initialPageSize={12}
        pageSizeOptions={[12, 24, 36, 48]}
        defaultViewMode="cards"
        viewModeStorageKey="ag-view-mode-node-groups"
        enableRowSelection
        getRowId={(row) => row.id}
        renderBulkActions={renderBulkActions}
        renderCard={(row) => {
          const g = row.original
          return (
            <NodeGroupCard
              group={g}
              selected={row.getIsSelected()}
              onSelectedChange={(checked) => {
                row.toggleSelected(checked)
              }}
              onEditBasic={() => {
                setEditorState({ mode: 'edit', group: g })
              }}
              onEditMembers={() => {
                setEditorState({ mode: 'members', group: g })
              }}
              onEditUsers={() => {
                setUsersTarget(g)
              }}
              onDelete={() => {
                setDeleteTarget(g)
              }}
            />
          )
        }}
      />

      <NodeGroupEditorDialog
        open={editorState !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditorState(null)
        }}
        mode={editorState?.mode ?? 'create'}
        group={editorState?.group ?? null}
        allNodes={nodes}
      />

      <NodeGroupUsersDialog
        open={usersTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setUsersTarget(null)
        }}
        group={usersTarget}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null)
        }}
        title={t('nodeGroups.deleteConfirmTitle', { name: deleteTarget?.name ?? '' })}
        desc={t('nodeGroups.deleteConfirmDesc')}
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
        title={t('nodeGroups.bulk.deleteConfirmTitle', { count: bulkDeleteState?.ids.length ?? 0 })}
        desc={t('nodeGroups.bulk.deleteConfirmDesc')}
        confirmText={t('nodeGroups.bulk.deleteConfirmBtn')}
        destructive
        isLoading={batchDeleteMutation.isPending}
        handleConfirm={() => {
          if (bulkDeleteState) {
            batchDeleteMutation.mutate(bulkDeleteState.ids)
          }
        }}
      />
    </div>
  )
}
