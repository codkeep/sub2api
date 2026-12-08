import { formatLocale, type Locale } from '../../i18n/index.ts'
import { formatMultiplier, formatNumber } from '../../lib/number-format.ts'
import type { KeyGroup } from '@/types'
import { formatUsageUsd } from './usage-format.ts'

// Drop redundant decimals in the list without hiding small nonzero charges.
export function formatKeyListCost(value: number | null | undefined, locale = 'en-US') {
  const small = value != null && value !== 0 && Math.abs(value) < 0.0001
  return formatNumber(value, locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2, maximumFractionDigits: small ? 8 : 4,
  })
}

// Legacy lists round both amounts to cents; detailed usage keeps four decimals.
export function formatKeyLimitAmounts(used: number | null | undefined, limit: number, usedDigits: 2 | 4, locale = 'en-US') {
  return `${formatUsageUsd(used ?? 0, usedDigits, locale)} / ${formatUsageUsd(limit, 2, locale)}`
}

const timestampFormatters = {
  en: createTimestampFormatter('en'),
  zh: createTimestampFormatter('zh'),
}

function createTimestampFormatter(locale: Locale) {
  return new Intl.DateTimeFormat(formatLocale(locale), {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
}

export function formatKeyDateTime(value: string | null | undefined, locale: Locale) {
  const timestamp = value ? Date.parse(value) : NaN
  return Number.isFinite(timestamp) ? timestampFormatters[locale].format(timestamp) : '—'
}

export function formatKeyResetCountdown(reset: string | null | undefined, now: number) {
  const remaining = reset ? Date.parse(reset) - now : NaN
  if (!Number.isFinite(remaining)) return null
  if (remaining <= 0) return { status: 'due' } as const
  const minutes = Math.floor(remaining / 60_000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const duration = days > 0 ? `${days}d ${hours % 24}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`
  return { status: 'remaining', duration } as const
}

export function formatKeyMultiplier(value: number, locale = 'en-US') {
  return formatMultiplier(value, locale, 'suffix')
}

export function formatKeyPeakRate(group?: KeyGroup, serverOffset?: string | null, locale = 'en-US') {
  if (!group?.peak_rate_enabled || !group.peak_start || !group.peak_end) return null
  const window = `${group.peak_start}–${group.peak_end}`
  const timezone = serverOffset ? ` (UTC${serverOffset})` : ''
  const multiplier = formatMultiplier(group.peak_rate_multiplier ?? 1, locale)
  return { multiplier, schedule: `${window}${timezone}`, title: `${window} ${multiplier}${timezone}` }
}
