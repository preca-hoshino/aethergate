import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Code2,
  Copy,
  Layers,
  Plus,
  Save,
  Search,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { currentStatMonth } from '@/lib/formatters'
import {
  type EditableMihomoRule,
  extractTopLevelSectionKeys,
  isRuleRowValid,
} from '@/lib/mihomo-rules'
import type {
  MihomoRule,
  MihomoRuleInput,
  MihomoRulesBundle,
  NodeSummary,
  ParseMihomoRulesResponse,
  PreviewMihomoRulesResponse,
  UserSummary,
} from '@/types/api'
import { MihomoRuleRow } from '@/components/mihomo-rule-row'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

let localKeySeq = 1
function nextClientKey(): string {
  localKeySeq += 1
  return `rule-tmp-${localKeySeq}`
}

function toEditable(rule: MihomoRule): EditableMihomoRule {
  return {
    clientKey: `rule-${rule.id}`,
    id: rule.id,
    rule_type: rule.rule_type,
    payload: rule.payload,
    policy_kind: rule.policy_kind,
    policy_builtin: rule.policy_builtin,
    policy_node_id: rule.policy_node_id,
    policy_sub_rule: rule.policy_sub_rule,
    no_resolve: rule.no_resolve,
    src_modifier: rule.src_modifier,
    enabled: rule.enabled,
  }
}

function createEmptyRule(): EditableMihomoRule {
  return {
    clientKey: nextClientKey(),
    id: null,
    rule_type: 'DOMAIN-SUFFIX',
    payload: '',
    policy_kind: 'builtin',
    policy_builtin: 'PROXY',
    policy_node_id: null,
    policy_sub_rule: null,
    no_resolve: false,
    src_modifier: false,
    enabled: true,
  }
}

