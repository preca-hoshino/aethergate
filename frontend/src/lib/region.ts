export interface RegionOption {
  code: string
  zh: string
  en: string
}

export const COMMON_REGIONS: ReadonlyArray<RegionOption> = [
  { code: 'JP', zh: '日本', en: 'Japan' },
  { code: 'HK', zh: '中国香港', en: 'Hong Kong' },
  { code: 'SG', zh: '新加坡', en: 'Singapore' },
  { code: 'TW', zh: '中国台湾', en: 'Taiwan' },
  { code: 'US', zh: '美国', en: 'United States' },
  { code: 'KR', zh: '韩国', en: 'South Korea' },
  { code: 'GB', zh: '英国', en: 'United Kingdom' },
  { code: 'DE', zh: '德国', en: 'Germany' },
  { code: 'FR', zh: '法国', en: 'France' },
  { code: 'NL', zh: '荷兰', en: 'Netherlands' },
  { code: 'CA', zh: '加拿大', en: 'Canada' },
  { code: 'AU', zh: '澳大利亚', en: 'Australia' },
  { code: 'CN', zh: '中国大陆', en: 'China' },
  { code: 'CH', zh: '瑞士', en: 'Switzerland' },
  { code: 'SE', zh: '瑞典', en: 'Sweden' },
  { code: 'FI', zh: '芬兰', en: 'Finland' },
  { code: 'IE', zh: '爱尔兰', en: 'Ireland' },
  { code: 'IT', zh: '意大利', en: 'Italy' },
  { code: 'ES', zh: '西班牙', en: 'Spain' },
  { code: 'PL', zh: '波兰', en: 'Poland' },
  { code: 'TR', zh: '土耳其', en: 'Turkey' },
  { code: 'IN', zh: '印度', en: 'India' },
  { code: 'BR', zh: '巴西', en: 'Brazil' },
  { code: 'MY', zh: '马来西亚', en: 'Malaysia' },
  { code: 'TH', zh: '泰国', en: 'Thailand' },
  { code: 'VN', zh: '越南', en: 'Vietnam' },
  { code: 'ID', zh: '印度尼西亚', en: 'Indonesia' },
  { code: 'PH', zh: '菲律宾', en: 'Philippines' },
  { code: 'AE', zh: '阿联酋', en: 'UAE' },
  { code: 'RU', zh: '俄罗斯', en: 'Russia' },
]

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
