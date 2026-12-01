export interface RegionOption {
  code: string
  zh: string
  en: string
}

const ALL_REGION_CODES = [
  'AC', 'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX',
  'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR',
  'BS', 'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM',
  'CN', 'CO', 'CP', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DG', 'DJ', 'DK', 'DM', 'DO',
  'DZ', 'EA', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'EU', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR',
  'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT',
  'GU', 'GW', 'GY', 'HK', 'HM', 'HN', 'HR', 'HT', 'HU', 'IC', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO',
  'IQ', 'IR', 'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR',
  'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC',
  'MD', 'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU',
  'MV', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU',
  'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY',
  'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK',
  'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TA', 'TC', 'TD', 'TF', 'TG',
  'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'UN',
  'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'XK', 'YE', 'YT', 'ZA',
  'ZM', 'ZW',
] as const

const PRIORITY_CODES = new Set([
  'HK', 'TW', 'MO', 'JP', 'SG', 'KR', 'US', 'GB', 'DE', 'FR', 'NL', 'CA', 'AU', 'CN',
])

function buildAllRegions(): ReadonlyArray<RegionOption> {
  const zhDisplay =
    typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames(['zh-CN'], { type: 'region' })
      : null
  const enDisplay =
    typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null

  const items = ALL_REGION_CODES.map((code) => ({
    code,
    zh: zhDisplay?.of(code) ?? code,
    en: enDisplay?.of(code) ?? code,
  }))

  return items.sort((a, b) => {
    const ap = PRIORITY_CODES.has(a.code) ? 0 : 1
    const bp = PRIORITY_CODES.has(b.code) ? 0 : 1
    if (ap !== bp) return ap - bp
    return a.code.localeCompare(b.code)
  })
}

export const ALL_REGIONS: ReadonlyArray<RegionOption> = buildAllRegions()

const REGION_BY_CODE = new Map<string, RegionOption>(ALL_REGIONS.map((item) => [item.code, item]))

export function getRegionOption(code: string): RegionOption | undefined {
  return REGION_BY_CODE.get(normalizeRegionCode(code))
}

export function normalizeRegionCode(raw: string): string {
  return raw.trim().toUpperCase()
}

export function isValidRegionCode(raw: string): boolean {
  return /^[A-Za-z]{2}$/.test(raw.trim())
}

export function regionToFlag(code: string): string {
  const normalized = normalizeRegionCode(code)
  if (!/^[A-Z]{2}$/.test(normalized) || normalized === 'XX' || normalized === 'ZZ') {
    return ''
  }
  const cp0 = 0x1f1e6 + normalized.charCodeAt(0) - 65
  const cp1 = 0x1f1e6 + normalized.charCodeAt(1) - 65
  return String.fromCodePoint(cp0, cp1)
}

export function formatNodeRegionSummary(region: string, location?: string | null): string {
  const code = normalizeRegionCode(region)
  const loc = location?.trim() ?? ''
  if (code && code !== 'XX' && loc) {
    return `${code} · ${loc}`
  }
  if (loc) {
    return loc
  }
  if (code && code !== 'XX') {
    return code
  }
  return '—'
}
