import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronsUpDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import {
  ALL_REGIONS,
  getRegionOption,
  isValidRegionCode,
  normalizeRegionCode,
} from '@/lib/region'
import { cn } from '@/lib/utils'
import type { NodeSummary } from '@/types/api'
import { AgentConfigSnippet } from '@/components/agent-config-snippet'
import { CurrencyCode } from '@/components/currency-code'
import { RegionFlag } from '@/components/region-flag'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export interface NodeBasicEditable {
  id: string
  name: string
  host: string
  region: string
  location: string
  parent_node_id: string | null
  price_per_gb: number
  fixed_fee_monthly: number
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
  const [regionOpen, setRegionOpen] = useState(false)
  const [location, setLocation] = useState('')
  const [parentNodeId, setParentNodeId] = useState<string>('physical')
  const [pricePerGb, setPricePerGb] = useState('0')
  const [fixedFeeMonthly, setFixedFeeMonthly] = useState('0')
  const [bootstrap, setBootstrap] = useState<BootstrapResult | null>(null)

  useEffect(() => {
    if (!open) {
      setBootstrap(null)
      setRegionOpen(false)
      return
    }
    if (node) {
      setName(node.name)
      setHost(node.host)
      const normalized = normalizeRegionCode(node.region)
      setRegion(isValidRegionCode(normalized) && normalized !== 'XX' ? normalized : '')
      setLocation(node.location)
      setParentNodeId(node.parent_node_id ?? 'physical')
      setPricePerGb(String(node.price_per_gb))
      setFixedFeeMonthly(String(node.fixed_fee_monthly))
    } else {
      setName('')
      setHost('')
      setRegion('JP')
      setLocation('')
      setParentNodeId('physical')
      setPricePerGb('0')
      setFixedFeeMonthly('0')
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

  const normalizedRegion = normalizeRegionCode(region)
  const selectedRegionOption = useMemo(
    () => (normalizedRegion ? getRegionOption(normalizedRegion) : undefined),
    [normalizedRegion],
  )

  const parsedPrice = Number(pricePerGb.trim() === '' ? '0' : pricePerGb)
  const priceValid = Number.isFinite(parsedPrice) && parsedPrice >= 0
  const parsedFixedFee = Number(fixedFeeMonthly.trim() === '' ? '0' : fixedFeeMonthly)
  const fixedFeeValid = Number.isFinite(parsedFixedFee) && parsedFixedFee >= 0
  const isLogical = parentNodeId !== 'physical'

  const createMutation = useMutation({
    mutationFn: () =>
      api.post<BootstrapResult>('/api/v1/nodes', {
        name: name.trim(),
        host: host.trim(),
        region: normalizedRegion,
        location: location.trim(),
        parent_node_id: parentNodeId === 'physical' ? null : parentNodeId,
        price_per_gb: parsedPrice,
        fixed_fee_monthly: parsedFixedFee,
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
        region: normalizedRegion,
        location: location.trim(),
        parent_node_id: parentNodeId === 'physical' ? null : parentNodeId,
        price_per_gb: parsedPrice,
        fixed_fee_monthly: parsedFixedFee,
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
  const regionValid = isValidRegionCode(normalizedRegion) && normalizedRegion !== 'XX'
  const canSubmit = !isPending && Boolean(name.trim()) && Boolean(host.trim()) && regionValid && priceValid && fixedFeeValid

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

            <div className="space-y-1.5">
              <Label>{t('nodes.form.regionCode')}</Label>
              <Popover modal open={regionOpen} onOpenChange={setRegionOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={regionOpen}
                    className="w-full justify-between font-normal"
                  >
                    {regionValid ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <RegionFlag region={normalizedRegion} className="text-base" showFallback />
                        <span className="font-mono text-xs font-medium">{normalizedRegion}</span>
                        <span className="truncate">
                          {selectedRegionOption
                            ? isZh
                              ? selectedRegionOption.zh
                              : selectedRegionOption.en
                            : normalizedRegion}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">{t('nodes.form.regionPlaceholder')}</span>
                    )}
                    <ChevronsUpDown className="text-muted-foreground size-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-[var(--radix-popover-trigger-width)] p-0"
                >
                  <Command>
                    <CommandInput placeholder={t('nodes.form.regionSearchPlaceholder')} />
                    <CommandList
                      className="max-h-64"
                      onWheel={(e) => {
                        e.stopPropagation()
                      }}
                    >
                      <CommandEmpty>{t('nodes.form.regionEmpty')}</CommandEmpty>
                      <CommandGroup>
                        {ALL_REGIONS.map((item) => (
                          <CommandItem
                            key={item.code}
                            value={`${item.code} ${item.zh} ${item.en}`}
                            onSelect={() => {
                              setRegion(item.code)
                              setRegionOpen(false)
                            }}
                          >
                            <RegionFlag region={item.code} className="text-base" />
                            <span className="text-muted-foreground w-6 shrink-0 font-mono text-xs">
                              {item.code}
                            </span>
                            <span className="min-w-0 flex-1 truncate">
                              {isZh ? item.zh : item.en}
                            </span>
                            <Check
                              className={cn(
                                'size-4 shrink-0',
                                item.code === normalizedRegion ? 'opacity-100' : 'opacity-0',
                              )}
                            />
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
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

            <div className="space-y-1.5">
              <Label className="flex items-center gap-1.5">
                <span>{t('nodes.form.pricePerGb')}</span>
                <span className="text-muted-foreground inline-flex items-center gap-1 text-xs font-normal">
                  (<CurrencyCode flagClassName="text-xs" /> / GB)
                </span>
              </Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                placeholder="0.00"
                value={pricePerGb}
                onChange={(e) => {
                  setPricePerGb(e.target.value)
                }}
                className="font-mono"
              />
              <p className="text-muted-foreground text-xs">{t('nodes.form.pricePerGbHint')}</p>
            </div>

            <div className="space-y-1.5">
              <Label className="flex items-center gap-1.5">
                <span>
                  {isLogical
                    ? t('nodes.form.logicalFeeMonthly')
                    : t('nodes.form.fixedFeeMonthly')}
                </span>
                <span className="text-muted-foreground inline-flex items-center gap-1 text-xs font-normal">
                  (<CurrencyCode flagClassName="text-xs" /> / {t('nodes.form.perMonth')})
                </span>
              </Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                placeholder="0.00"
                value={fixedFeeMonthly}
                onChange={(e) => {
                  setFixedFeeMonthly(e.target.value)
                }}
                className="font-mono"
              />
              <p className="text-muted-foreground text-xs">
                {isLogical
                  ? t('nodes.form.fixedFeeLogicalHint')
                  : t('nodes.form.fixedFeeMonthlyHint')}
              </p>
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
