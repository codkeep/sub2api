import type { DashboardSnapshot, UsageRollup } from '@/services/api'

export type Granularity = 'day' | 'hour'
export type TrendPoint = NonNullable<DashboardSnapshot['trend']>[number]
export type UsageMetric = 'total_tokens' | 'actual_cost'

// Ported from the user views in frontend/src/components/charts and
// frontend/src/components/user/dashboard/UserDashboardCharts.vue.
export const distributionColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16', '#06b6d4', '#a855f7']
export const groupDistributionColors = distributionColors.slice(0, 10)
export const dashboardDistributionColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16']

export function finiteNumber(value: number | null | undefined) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

export function rankDistribution<T extends UsageRollup>(rows: readonly T[], metric: UsageMetric): T[] {
  return [...rows].sort((a, b) => finiteNumber(b[metric]) - finiteNumber(a[metric]))
}

export function formatChartTokens(value: number | null | undefined, locale?: string) {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(2)}K`
  return value.toLocaleString(locale)
}

export function formatDashboardTokens(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`
  return String(value)
}

export function formatChartCost(value: number) {
  if (value >= 1000) return `${(value / 1000).toFixed(2)}K`
  if (value >= 1) return value.toFixed(2)
  if (value >= 0.01) return value.toFixed(3)
  return value.toFixed(4)
}

export function cacheHitPercent(point: TrendPoint) {
  const totalPromptTokens = point.input_tokens + point.cache_read_tokens + point.cache_creation_tokens
  return totalPromptTokens > 0 ? (point.cache_read_tokens / totalPromptTokens) * 100 : 0
}

export function granularityForRange(start: string, end: string): Granularity {
  // The dates represent calendar days. Use UTC so a 25-hour local day still counts as one day.
  return (Date.parse(end) - Date.parse(start)) <= 86_400_000 ? 'hour' : 'day'
}
