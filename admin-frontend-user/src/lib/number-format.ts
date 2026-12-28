type DisplayNumber = number | null | undefined

const formatters = new Map<string, Intl.NumberFormat>()

export function formatNumber(value: DisplayNumber, locale = 'en-US', options?: Intl.NumberFormatOptions) {
  if (value == null || !Number.isFinite(value)) return '—'
  const resolvedOptions = options ?? { maximumFractionDigits: 2 }
  const key = `${locale}:${JSON.stringify(resolvedOptions)}`
  let formatter = formatters.get(key)
  if (!formatter) {
    // Tables and chart tooltips reuse the same locale/precision combinations.
    if (formatters.size >= 64) formatters.clear()
    formatter = new Intl.NumberFormat(locale, resolvedOptions)
    formatters.set(key, formatter)
  }
  return formatter.format(value === 0 ? 0 : value)
}

export function formatFixed(value: DisplayNumber, digits: number, locale = 'en-US') {
  return formatNumber(value, locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function formatUsd(value: DisplayNumber, locale = 'en-US', digits = 2) {
  return formatNumber(value, locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
}

// Keep model pricing precision without scientific notation or rounding a tiny price to zero.
export function formatUnitPrice(value: DisplayNumber, digits: number, locale = 'en-US', minimumFractionDigits = 0) {
  if (value == null || !Number.isFinite(value)) return '—'
  if (minimumFractionDigits === 0 || (value !== 0 && Math.abs(value) < 10 ** -minimumFractionDigits)) {
    return formatNumber(value, locale, { maximumSignificantDigits: digits })
  }
  return formatNumber(Number(value.toPrecision(digits)), locale, { minimumFractionDigits, maximumFractionDigits: digits })
}

// Configured rates may be very small. Display them as decimals, not scientific notation or 0.
export function formatRate(value: DisplayNumber, locale = 'en-US') {
  return formatNumber(value, locale, { maximumSignificantDigits: 21 })
}

export function formatMultiplier(value: DisplayNumber, locale = 'en-US', position: 'prefix' | 'suffix' = 'prefix') {
  const rate = formatRate(value, locale)
  if (rate === '—') return rate
  return position === 'suffix' ? `${rate}x` : `×${rate}`
}

export function formatRatioPercent(value: DisplayNumber, locale = 'en-US', digits?: number) {
  return formatNumber(value, locale, digits == null
    ? { style: 'percent', maximumFractionDigits: 2 }
    : { style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits })
}

// API fee and rebate rates are already expressed in percentage points (e.g. 2.5 means 2.5%).
export function formatPercent(value: DisplayNumber, locale = 'en-US', digits?: number) {
  return formatRatioPercent(value == null ? value : value / 100, locale, digits)
}
