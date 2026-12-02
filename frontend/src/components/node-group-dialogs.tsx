import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GitBranch, Search, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import type { NodeGroup, NodeSummary, UserSummary } from '@/types/api'
import { NodeSummaryCell, UserSummaryCell } from '@/components/entity-summary-cell'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type NodeGroupEditorMode = 'create' | 'edit' | 'members'

interface NodeGroupEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: NodeGroupEditorMode
  group?: NodeGroup | null
  allNodes: ReadonlyArray<NodeSummary>
}

/**
 * Shared modal for creating a node group, editing its metadata + members, or quickly managing members.
 */
export function NodeGroupEditorDialog({
  open,
  onOpenChange,
  mode,
  group = null,
  allNodes,
}: NodeGroupEditorDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([])
  const [nodeSearch, setNodeSearch] = useState('')
  const [nodeTypeFilter, setNodeTypeFilter] = useState<'all' | 'physical' | 'logical'>('all')

  useEffect(() => {
    if (!open) {
      setNodeSearch('')
      setNodeTypeFilter('all')
      return
    }
    if (group && mode !== 'create') {
      setName(group.name)
      setDescription(group.description)
      setSelectedNodeIds(group.members.map((m) => m.id))
    } else {
      setName('')
      setDescription('')
      setSelectedNodeIds([])
    }
  }, [open, group, mode])

  const selectedSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds])

  const filteredNodes = useMemo(() => {
    const query = nodeSearch.trim().toLowerCase()
    return allNodes.filter((n) => {
      if (nodeTypeFilter === 'physical' && n.parent_node_id !== null) return false
      if (nodeTypeFilter === 'logical' && n.parent_node_id === null) return false
      if (!query) return true
      return (
        n.name.toLowerCase().includes(query) ||
        n.region.toLowerCase().includes(query) ||
        n.location.toLowerCase().includes(query) ||
        n.host.toLowerCase().includes(query)
      )
    })
  }, [allNodes, nodeSearch, nodeTypeFilter])

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (mode === 'create') {
        await api.post('/api/v1/node-groups', {
          name: name.trim(),
          description: description.trim(),
          node_ids: selectedNodeIds,
        })
        return
      }
      if (!group) throw new Error('missing target group')

      if (mode === 'edit') {
        const trimmedName = name.trim()
        const trimmedDesc = description.trim()
        if (trimmedName !== group.name || trimmedDesc !== group.description) {
          await api.patch<undefined>(`/api/v1/node-groups/${group.id}`, {
            name: trimmedName,
            description: trimmedDesc,
          })
        }
      }

      const prevSet = new Set(group.members.map((m) => m.id))
      const membersChanged =
        prevSet.size !== selectedSet.size || selectedNodeIds.some((id) => !prevSet.has(id))
      if (mode === 'members' || membersChanged) {
        await api.put<undefined>(`/api/v1/node-groups/${group.id}/members`, {
          node_ids: selectedNodeIds,
        })
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['node-groups'] })
      void queryClient.invalidateQueries({ queryKey: ['node-groups-list'] })
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      onOpenChange(false)
      if (mode === 'create') {
        toast.success(t('nodeGroups.createdToast'))
      } else if (mode === 'members') {
        toast.success(t('nodeGroups.membersUpdatedToast'))
      } else {
        toast.success(t('nodeGroups.updatedToast'))
      }
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const showMetadataFields = mode !== 'members'
  const canSubmit =
    !saveMutation.isPending && (!showMetadataFields || Boolean(name.trim()))

  const dialogTitle =
    mode === 'create'
      ? t('nodeGroups.dialogTitle')
      : mode === 'members'
        ? t('nodeGroups.membersDialogTitle', { name: group?.name ?? '' })
        : t('nodeGroups.editDialogTitle')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {showMetadataFields && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('nodeGroups.form.name')}</Label>
                <Input
                  placeholder={t('nodeGroups.form.namePlaceholder')}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value)
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('nodeGroups.form.description')}</Label>
                <Input
                  placeholder={t('nodeGroups.form.descriptionPlaceholder')}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value)
                  }}
                />
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>{t('nodeGroups.form.memberNodes')}</Label>
              <span className="text-muted-foreground font-mono text-xs">
                {t('nodeGroups.form.selectedStats', {
                  selected: selectedNodeIds.length,
                  total: allNodes.length,
                })}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-44 flex-1">
                <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
                <Input
                  value={nodeSearch}
                  onChange={(e) => {
                    setNodeSearch(e.target.value)
                  }}
                  placeholder={t('nodeGroups.form.searchNodes')}
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="bg-muted/40 inline-flex h-8 items-center rounded-md border p-0.5 text-xs">
                {(['all', 'physical', 'logical'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => {
                      setNodeTypeFilter(kind)
                    }}
                    className={cn(
                      'cursor-pointer rounded-sm px-2 py-1 text-xs transition-colors',
                      nodeTypeFilter === kind
                        ? 'bg-background text-foreground font-medium shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {kind === 'all'
                      ? t('common.all')
                      : kind === 'physical'
                        ? t('nodes.types.physical')
                        : t('nodes.types.logical')}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  disabled={filteredNodes.length === 0}
                  onClick={() => {
                    setSelectedNodeIds((prev) => {
                      const next = new Set(prev)
                      for (const n of filteredNodes) next.add(n.id)
                      return Array.from(next)
                    })
                  }}
                >
                  {t('nodeGroups.form.selectAllVisible')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  disabled={selectedNodeIds.length === 0}
                  onClick={() => {
                    setSelectedNodeIds([])
                  }}
                >
                  {t('nodeGroups.form.clearSelection')}
                </Button>
              </div>
            </div>

            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border p-2">
              {allNodes.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                  {t('nodeGroups.form.noNodesAvailable')}
                </div>
              ) : filteredNodes.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                  {t('nodeGroups.form.noMatchingNodes')}
                </div>
              ) : (
                filteredNodes.map((n) => {
                  const isLogical = Boolean(n.parent_node_id)
                  return (
                    <label
                      key={n.id}
                      className="hover:bg-muted/50 flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm transition-colors"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <Checkbox
                          checked={selectedSet.has(n.id)}
                          onCheckedChange={(checked) => {
                            setSelectedNodeIds((prev) =>
                              checked ? [...prev, n.id] : prev.filter((id) => id !== n.id),
                            )
                          }}
                        />
                        <NodeSummaryCell
                          region={n.region}
                          location={n.location}
                          name={n.name}
                          className="min-w-0 flex-1"
                        />
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={cn(
                            'size-2 rounded-full',
                            n.status === 'online'
                              ? 'bg-emerald-500'
                              : n.status === 'degraded'
                                ? 'bg-amber-500'
                                : 'bg-muted-foreground/45',
                          )}
                        />
                        <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10px] font-normal">
                          {isLogical ? (
                            <GitBranch className="size-2.5" />
                          ) : (
                            <Server className="size-2.5" />
                          )}
                          <span>
                            {isLogical ? t('nodes.types.logical') : t('nodes.types.physical')}
                          </span>
                        </Badge>
                      </div>
                    </label>
                  )
                })
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button
            disabled={!canSubmit}
            onClick={() => {
              saveMutation.mutate()
            }}
          >
            {mode === 'create' ? t('nodeGroups.createBtn') : t('nodeGroups.saveBtn')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface NodeGroupUsersDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  group: NodeGroup | null
}

/**
 * Batch authorization dialog for assigning or revoking a node group across multiple users.
 */
export function NodeGroupUsersDialog({ open, onOpenChange, group }: NodeGroupUsersDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([])
  const [userSearch, setUserSearch] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users-for-groups'],
    queryFn: () => api.get<UserSummary[]>('/api/v1/users'),
    enabled: open,
  })

  const { data: groupUserIds, isLoading: groupUsersLoading } = useQuery({
    queryKey: ['node-group-users', group?.id ?? ''],
    queryFn: () => api.get<string[]>(`/api/v1/node-groups/${group?.id ?? ''}/users`),
    enabled: open && group !== null,
  })

  useEffect(() => {
    if (!open) {
      setUserSearch('')
      setOnlySelected(false)
      return
    }
    if (groupUserIds) {
      setSelectedUserIds(groupUserIds)
    }
  }, [open, groupUserIds])

  const selectedSet = useMemo(() => new Set(selectedUserIds), [selectedUserIds])

  const filteredUsers = useMemo(() => {
    const query = userSearch.trim().toLowerCase()
    return users.filter((u) => {
      if (onlySelected && !selectedSet.has(u.id)) return false
      if (!query) return true
      return (
        u.display_name.toLowerCase().includes(query) ||
        (u.email?.toLowerCase().includes(query) ?? false) ||
        u.proxy_username.toLowerCase().includes(query)
      )
    })
  }, [users, userSearch, onlySelected, selectedSet])

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!group) throw new Error('missing target group')
      return api.put<undefined>(`/api/v1/node-groups/${group.id}/users`, {
        user_ids: selectedUserIds,
      })
    },
    onSuccess: () => {
      if (group) {
        void queryClient.invalidateQueries({ queryKey: ['node-group-users', group.id] })
      }
      void queryClient.invalidateQueries({ queryKey: ['node-groups'] })
      void queryClient.invalidateQueries({ queryKey: ['node-groups-list'] })
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('nodeGroups.usersUpdatedToast'))
      onOpenChange(false)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const isLoading = usersLoading || groupUsersLoading

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('nodeGroups.usersDialogTitle', { name: group?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('nodeGroups.usersDialogDesc')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground font-mono text-xs">
              {t('nodeGroups.form.selectedStats', {
                selected: selectedUserIds.length,
                total: users.length,
              })}
            </span>
            <label className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer items-center gap-1.5 text-xs select-none">
              <Checkbox
                checked={onlySelected}
                onCheckedChange={(checked) => {
                  setOnlySelected(!!checked)
                }}
              />
              <span>{t('nodeGroups.form.onlySelected')}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-44 flex-1">
              <Search className="text-muted-foreground pointer-events-none absolute top-2.5 left-2.5 size-3.5" />
              <Input
                value={userSearch}
                onChange={(e) => {
                  setUserSearch(e.target.value)
                }}
                placeholder={t('nodeGroups.form.searchUsers')}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                disabled={filteredUsers.length === 0}
                onClick={() => {
                  setSelectedUserIds((prev) => {
                    const next = new Set(prev)
                    for (const u of filteredUsers) next.add(u.id)
                    return Array.from(next)
                  })
                }}
              >
                {t('nodeGroups.form.selectAllVisible')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                disabled={selectedUserIds.length === 0}
                onClick={() => {
                  setSelectedUserIds([])
                }}
              >
                {t('nodeGroups.form.clearSelection')}
              </Button>
            </div>
          </div>

          <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-md border p-2">
            {isLoading ? (
              <div className="text-muted-foreground py-8 text-center text-xs">
                {t('common.loading')}
              </div>
            ) : users.length === 0 ? (
              <div className="text-muted-foreground py-8 text-center text-xs">
                {t('nodeGroups.form.noUsersAvailable')}
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="text-muted-foreground py-8 text-center text-xs">
                {t('nodeGroups.form.noMatchingUsers')}
              </div>
            ) : (
              filteredUsers.map((u) => (
                <label
                  key={u.id}
                  className="hover:bg-muted/50 flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm transition-colors"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <Checkbox
                      checked={selectedSet.has(u.id)}
                      onCheckedChange={(checked) => {
                        setSelectedUserIds((prev) =>
                          checked ? [...prev, u.id] : prev.filter((id) => id !== u.id),
                        )
                      }}
                    />
                    <UserSummaryCell
                      displayName={u.display_name}
                      email={u.email}
                      avatarUrl={u.avatar_url}
                      className="min-w-0 flex-1"
                    />
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {u.account_type === 'relay' && (
                      <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
                        {t('users.accountTypes.relay')}
                      </Badge>
                    )}
                    <Badge
                      variant={u.proxy_enabled ? 'success' : 'warning'}
                      className="h-5 px-1.5 text-[10px]"
                    >
                      {u.proxy_enabled ? t('users.accessStates.enabled') : t('users.accessStates.pending')}
                    </Badge>
                  </div>
                </label>
              ))
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              onOpenChange(false)
            }}
          >
            {t('common.cancel')}
          </Button>
          <Button
            disabled={isLoading || saveMutation.isPending}
            onClick={() => {
              saveMutation.mutate()
            }}
          >
            {t('nodeGroups.saveBtn')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
