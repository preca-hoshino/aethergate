import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsUpDown,
  GripVertical,
  Plus,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  BUILTIN_POLICY_OPTIONS,
  type EditableMihomoRule,
  getMihomoRuleSpec,
  isRuleRowValid,
  MIHOMO_RULE_CATEGORIES,
  MIHOMO_RULE_SPECS,
} from '@/lib/mihomo-rules'
import { formatNodeRegionSummary } from '@/lib/region'
import { cn } from '@/lib/utils'
import type { MihomoBuiltinPolicy, NodeSummary } from '@/types/api'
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
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

interface RuleTypeComboboxProps {
  value: string
  onChange: (nextType: string) => void
  isZh: boolean
}

function RuleTypeCombobox({ value, onChange, isZh }: RuleTypeComboboxProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const currentSpec = getMihomoRuleSpec(value)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="h-8 w-full justify-between px-2.5 font-normal md:w-48 lg:w-52"
        >
          <span className="min-w-0 truncate font-mono text-xs font-medium">{currentSpec.type}</span>
          <ChevronsUpDown className="text-muted-foreground size-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={t('rules.typeSearchPlaceholder')} />
          <CommandList
            className="max-h-72"
            onWheel={(e) => {
              e.stopPropagation()
            }}
          >
            <CommandEmpty>{t('rules.typeEmpty')}</CommandEmpty>
            {MIHOMO_RULE_CATEGORIES.map((cat) => {
              const items = MIHOMO_RULE_SPECS.filter((s) => s.category === cat.key)
              return (
                <CommandGroup key={cat.key} heading={isZh ? cat.zhLabel : cat.enLabel}>
                  {items.map((spec) => (
                    <CommandItem
                      key={spec.type}
                      value={`${spec.type} ${spec.zhLabel} ${spec.enLabel}`}
                      onSelect={() => {
                        onChange(spec.type)
                        setOpen(false)
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-xs font-medium">
                        {spec.type}
                      </span>
                      <span className="text-muted-foreground shrink-0 text-[11px]">
                        {isZh ? spec.zhLabel : spec.enLabel}
                      </span>
                      <Check
                        className={cn(
                          'size-3.5 shrink-0',
                          spec.type === currentSpec.type ? 'opacity-100' : 'opacity-0',
                        )}
                      />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

interface RulePolicyComboboxProps {
  rule: EditableMihomoRule
  nodes: NodeSummary[]
  nodeById: Map<string, NodeSummary>
  isZh: boolean
  onSelectBuiltin: (policy: MihomoBuiltinPolicy) => void
  onSelectNode: (nodeId: string) => void
  onChangeSubRule: (name: string) => void
}

function RulePolicyCombobox({
  rule,
  nodes,
  nodeById,
  isZh,
  onSelectBuiltin,
  onSelectNode,
  onChangeSubRule,
}: RulePolicyComboboxProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const spec = getMihomoRuleSpec(rule.rule_type)

  if (spec.isSubRule) {
    return (
      <Input
        list="mihomo-sub-rules"
        value={rule.policy_sub_rule ?? ''}
        onChange={(e) => {
          onChangeSubRule(e.target.value)
        }}
        placeholder={t('rules.subRulePlaceholder')}
        className="h-8 w-full font-mono text-xs md:w-52 lg:w-56"
      />
    )
  }

  const selectedBuiltin =
    rule.policy_kind === 'builtin'
      ? BUILTIN_POLICY_OPTIONS.find((p) => p.value === rule.policy_builtin)
      : undefined
  const selectedNode =
    rule.policy_kind === 'node' && rule.policy_node_id ? nodeById.get(rule.policy_node_id) : undefined
  const isBrokenNode = rule.policy_kind === 'node' && !selectedNode

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn(
            'h-8 w-full justify-between px-2.5 font-normal md:w-52 lg:w-56',
            isBrokenNode && 'border-destructive/60 text-destructive',
          )}
        >
          {selectedBuiltin ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn('size-2 shrink-0 rounded-full', selectedBuiltin.dotClass)} />
              <span className="font-mono text-xs font-medium">{selectedBuiltin.value}</span>
              <span className="text-muted-foreground truncate text-[11px]">
                {isZh ? selectedBuiltin.zhLabel : selectedBuiltin.enLabel}
              </span>
            </span>
          ) : selectedNode ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <RegionFlag region={selectedNode.region} className="text-sm" />
              <span className="truncate text-xs font-medium">{selectedNode.name}</span>
            </span>
          ) : (
            <span className="truncate text-xs">
              {isBrokenNode ? t('rules.missingNodeWarn') : t('rules.selectPolicy')}
            </span>
          )}
          <ChevronsUpDown className="text-muted-foreground size-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={t('rules.policySearchPlaceholder')} />
          <CommandList
            className="max-h-72"
            onWheel={(e) => {
              e.stopPropagation()
            }}
          >
            <CommandEmpty>{t('rules.policyEmpty')}</CommandEmpty>
            <CommandGroup heading={t('rules.builtinGroup')}>
              {BUILTIN_POLICY_OPTIONS.map((item) => (
                <CommandItem
                  key={item.value}
                  value={`${item.value} ${item.zhLabel} ${item.enLabel}`}
                  onSelect={() => {
                    onSelectBuiltin(item.value)
                    setOpen(false)
                  }}
                >
                  <span className={cn('size-2 shrink-0 rounded-full', item.dotClass)} />
                  <span className="font-mono text-xs font-medium">{item.value}</span>
                  <span className="text-muted-foreground min-w-0 flex-1 truncate text-[11px]">
                    {isZh ? item.zhLabel : item.enLabel}
                  </span>
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      rule.policy_kind === 'builtin' && rule.policy_builtin === item.value
                        ? 'opacity-100'
                        : 'opacity-0',
                    )}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
            {nodes.length > 0 && (
              <CommandGroup heading={t('rules.nodeGroup')}>
                {nodes.map((node) => {
                  const regionSummary = formatNodeRegionSummary(node.region, node.location)
                  return (
                    <CommandItem
                      key={node.id}
                      value={`${node.name} ${node.region} ${node.location} ${node.host}`}
                      onSelect={() => {
                        onSelectNode(node.id)
                        setOpen(false)
                      }}
                    >
                      <RegionFlag region={node.region} className="text-base" showFallback />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium">{node.name}</div>
                        {regionSummary ? (
                          <div className="text-muted-foreground truncate text-[11px]">
                            {regionSummary}
                          </div>
                        ) : null}
                      </div>
                      {node.inbound_count === 0 && (
                        <span className="text-muted-foreground shrink-0 rounded border px-1 py-0.5 text-[10px]">
                          {t('rules.noInboundTag')}
                        </span>
                      )}
                      <Check
                        className={cn(
                          'size-3.5 shrink-0',
                          rule.policy_kind === 'node' && rule.policy_node_id === node.id
                            ? 'opacity-100'
                            : 'opacity-0',
                        )}
                      />
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export interface MihomoRuleRowProps {
  rule: EditableMihomoRule
  index: number
  totalCount: number
  canDrag: boolean
  isDragging: boolean
  isDropTarget: boolean
  nodes: NodeSummary[]
  nodeById: Map<string, NodeSummary>
  isZh: boolean
  onChange: (patch: Partial<EditableMihomoRule>) => void
  onMoveUp: () => void
  onMoveDown: () => void
  onInsertBelow: () => void
  onRemove: () => void
  onDragStart: () => void
  onDragOver: (e: React.DragEvent<HTMLDivElement>) => void
  onDrop: () => void
  onDragEnd: () => void
}

/**
 * Single ordered Clash / Mihomo YAML rule line editor row.
 */
export function MihomoRuleRow({
  rule,
  index,
  totalCount,
  canDrag,
  isDragging,
  isDropTarget,
  nodes,
  nodeById,
  isZh,
  onChange,
  onMoveUp,
  onMoveDown,
  onInsertBelow,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: MihomoRuleRowProps) {
  const { t } = useTranslation()
  const spec = useMemo(() => getMihomoRuleSpec(rule.rule_type), [rule.rule_type])
  const valid = useMemo(() => isRuleRowValid(rule), [rule])

  const handleTypeChange = (nextType: string) => {
    const nextSpec = getMihomoRuleSpec(nextType)
    const patch: Partial<EditableMihomoRule> = {
      rule_type: nextSpec.type,
      payload: nextSpec.requiresPayload ? rule.payload : '',
      no_resolve: nextSpec.supportsNoResolve ? rule.no_resolve : false,
      src_modifier: nextSpec.supportsSrc ? rule.src_modifier : false,
    }
    if (nextSpec.isSubRule) {
      patch.policy_kind = 'sub_rule'
      patch.policy_builtin = null
      patch.policy_node_id = null
      patch.policy_sub_rule = rule.policy_sub_rule ?? ''
    } else if (rule.policy_kind === 'sub_rule') {
      patch.policy_kind = 'builtin'
      patch.policy_builtin = 'PROXY'
      patch.policy_node_id = null
      patch.policy_sub_rule = null
    }
    onChange(patch)
  }

  return (
    <div
      draggable={canDrag}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={cn(
        'bg-card group flex flex-col gap-2 rounded-lg border px-2.5 py-2 transition-colors md:flex-row md:items-center md:gap-2',
        !rule.enabled && 'bg-muted/35 opacity-60',
        !valid && rule.enabled && 'border-destructive/50 bg-destructive/5',
        isDragging && 'opacity-45',
        isDropTarget && 'ring-primary/50 border-primary/50 ring-2',
      )}
    >
      {/* Prefix: drag handle + stable rule ID */}
      <div className="flex shrink-0 items-center justify-between gap-2 md:justify-start">
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'text-muted-foreground/60 inline-flex items-center',
              canDrag ? 'cursor-grab active:cursor-grabbing' : 'opacity-30',
            )}
          >
            <GripVertical className="size-4" />
          </span>
          <span className="bg-muted text-muted-foreground inline-flex min-w-12 items-center justify-center rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums">
            {rule.id !== null ? `#${rule.id}` : '#NEW'}
          </span>
        </div>

        {/* Compact mobile quick-controls */}
        <div className="flex items-center gap-1 md:hidden">
          <Switch
            checked={rule.enabled}
            onCheckedChange={(checked) => {
              onChange({ enabled: checked })
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={index === 0}
            title={t('rules.moveUp')}
            onClick={onMoveUp}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={index === totalCount - 1}
            title={t('rules.moveDown')}
            onClick={onMoveDown}
          >
            <ArrowDown className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title={t('rules.insertBelow')}
            onClick={onInsertBelow}
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-destructive hover:text-destructive size-7"
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 1. Rule Type */}
      <RuleTypeCombobox value={rule.rule_type} onChange={handleTypeChange} isZh={isZh} />

      {/* 2. Payload */}
      <div className="min-w-0 flex-1">
        {!spec.requiresPayload ? (
          <Input
            disabled
            value=""
            placeholder={t('rules.payloadPlaceholderMatch')}
            className="h-8 font-mono text-xs"
          />
        ) : spec.type === 'NETWORK' ? (
          <Select
            value={rule.payload.toLowerCase() === 'tcp' ? 'tcp' : rule.payload.toLowerCase() === 'udp' ? 'udp' : ''}
            onValueChange={(v) => {
              onChange({ payload: v })
            }}
          >
            <SelectTrigger className="h-8 font-mono text-xs">
              <SelectValue placeholder="tcp / udp" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="tcp">tcp</SelectItem>
              <SelectItem value="udp">udp</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <Input
            list={spec.type === 'RULE-SET' ? 'mihomo-rule-providers' : undefined}
            value={rule.payload}
            placeholder={spec.placeholder}
            onChange={(e) => {
              onChange({ payload: e.target.value })
            }}
            className="h-8 font-mono text-xs"
          />
        )}
      </div>

      {/* 3. Policy */}
      <RulePolicyCombobox
        rule={rule}
        nodes={nodes}
        nodeById={nodeById}
        isZh={isZh}
        onSelectBuiltin={(policy) => {
          onChange({
            policy_kind: 'builtin',
            policy_builtin: policy,
            policy_node_id: null,
            policy_sub_rule: null,
          })
        }}
        onSelectNode={(nodeId) => {
          onChange({
            policy_kind: 'node',
            policy_builtin: null,
            policy_node_id: nodeId,
            policy_sub_rule: null,
          })
        }}
        onChangeSubRule={(name) => {
          onChange({
            policy_kind: 'sub_rule',
            policy_builtin: null,
            policy_node_id: null,
            policy_sub_rule: name,
          })
        }}
      />

      {/* 4. Optional trailing modifiers + desktop controls */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 md:justify-end">
        <div className="flex items-center gap-1">
          {spec.supportsSrc && (
            <button
              type="button"
              onClick={() => {
                onChange({ src_modifier: !rule.src_modifier })
              }}
              className={cn(
                'cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors',
                rule.src_modifier
                  ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                  : 'border-border/70 text-muted-foreground hover:bg-muted',
              )}
            >
              src
            </button>
          )}
          {spec.supportsNoResolve && (
            <button
              type="button"
              onClick={() => {
                onChange({ no_resolve: !rule.no_resolve })
              }}
              className={cn(
                'cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors',
                rule.no_resolve
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-border/70 text-muted-foreground hover:bg-muted',
              )}
            >
              no-resolve
            </button>
          )}
        </div>

        <div className="hidden items-center gap-1 md:flex">
          <Switch
            checked={rule.enabled}
            onCheckedChange={(checked) => {
              onChange({ enabled: checked })
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={index === 0}
            title={t('rules.moveUp')}
            onClick={onMoveUp}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={index === totalCount - 1}
            title={t('rules.moveDown')}
            onClick={onMoveDown}
          >
            <ArrowDown className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            title={t('rules.insertBelow')}
            onClick={onInsertBelow}
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-destructive hover:text-destructive size-7"
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  )
}
