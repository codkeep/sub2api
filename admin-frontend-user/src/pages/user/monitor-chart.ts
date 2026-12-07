import type { MonitorSnapshot } from '@/services/api'
import { formatFixed } from '../../lib/number-format.ts'

export type MonitorTrendPoint = MonitorSnapshot['trend'][number]

// Match the old Vue chart's three-point window. Missing TTFT samples stay missing.
export function smoothMonitorTrend(values: (number | null)[]): (number | null)[] {
  if (values.length <= 2) return values
  return values.map((value, index) => {
    if (value == null) return null
    const previous = values[index - 1]
    const next = values[index + 1]
    return ((previous ?? 0) + value + (next ?? 0)) / (1 + Number(previous != null) + Number(next != null))
  })
}

export function formatMonitorChartMs(value: number | null | undefined, locale = 'en-US') {
  if (value == null || !Number.isFinite(value)) return '—'
  return value >= 1000 ? `${formatFixed(value / 1000, 1, locale)}s` : `${formatFixed(value, 0, locale)}ms`
}
