import type { MihomoBuiltinPolicy, MihomoRuleInput, NodeSummary } from '@/types/api'

export type MihomoRuleCategory = 'domain' | 'ip' | 'source' | 'process' | 'logic' | 'fallback'

export interface MihomoRuleSpec {
  type: string
  category: MihomoRuleCategory
  zhLabel: string
  enLabel: string
  placeholder: string
  requiresPayload: boolean
  supportsNoResolve: boolean
  supportsSrc: boolean
  isLogic: boolean
  isSubRule: boolean
}

export const MIHOMO_RULE_CATEGORIES: ReadonlyArray<{
  key: MihomoRuleCategory
  zhLabel: string
  enLabel: string
}> = [
  { key: 'domain', zhLabel: '域名匹配', enLabel: 'Domain' },
  { key: 'ip', zhLabel: 'IP 与 Geo', enLabel: 'IP & Geo' },
  { key: 'source', zhLabel: '来源与端口入站', enLabel: 'Source & Inbound' },
  { key: 'process', zhLabel: '进程与传输层', enLabel: 'Process & Network' },
  { key: 'logic', zhLabel: '规则集与复合逻辑', enLabel: 'Rule-Set & Logic' },
  { key: 'fallback', zhLabel: '兜底规则', enLabel: 'Fallback' },
]

export const MIHOMO_RULE_SPECS: ReadonlyArray<MihomoRuleSpec> = [
  {
    type: 'DOMAIN',
    category: 'domain',
    zhLabel: '精确域名',
    enLabel: 'Exact Domain',
    placeholder: 'www.google.com',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DOMAIN-SUFFIX',
    category: 'domain',
    zhLabel: '域名后缀',
    enLabel: 'Domain Suffix',
    placeholder: 'google.com',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DOMAIN-KEYWORD',
    category: 'domain',
    zhLabel: '域名关键字',
    enLabel: 'Domain Keyword',
    placeholder: 'openai',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DOMAIN-REGEX',
    category: 'domain',
    zhLabel: '域名正则',
    enLabel: 'Domain Regex',
    placeholder: '^cdn\\..*\\.com$',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DOMAIN-WILDCARD',
    category: 'domain',
    zhLabel: '通配域名',
    enLabel: 'Domain Wildcard',
    placeholder: '*.google.com',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'GEOSITE',
    category: 'domain',
    zhLabel: 'Geosite 分类',
    enLabel: 'Geosite',
    placeholder: 'cn',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IP-CIDR',
    category: 'ip',
    zhLabel: 'IP CIDR 网段',
    enLabel: 'IP CIDR',
    placeholder: '192.168.0.0/16',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: true,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IP-CIDR6',
    category: 'ip',
    zhLabel: 'IPv6 网段',
    enLabel: 'IPv6 CIDR',
    placeholder: 'fc00::/7',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: true,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IP-SUFFIX',
    category: 'ip',
    zhLabel: 'IP 后缀',
    enLabel: 'IP Suffix',
    placeholder: '::1/128',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: true,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IP-ASN',
    category: 'ip',
    zhLabel: '目标 ASN',
    enLabel: 'Target ASN',
    placeholder: '13335',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'GEOIP',
    category: 'ip',
    zhLabel: '目标 GeoIP',
    enLabel: 'Target GeoIP',
    placeholder: 'CN',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'SRC-GEOIP',
    category: 'source',
    zhLabel: '来源 GeoIP',
    enLabel: 'Source GeoIP',
    placeholder: 'CN',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'SRC-IP-ASN',
    category: 'source',
    zhLabel: '来源 ASN',
    enLabel: 'Source ASN',
    placeholder: '9808',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'SRC-IP-CIDR',
    category: 'source',
    zhLabel: '来源网段',
    enLabel: 'Source CIDR',
    placeholder: '192.168.1.0/24',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'SRC-IP-SUFFIX',
    category: 'source',
    zhLabel: '来源 IP 后缀',
    enLabel: 'Source Suffix',
    placeholder: '192.168.1.201/8',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DST-PORT',
    category: 'source',
    zhLabel: '目标端口',
    enLabel: 'Dest Port',
    placeholder: '443',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'SRC-PORT',
    category: 'source',
    zhLabel: '源端口',
    enLabel: 'Source Port',
    placeholder: '7777',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IN-PORT',
    category: 'source',
    zhLabel: '入站端口',
    enLabel: 'Inbound Port',
    placeholder: '7890',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IN-TYPE',
    category: 'source',
    zhLabel: '入站类型',
    enLabel: 'Inbound Type',
    placeholder: 'SOCKS5',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IN-USER',
    category: 'source',
    zhLabel: '入站用户',
    enLabel: 'Inbound User',
    placeholder: 'alice',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'IN-NAME',
    category: 'source',
    zhLabel: '入站名称',
    enLabel: 'Inbound Name',
    placeholder: 'socks-in',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'PROCESS-NAME',
    category: 'process',
    zhLabel: '进程名称',
    enLabel: 'Process Name',
    placeholder: 'chrome.exe',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'PROCESS-NAME-REGEX',
    category: 'process',
    zhLabel: '进程名正则',
    enLabel: 'Process Regex',
    placeholder: '(?i)curl',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'PROCESS-PATH',
    category: 'process',
    zhLabel: '进程路径',
    enLabel: 'Process Path',
    placeholder: '/usr/bin/curl',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'PROCESS-PATH-REGEX',
    category: 'process',
    zhLabel: '进程路径正则',
    enLabel: 'Path Regex',
    placeholder: '.*chrome.*',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'UID',
    category: 'process',
    zhLabel: '用户 UID',
    enLabel: 'UID',
    placeholder: '1000',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'NETWORK',
    category: 'process',
    zhLabel: '传输协议',
    enLabel: 'Network',
    placeholder: 'udp',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'DSCP',
    category: 'process',
    zhLabel: 'DSCP 标记',
    enLabel: 'DSCP',
    placeholder: '4',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'RULE-SET',
    category: 'logic',
    zhLabel: '规则集',
    enLabel: 'Rule Set',
    placeholder: 'provider_name',
    requiresPayload: true,
    supportsNoResolve: true,
    supportsSrc: true,
    isLogic: false,
    isSubRule: false,
  },
  {
    type: 'AND',
    category: 'logic',
    zhLabel: '逻辑与',
    enLabel: 'Logic AND',
    placeholder: '((DOMAIN,baidu.com),(NETWORK,UDP))',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: true,
    isSubRule: false,
  },
  {
    type: 'OR',
    category: 'logic',
    zhLabel: '逻辑或',
    enLabel: 'Logic OR',
    placeholder: '((NETWORK,UDP),(DOMAIN,a.com))',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: true,
    isSubRule: false,
  },
  {
    type: 'NOT',
    category: 'logic',
    zhLabel: '逻辑非',
    enLabel: 'Logic NOT',
    placeholder: '((GEOIP,CN))',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: true,
    isSubRule: false,
  },
  {
    type: 'SUB-RULE',
    category: 'logic',
    zhLabel: '子规则',
    enLabel: 'Sub-Rule',
    placeholder: '(NETWORK,tcp)',
    requiresPayload: true,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: true,
    isSubRule: true,
  },
  {
    type: 'MATCH',
    category: 'fallback',
    zhLabel: '兜底匹配',
    enLabel: 'Match All',
    placeholder: '',
    requiresPayload: false,
    supportsNoResolve: false,
    supportsSrc: false,
    isLogic: false,
    isSubRule: false,
  },
]

