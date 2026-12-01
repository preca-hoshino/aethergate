import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { COMMON_REGIONS, isValidRegionCode, normalizeRegionCode } from '@/lib/region'
import type { NodeSummary } from '@/types/api'
import { AgentConfigSnippet } from '@/components/agent-config-snippet'
import { RegionFlag } from '@/components/region-flag'
import { Button } from '@/components/ui/button'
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export interface NodeBasicEditable {
  id: string
  name: string
  host: string
  region: string
  location: string
  parent_node_id: string | null
}

interface BootstrapResult {
  node_id: string
  name: string
  hmac_secret: string
}

interface NodeBasicDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  node?: NodeBasicEditable | null
  allNodes: ReadonlyArray<NodeSummary>
}

export function NodeBasicDialog({ open, onOpenChange, node = null, allNodes }: NodeBasicDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const isEdit = Boolean(node)
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [region, setRegion] = useState('JP')
  const [location, setLocation] = useState('')
  const [parentNodeId, setParentNodeId] = useState<string>('physical')
  const [bootstrap, setBootstrap] = useState<BootstrapResult | null>(null)

  useEffect(() => {
    if (!open) {
      setBootstrap(null)
      return
    }
    if (node) {
      setName(node.name)
      setHost(node.host)
      const normalized = normalizeRegionCode(node.region)
      setRegion(isValidRegionCode(normalized) && normalized !== 'XX' ? normalized : '')
      setLocation(node.location)
      setParentNodeId(node.parent_node_id ?? 'physical')
    } else {
      setName('')
      setHost('')
      setRegion('JP')
      setLocation('')
      setParentNodeId('physical')
    }
  }, [open, node])

  const hasChildNodes = useMemo(
    () => (node ? allNodes.some((n) => n.parent_node_id === node.id) : false),
    [allNodes, node],
  )

  const physicalCandidates = useMemo(
    () =>
      allNodes.filter(
        (candidate) => candidate.parent_node_id === null && (!node || candidate.id !== node.id),
      ),
    [allNodes, node],
  )

  const commonRegionMatch = useMemo(() => {
    const code = normalizeRegionCode(region)
    return COMMON_REGIONS.some((r) => r.code === code) ? code : undefined
  }, [region])

  const createMutation = useMutation({
    mutationFn: () =>
      api.post<BootstrapResult>('/api/v1/nodes', {
        name: name.trim(),
        host: host.trim(),
        region: normalizeRegionCode(region),
        location: location.trim(),
        parent_node_id: parentNodeId === 'physical' ? null : parentNodeId,
      }),
    onSuccess: (res) => {
      setBootstrap(res)
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(t('nodes.nodeCreated', { name: res.name }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const updateMutation = useMutation({
    mutationFn: () => {
      if (!node) throw new Error('missing node target')
      return api.patch<undefined>(`/api/v1/nodes/${node.id}`, {
        name: name.trim(),
        host: host.trim(),
        region: normalizeRegionCode(region),
        location: location.trim(),
        parent_node_id: parentNodeId === 'physical' ? null : parentNodeId,
      })
    },
    onSuccess: () => {
      if (node) {
        void queryClient.invalidateQueries({ queryKey: ['node-detail', node.id] })
      }
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      void queryClient.invalidateQueries({ queryKey: ['analytics-data-board'] })
      toast.success(t('nodes.nodeUpdated'))
      onOpenChange(false)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const isPending = createMutation.isPending || updateMutation.isPending
  const regionValid = isValidRegionCode(region) && normalizeRegionCode(region) !== 'XX'
  const canSubmit = !isPending && Boolean(name.trim()) && Boolean(host.trim()) && regionValid

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEdit ? t('nodes.editDialogTitle') : t('nodes.dialogTitle')}</DialogTitle>
          <DialogDescription>
            {isEdit ? t('nodes.editDialogDesc') : t('nodes.dialogDesc')}
          </DialogDescription>
        </DialogHeader>

        {bootstrap ? (
          <AgentConfigSnippet
            nodeId={bootstrap.node_id}
            hmacSecret={bootstrap.hmac_secret}
            notice={t('nodes.snippetNotice')}
          />
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>{t('nodes.form.name')}</Label>
              <Input
                placeholder={t('nodes.form.namePlaceholder')}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t('nodes.form.host')}</Label>
              <Input
                placeholder={t('nodes.form.hostPlaceholder')}
                value={host}
                onChange={(e) => {
                  setHost(e.target.value)
                }}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('nodes.form.regionCode')}</Label>
                <div className="flex items-center gap-2">
                  <div className="flex h-9 w-10 shrink-0 items-center justify-center rounded-md border text-lg">
                    <RegionFlag region={region} showFallback />
                  </div>
                  <Input
                    maxLength={2}
                    placeholder={t('nodes.form.regionCodePlaceholder')}
                    className="w-16 font-mono uppercase"
                    value={region}
                    onChange={(e) => {
                      setRegion(e.target.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 2))
                    }}
                  />
                  <Select
                    value={commonRegionMatch ?? ''}
                    onValueChange={(val) => {
                      setRegion(val)
                    }}
                  >
                    <SelectTrigger className="min-w-0 flex-1">
                      <SelectValue placeholder={t('nodes.form.regionPreset')} />
                    </SelectTrigger>
                    <SelectContent>
                      {COMMON_REGIONS.map((item) => (
                        <SelectItem key={item.code} value={item.code}>
                          <span className="inline-flex items-center gap-2">
                            <RegionFlag region={item.code} className="text-base" />
                            <span className="font-mono text-xs">{item.code}</span>
                            <span>{isZh ? item.zh : item.en}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>{t('nodes.form.location')}</Label>
                <Input
                  placeholder={t('nodes.form.locationPlaceholder')}
                  value={location}
                  onChange={(e) => {
                    setLocation(e.target.value)
                  }}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t('nodes.form.nodeType')}</Label>
              <Select
                value={parentNodeId}
                disabled={hasChildNodes}
                onValueChange={setParentNodeId}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="physical">{t('nodes.form.physicalOption')}</SelectItem>
                  {physicalCandidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      <span className="inline-flex items-center gap-2">
                        <RegionFlag region={candidate.region} />
                        <span>{t('nodes.form.logicalParentOption', { name: candidate.name })}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {hasChildNodes && (
                <p className="text-muted-foreground text-xs">{t('nodes.form.hasChildrenHint')}</p>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          {bootstrap ? (
            <Button
              onClick={() => {
                onOpenChange(false)
              }}
            >
              {t('common.done')}
            </Button>
          ) : (
            <>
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
                  if (isEdit) {
                    updateMutation.mutate()
                  } else {
                    createMutation.mutate()
                  }
                }}
              >
                {isEdit ? t('common.save') : t('nodes.createNode')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
