import type { MessageKey } from '@/i18n'

export const usageDatePresets = [
  ['today', 'usage.date.today'],
  ['yesterday', 'usage.date.yesterday'],
  ['last24Hours', 'usage.date.last24Hours'],
  ['last7Days', 'usage.date.last7Days'],
  ['last14Days', 'usage.date.last14Days'],
  ['last30Days', 'usage.date.last30Days'],
  ['thisMonth', 'usage.date.thisMonth'],
  ['lastMonth', 'usage.date.lastMonth'],
] as const satisfies ReadonlyArray<readonly [string, MessageKey]>

export type DatePreset = (typeof usageDatePresets)[number][0]
export type UsageDates = { start_date: string; end_date: string }
export type DateRange = { preset: DatePreset | null; dates: UsageDates }

function calendarDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function shiftDays(date: Date, days: number) {
  const shifted = new Date(date)
  shifted.setDate(shifted.getDate() + days)
  return shifted
}

export function latestUsageDate(now = new Date()) {
  return calendarDate(shiftDays(now, 1))
}

export function rangeForPreset(preset: DatePreset, now = new Date()): DateRange {
  let start = now
  let end = now
  switch (preset) {
    case 'today': break
    case 'yesterday': start = end = shiftDays(now, -1); break
    // The legacy API still expects local calendar dates, not timestamps.
    case 'last24Hours': start = new Date(now.getTime() - 86_400_000); break
    case 'last7Days': start = shiftDays(now, -6); break
    case 'last14Days': start = shiftDays(now, -13); break
    case 'last30Days': start = shiftDays(now, -29); break
    case 'thisMonth': start = new Date(now.getFullYear(), now.getMonth(), 1); break
    case 'lastMonth':
      start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      end = new Date(now.getFullYear(), now.getMonth(), 0)
      break
  }
  return { preset, dates: { start_date: calendarDate(start), end_date: calendarDate(end) } }
}

export function detectDatePreset(dates: UsageDates, now = new Date()): DatePreset | null {
  for (const [preset] of usageDatePresets) {
    const candidate = rangeForPreset(preset, now).dates
    if (candidate.start_date === dates.start_date && candidate.end_date === dates.end_date) return preset
  }
  return null
}
