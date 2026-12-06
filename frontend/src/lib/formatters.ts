/**
 * Strict binary volume formatting (1 KiB = 1024 B) vs decimal network bandwidth formatting (1 Kbps = 1000 bps).
 */

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const
const BPS_UNITS = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps'] as const

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1)
  const value = bytes / Math.pow(1024, exponent)
  const unit = BYTE_UNITS[exponent] ?? 'B'
  return `${value >= 100 || exponent === 0 ? value.toFixed(0) : value.toFixed(2)} ${unit}`
}

export function formatBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 bps'
  const exponent = Math.min(Math.floor(Math.log(bps) / Math.log(1000)), BPS_UNITS.length - 1)
  const value = bps / Math.pow(1000, exponent)
  const unit = BPS_UNITS[exponent] ?? 'bps'
  return `${value >= 100 || exponent === 0 ? value.toFixed(0) : value.toFixed(2)} ${unit}`
}

/** Converts stored bytes/sec rates to bits/sec for human-readable bandwidth formatting. */
export function formatBytesPerSecAsBps(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 bps'
  return formatBps(bytesPerSec * 8)
}

export function currentStatMonth(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

export function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date)
}

export const DEFAULT_BILLING_CURRENCY = 'CNY'
export const BYTES_PER_GB = 1_000_000_000

const CURRENCY_REGION_MAP: Record<string, string> = {
  CNY: 'CN',
  USD: 'US',
  EUR: 'EU',
  JPY: 'JP',
  HKD: 'HK',
  GBP: 'GB',
}

export function currencyToRegion(currency: string): string {
  return CURRENCY_REGION_MAP[currency.trim().toUpperCase()] ?? 'CN'
}

export function calcTrafficCost(bytes: number, pricePerGb: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  if (!Number.isFinite(pricePerGb) || pricePerGb <= 0) return 0
  return (bytes / BYTES_PER_GB) * pricePerGb
}

export function formatCurrencyAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '0.00'
  if (amount < 0.01) return amount.toFixed(4)
  return amount.toFixed(2)
}

export function formatTimeShort(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}