const SPEC_MAP = new Map<string, MihomoRuleSpec>(MIHOMO_RULE_SPECS.map((s) => [s.type, s]))

export function getMihomoRuleSpec(ruleType: string): MihomoRuleSpec {
  return (
    SPEC_MAP.get(ruleType.toUpperCase()) ?? {
      type: ruleType,
      category: 'domain',
      zhLabel: ruleType,
      enLabel: ruleType,
      placeholder: '',
      requiresPayload: true,
      supportsNoResolve: false,
      supportsSrc: false,
      isLogic: false,
      isSubRule: false,
    }
  )
}

export const BUILTIN_POLICY_OPTIONS: ReadonlyArray<{
  value: MihomoBuiltinPolicy
  zhLabel: string
  enLabel: string
  dotClass: string
}> = [
  { value: 'PROXY', zhLabel: '代理组', enLabel: 'Proxy', dotClass: 'bg-emerald-500' },
  { value: 'DIRECT', zhLabel: '直连', enLabel: 'Direct', dotClass: 'bg-sky-500' },
  { value: 'REJECT', zhLabel: '拒绝', enLabel: 'Reject', dotClass: 'bg-destructive' },
  { value: 'REJECT-DROP', zhLabel: '静默丢弃', enLabel: 'Drop', dotClass: 'bg-rose-700' },
  { value: 'PASS', zhLabel: '跳过继续', enLabel: 'Pass', dotClass: 'bg-amber-500' },
]

export function hasBalancedParens(raw: string): boolean {
  const s = raw.trim()
  if (!s.startsWith('(') || !s.endsWith(')')) return false
  let depth = 0
  for (const ch of s) {
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0
}

export interface EditableMihomoRule extends MihomoRuleInput {
  clientKey: string
}

export function extractTopLevelSectionKeys(rawYaml: string, sectionHeader: string): string[] {
  const lines = rawYaml.replace(/\r\n/g, '\n').split('\n')
  let sawHeader = false
  let baseIndent: number | null = null
  const keys: string[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed === sectionHeader) {
      sawHeader = true
      baseIndent = null
      continue
    }
    const leading = rawLine.length - rawLine.trimStart().length
    if (!sawHeader && leading === 0 && trimmed.endsWith(':')) {
      baseIndent = 0
    } else if (sawHeader && baseIndent === null) {
      baseIndent = leading
    }
    if (baseIndent !== null && leading === baseIndent && trimmed.endsWith(':')) {
      const key = trimmed.slice(0, -1).trim().replace(/^['"]|['"]$/g, '')
      if (key && key !== sectionHeader.slice(0, -1)) {
        keys.push(key)
      }
    }
  }
  return Array.from(new Set(keys))
}

export function formatNodeDisplayLabel(node: NodeSummary): string {
  return node.name
}

export function isRuleRowValid(rule: EditableMihomoRule): boolean {
  const spec = getMihomoRuleSpec(rule.rule_type)
  if (spec.requiresPayload) {
    const trimmed = rule.payload.trim()
    if (!trimmed) return false
    if (spec.isLogic && !hasBalancedParens(trimmed)) return false
  }
  if (spec.isSubRule) {
    return rule.policy_kind === 'sub_rule' && Boolean(rule.policy_sub_rule?.trim())
  }
  if (rule.policy_kind === 'builtin') {
    return Boolean(rule.policy_builtin)
  }
  if (rule.policy_kind === 'node') {
    return !rule.enabled || Boolean(rule.policy_node_id)
  }
  return false
}