export function ClashRulesPage() {
  const { t, i18n } = useTranslation()
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const month = currentStatMonth()
  const queryClient = useQueryClient()

  const { data: bundle, isLoading } = useQuery({
    queryKey: ['mihomo-rules'],
    queryFn: () => api.get<MihomoRulesBundle>('/api/v1/mihomo/rules'),
  })

  const { data: nodes = [] } = useQuery({
    queryKey: ['nodes', month],
    queryFn: () => api.get<NodeSummary[]>(`/api/v1/nodes?month=${month}`),
  })

  const { data: users = [] } = useQuery({
    queryKey: ['users', month],
    queryFn: () => api.get<UserSummary[]>(`/api/v1/users?month=${month}`),
  })

  const [rules, setRules] = useState<EditableMihomoRule[]>([])
  const [ruleProvidersYaml, setRuleProvidersYaml] = useState('')
  const [subRulesYaml, setSubRulesYaml] = useState('')
  const [isDirty, setIsDirty] = useState(false)
  const [search, setSearch] = useState('')
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const [extensionsOpen, setExtensionsOpen] = useState(false)
  const [draftProvidersYaml, setDraftProvidersYaml] = useState('')
  const [draftSubRulesYaml, setDraftSubRulesYaml] = useState('')

  const [toolsOpen, setToolsOpen] = useState(false)
  const [toolsTab, setToolsTab] = useState<'preview' | 'import'>('preview')
  const [previewUserId, setPreviewUserId] = useState<string>('global')
  const [importYaml, setImportYaml] = useState('')
  const [parsedImport, setParsedImport] = useState<ParseMihomoRulesResponse | null>(null)

  useEffect(() => {
    if (bundle) {
      setRules(bundle.rules.map(toEditable))
      setRuleProvidersYaml(bundle.rule_providers_yaml)
      setSubRulesYaml(bundle.sub_rules_yaml)
      setIsDirty(false)
    }
  }, [bundle])

  const nodeById = useMemo(() => {
    const map = new Map<string, NodeSummary>()
    for (const n of nodes) {
      map.set(n.id, n)
    }
    return map
  }, [nodes])

  const providerNames = useMemo(
    () => extractTopLevelSectionKeys(ruleProvidersYaml, 'rule-providers:'),
    [ruleProvidersYaml],
  )

  const subRuleNames = useMemo(
    () => extractTopLevelSectionKeys(subRulesYaml, 'sub-rules:'),
    [subRulesYaml],
  )

  const endUsers = useMemo(
    () => users.filter((u) => u.account_type === 'user'),
    [users],
  )

  const { data: previewData, isFetching: previewLoading } = useQuery({
    queryKey: ['mihomo-rules-preview', previewUserId, bundle],
    queryFn: () => {
      const qs = previewUserId !== 'global' ? `?user_id=${previewUserId}` : ''
      return api.get<PreviewMihomoRulesResponse>(`/api/v1/mihomo/rules/preview${qs}`)
    },
    enabled: toolsOpen && toolsTab === 'preview',
  })

  const saveMutation = useMutation({
    mutationFn: () => {
      const payloadRules: MihomoRuleInput[] = rules.map((r) => ({
        id: r.id,
        rule_type: r.rule_type,
        payload: r.payload,
        policy_kind: r.policy_kind,
        policy_builtin: r.policy_builtin,
        policy_node_id: r.policy_node_id,
        policy_sub_rule: r.policy_sub_rule,
        no_resolve: r.no_resolve,
        src_modifier: r.src_modifier,
        enabled: r.enabled,
      }))
      return api.put<MihomoRulesBundle>('/api/v1/mihomo/rules', {
        rules: payloadRules,
        rule_providers_yaml: ruleProvidersYaml,
        sub_rules_yaml: subRulesYaml,
      })
    },
    onSuccess: (res) => {
      queryClient.setQueryData(['mihomo-rules'], res)
      setRules(res.rules.map(toEditable))
      setRuleProvidersYaml(res.rule_providers_yaml)
      setSubRulesYaml(res.sub_rules_yaml)
      setIsDirty(false)
      void queryClient.invalidateQueries({ queryKey: ['mihomo-rules-preview'] })
      toast.success(t('rules.savedToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const parseMutation = useMutation({
    mutationFn: (rawYaml: string) =>
      api.post<ParseMihomoRulesResponse>('/api/v1/mihomo/rules/parse', {
        rules_yaml: rawYaml,
      }),
    onSuccess: (res) => {
      setParsedImport(res)
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const activeCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules])

  const invalidCount = useMemo(
    () => rules.filter((r) => r.enabled && !isRuleRowValid(r)).length,
    [rules],
  )

  const matchBeforeEnd = useMemo(() => {
    let seenMatch = false
    for (const r of rules) {
      if (!r.enabled) continue
      if (seenMatch) return true
      if (r.rule_type === 'MATCH') seenMatch = true
    }
    return false
  }, [rules])

  const canDrag = search.trim().length === 0

  const visibleEntries = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rules
      .map((rule, index) => ({ rule, index }))
      .filter(({ rule }) => {
        if (!q) return true
        const nodeName = rule.policy_node_id ? (nodeById.get(rule.policy_node_id)?.name ?? '') : ''
        const haystack = [
          rule.id !== null ? `#${rule.id}` : '',
          rule.rule_type,
          rule.payload,
          rule.policy_builtin ?? '',
          rule.policy_sub_rule ?? '',
          nodeName,
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
  }, [rules, search, nodeById])

  const updateRuleAt = (index: number, patch: Partial<EditableMihomoRule>) => {
    setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)))
    setIsDirty(true)
  }

  const moveRule = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= rules.length) return
    setRules((prev) => {
      const next = [...prev]
      const [moved] = next.splice(fromIndex, 1)
      if (!moved) return prev
      next.splice(toIndex, 0, moved)
      return next
    })
    setIsDirty(true)
  }

  const insertRuleAt = (insertIndex: number) => {
    setRules((prev) => {
      const next = [...prev]
      next.splice(insertIndex, 0, createEmptyRule())
      return next
    })
    setIsDirty(true)
  }

  const addRuleSmart = () => {
    const lastIndex = rules.length - 1
    const lastRule = lastIndex >= 0 ? rules[lastIndex] : undefined
    if (lastRule?.rule_type === 'MATCH') {
      insertRuleAt(lastIndex)
    } else {
      insertRuleAt(rules.length)
    }
  }

  const removeRuleAt = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index))
    setIsDirty(true)
  }

  const applyImportedRules = (mode: 'append' | 'replace') => {
    if (!parsedImport) return
    const imported: EditableMihomoRule[] = parsedImport.rules.map((r) => ({
      ...r,
      id: null,
      clientKey: nextClientKey(),
    }))
    if (mode === 'replace') {
      setRules(imported)
    } else {
      setRules((prev) => [...prev, ...imported])
    }
    setIsDirty(true)
    setToolsOpen(false)
    setParsedImport(null)
    toast.success(t('rules.previewDialog.importedToast', { count: imported.length }))
  }

  const hasExtensions = ruleProvidersYaml.trim().length > 0 || subRulesYaml.trim().length > 0
  const prunedEntries = useMemo(
    () => previewData?.entries.filter((e) => !e.included) ?? [],
    [previewData],
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('rules.title')}</h1>
          <p className="text-muted-foreground text-sm">{t('rules.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDraftProvidersYaml(ruleProvidersYaml)
              setDraftSubRulesYaml(subRulesYaml)
              setExtensionsOpen(true)
            }}
          >
            <Layers className="size-4" />
            <span>{t('rules.extensionsBtn')}</span>
            {hasExtensions && <span className="size-2 rounded-full bg-emerald-500" />}
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setToolsTab('preview')
              setToolsOpen(true)
            }}
          >
            <Code2 className="size-4" />
            <span>{t('rules.previewImportBtn')}</span>
          </Button>

          <Button type="button" variant="outline" onClick={addRuleSmart}>
            <Plus className="size-4" />
            <span>{t('rules.addRule')}</span>
          </Button>

          <Button
            type="button"
            disabled={!isDirty || invalidCount > 0 || saveMutation.isPending}
            onClick={() => {
              saveMutation.mutate()
            }}
          >
            <Save className="size-4" />
            <span>{t('rules.saveBtn')}</span>
          </Button>
        </div>
      </div>

      {/* Compact filter & inline status strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
            }}
            placeholder={t('rules.searchPlaceholder')}
            className="h-9 pl-8"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="font-mono">
            {t('rules.activeCount', { active: activeCount, total: rules.length })}
          </Badge>
          {isDirty && <Badge variant="warning">{t('rules.unsavedHint')}</Badge>}
          {matchBeforeEnd && (
            <Badge variant="warning" className="gap-1">
              <AlertTriangle className="size-3" />
              <span>{t('rules.matchOrderWarn')}</span>
            </Badge>
          )}
          {invalidCount > 0 && (
            <Badge variant="destructive" className="gap-1">
              <AlertTriangle className="size-3" />
              <span>{t('rules.invalidRowsWarn', { count: invalidCount })}</span>
            </Badge>
          )}
        </div>
      </div>

      {/* Autocomplete suggestions for RULE-SET providers & SUB-RULE blocks */}
      <datalist id="mihomo-rule-providers">
        {providerNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="mihomo-sub-rules">
        {subRuleNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {/* Ordered Clash YAML Rule List */}
      {isLoading ? (
        <div className="text-muted-foreground rounded-lg border py-12 text-center text-sm">
          {t('common.loading')}
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="text-muted-foreground rounded-lg border py-12 text-center text-sm">
          {t('rules.empty')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {visibleEntries.map(({ rule, index }) => (
            <MihomoRuleRow
              key={rule.clientKey}
              rule={rule}
              index={index}
              totalCount={rules.length}
              canDrag={canDrag}
              isDragging={dragIndex === index}
              isDropTarget={dropIndex === index && dragIndex !== index}
              nodes={nodes}
              nodeById={nodeById}
              isZh={isZh}
              onChange={(patch) => {
                updateRuleAt(index, patch)
              }}
              onMoveUp={() => {
                moveRule(index, index - 1)
              }}
              onMoveDown={() => {
                moveRule(index, index + 1)
              }}
              onInsertBelow={() => {
                insertRuleAt(index + 1)
              }}
              onRemove={() => {
                removeRuleAt(index)
              }}
              onDragStart={() => {
                setDragIndex(index)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDropIndex(index)
              }}
              onDrop={() => {
                if (dragIndex !== null) {
                  moveRule(dragIndex, index)
                }
                setDragIndex(null)
                setDropIndex(null)
              }}
              onDragEnd={() => {
                setDragIndex(null)
                setDropIndex(null)
              }}
            />
          ))}
        </div>
      )}

      {/* Companion rule-providers / sub-rules editor */}
      <Dialog open={extensionsOpen} onOpenChange={setExtensionsOpen}>
        <DialogContent className="flex max-h-[85dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col gap-4 p-4 sm:max-w-3xl sm:p-6">
          <DialogHeader className="pr-10 text-left">
            <DialogTitle>{t('rules.extensionsDialog.title')}</DialogTitle>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <div className="space-y-1.5">
              <Label className="font-mono text-xs">{t('rules.extensionsDialog.providersLabel')}</Label>
              <Textarea
                rows={8}
                value={draftProvidersYaml}
                onChange={(e) => {
                  setDraftProvidersYaml(e.target.value)
                }}
                placeholder={'rule-providers:\n  cn:\n    type: http\n    behavior: classical'}
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="font-mono text-xs">{t('rules.extensionsDialog.subRulesLabel')}</Label>
              <Textarea
                rows={7}
                value={draftSubRulesYaml}
                onChange={(e) => {
                  setDraftSubRulesYaml(e.target.value)
                }}
                placeholder={'sub-rules:\n  direct-net:\n    - MATCH,DIRECT'}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setExtensionsOpen(false)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setRuleProvidersYaml(draftProvidersYaml)
                setSubRulesYaml(draftSubRulesYaml)
                setIsDirty(true)
                setExtensionsOpen(false)
              }}
            >
              {t('rules.extensionsDialog.applyBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Subscription Preview & YAML Import Dialog */}
      <Dialog open={toolsOpen} onOpenChange={setToolsOpen}>
        <DialogContent className="flex max-h-[85dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col gap-4 p-4 sm:max-w-3xl sm:p-6 lg:max-w-4xl">
          <DialogHeader className="pr-10 text-left">
            <DialogTitle>{t('rules.previewDialog.title')}</DialogTitle>
          </DialogHeader>

          <Tabs
            value={toolsTab}
            onValueChange={(v) => {
              setToolsTab(v as 'preview' | 'import')
            }}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <TabsList className="w-fit">
              <TabsTrigger value="preview">{t('rules.previewDialog.previewTab')}</TabsTrigger>
              <TabsTrigger value="import">{t('rules.previewDialog.importTab')}</TabsTrigger>
            </TabsList>

            <TabsContent value="preview" className="min-h-0 flex-1 space-y-3 overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground text-xs">
                    {t('rules.previewDialog.userScopeLabel')}
                  </span>
                  <Select value={previewUserId} onValueChange={setPreviewUserId}>
                    <SelectTrigger className="h-8 w-56 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="global">{t('rules.previewDialog.globalScope')}</SelectItem>
                      {endUsers.map((u) => (
                        <SelectItem key={u.id} value={u.id}>
                          {u.display_name} ({u.proxy_username})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {isDirty && <Badge variant="warning">{t('rules.unsavedHint')}</Badge>}
                </div>

                <div className="flex items-center gap-2">
                  {prunedEntries.length > 0 && (
                    <Badge variant="secondary">
                      {t('rules.previewDialog.prunedCount', { count: prunedEntries.length })}
                    </Badge>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!previewData?.yaml}
                    onClick={() => {
                      if (previewData?.yaml) {
                        void navigator.clipboard.writeText(previewData.yaml)
                        toast.success(t('rules.previewDialog.copiedToast'))
                      }
                    }}
                  >
                    <Copy className="size-3.5" />
                    <span>{t('rules.previewDialog.copyYaml')}</span>
                  </Button>
                </div>
              </div>

              {previewLoading ? (
                <div className="text-muted-foreground py-8 text-center text-sm">{t('common.loading')}</div>
              ) : (
                <>
                  <pre className="bg-muted/40 max-h-72 overflow-auto rounded-md border p-3 font-mono text-xs leading-relaxed">
                    {previewData?.yaml ?? ''}
                  </pre>

                  {prunedEntries.length > 0 && (
                    <div className="space-y-1">
                      {prunedEntries.map((entry) => (
                        <div
                          key={entry.rule_id}
                          className="bg-muted/30 flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-xs"
                        >
                          <span className="text-muted-foreground truncate font-mono">
                            #{entry.rule_id} {entry.summary}
                          </span>
                          <Badge variant="outline" className="shrink-0 text-[11px]">
                            {entry.reason === 'disabled'
                              ? t('rules.previewDialog.reasons.disabled')
                              : entry.reason === 'node_deleted'
                                ? t('rules.previewDialog.reasons.node_deleted')
                                : t('rules.previewDialog.reasons.node_unauthorized')}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </TabsContent>

            <TabsContent value="import" className="min-h-0 flex-1 space-y-3 overflow-y-auto">
              <Textarea
                rows={10}
                value={importYaml}
                onChange={(e) => {
                  setImportYaml(e.target.value)
                  setParsedImport(null)
                }}
                placeholder={t('rules.previewDialog.importPlaceholder')}
                className="font-mono text-xs"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!importYaml.trim() || parseMutation.isPending}
                  onClick={() => {
                    parseMutation.mutate(importYaml)
                  }}
                >
                  {t('rules.previewDialog.parseBtn')}
                </Button>

                {parsedImport && (
                  <div className="flex flex-wrap items-center gap-2">
                    {parsedImport.warnings.length > 0 && (
                      <Badge variant="warning">
                        {t('rules.previewDialog.warningsCount', {
                          count: parsedImport.warnings.length,
                        })}
                      </Badge>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={parsedImport.rules.length === 0}
                      onClick={() => {
                        applyImportedRules('append')
                      }}
                    >
                      {t('rules.previewDialog.appendBtn')}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={parsedImport.rules.length === 0}
                      onClick={() => {
                        applyImportedRules('replace')
                      }}
                    >
                      {t('rules.previewDialog.replaceBtn')}
                    </Button>
                  </div>
                )}
              </div>

              {parsedImport && parsedImport.warnings.length > 0 && (
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {parsedImport.warnings.map((w) => (
                    <div key={`${w.line_number}-${w.raw_line}`} className="text-amber-600 dark:text-amber-400">
                      L{w.line_number}: {w.reason} ({w.raw_line})
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setToolsOpen(false)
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
