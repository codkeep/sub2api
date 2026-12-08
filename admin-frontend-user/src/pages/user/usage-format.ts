import type { PublicSettings, SubscriptionGroup } from '@/types'
import { formatFixed, formatNumber } from '../../lib/number-format.ts'
import { resolveSubscriptionUnit } from '../../lib/subscription-units.ts'

export function formatUsageUsd(value: number | null | undefined, digits: 2 | 4 | 6 | 8 = 4, locale = 'en-US') {
  return formatNumber(value, locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits })
}

// Summary cards show the same ms/s precision as the legacy user dashboard.
export function formatAverageDuration(ms: number | null | undefined, locale = 'en-US') {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  return ms < 1000 ? `${formatFixed(ms, 0, locale)}ms` : `${formatFixed(ms / 1000, 2, locale)}s`
}

// Individual requests may run for minutes or hours.
export function formatRequestDuration(ms: number | null | undefined, locale = 'en-US') {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${formatFixed(ms, 0, locale)}ms`
  if (ms < 60_000) return `${formatFixed(ms / 1000, 2, locale)}s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 3600) return `${formatNumber(Math.floor(seconds / 60), locale)}m ${formatNumber(seconds % 60, locale)}s`
  return `${formatNumber(Math.floor(seconds / 3600), locale)}h ${formatNumber(Math.floor((seconds % 3600) / 60), locale)}m`
}

export function formatUsageCharge(
  value: number | null | undefined,
  group: Pick<SubscriptionGroup, 'pricing_unit' | 'subscription_type'> | undefined,
  settings: Pick<PublicSettings, 'subscription_units' | 'subscription_unit_name'> | undefined,
  fallbackPoints: string,
  digits: 4 | 6 | 8,
  locale = 'en-US',
) {
  if (value == null || !Number.isFinite(value)) return '—'
  const { id, rate, name } = resolveSubscriptionUnit(group, settings, fallbackPoints)
  if (id === 'usd') return formatUsageUsd(value, digits, locale)
  const converted = value * rate
  return Number.isFinite(converted) ? `${formatNumber(converted, locale, { maximumSignificantDigits: 10 })} ${name}` : '—'
}

export function formatUsageMultiplier(value: number | null | undefined, locale = 'en-US') {
  if (value == null || !Number.isFinite(value)) return '—'
  const precision = value !== 0 && Math.abs(value) < 0.0001
    ? { minimumSignificantDigits: 2, maximumSignificantDigits: 2 }
    : { minimumFractionDigits: 2, maximumFractionDigits: 4 }
  return `×${formatNumber(value, locale, precision)}`
}

// Use the legacy table's compact K/M notation; the detail panel keeps exact counts.
export function formatUsageCacheTokens(value: number, locale = 'en-US') {
  if (value >= 1_000_000) return `${formatFixed(value / 1_000_000, 1, locale)}M`
  if (value >= 1_000) return `${formatFixed(value / 1_000, 1, locale)}K`
  return formatNumber(value, locale)
}

export function formatOutputRate(value: number | null | undefined, locale = 'en-US') {
  return value != null && Number.isFinite(value) ? `${formatFixed(value, 1, locale)} tok/s` : '—'
}
