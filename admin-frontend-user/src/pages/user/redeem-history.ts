import { formatLocale, getTranslator, type Locale } from '../../i18n/index.ts'
import type { RedeemHistoryItem } from '../../types.ts'

type ActivityTone = 'subscription' | 'balanceAdded' | 'balanceDeducted' | 'concurrencyAdded' | 'concurrencyReduced' | 'neutral'

export function describeRedeemActivity(row: RedeemHistoryItem, locale: Locale, fallbackGroupName?: string) {
  const text = getTranslator(locale)
  const format = formatLocale(locale)
  const isAdminBalance = row.type === 'admin_balance'
  const isAdminConcurrency = row.type === 'admin_concurrency'
  const adjustment = row.type.startsWith('admin_')
  const valid = Number.isFinite(row.value)
  const reduced = row.value < 0
  let tone: ActivityTone = 'neutral'
  let groupValue: { before: string; name: string; after: string } | undefined
  let title = text('redeem.otherActivity')
  let value = valid ? row.value.toLocaleString(format) : '—'

  if (row.type === 'subscription') {
    tone = 'subscription'
    title = text('redeem.subscriptionAssigned')
    // Older records may store the duration in value. It is never a points balance.
    const days = row.validity_days || Math.round(row.value)
    const duration = Number.isFinite(days) && days > 0 ? text(days === 1 ? 'redeem.day' : 'redeem.days', { days: days.toLocaleString(format) }) : undefined
    const group = row.group?.name?.trim() || fallbackGroupName?.trim()
    if (group) {
      const [before = '', after = ''] = duration ? text('redeem.subscriptionDurationAndGroup', { duration }).split('{group}') : []
      groupValue = { before, name: group, after }
      value = before + group + after
    } else value = duration || '—'
  } else if (row.type === 'balance' || isAdminBalance) {
    tone = reduced ? 'balanceDeducted' : 'balanceAdded'
    title = isAdminBalance ? text(reduced ? 'redeem.balanceDeductedAdmin' : 'redeem.balanceAddedAdmin') : text('redeem.balanceRedemption')
    if (valid) value = row.value.toLocaleString(format, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', signDisplay: 'always' })
  } else if (row.type === 'concurrency' || isAdminConcurrency) {
    tone = reduced ? 'concurrencyReduced' : 'concurrencyAdded'
    title = isAdminConcurrency ? text(reduced ? 'redeem.concurrencyReducedAdmin' : 'redeem.concurrencyAddedAdmin') : text('redeem.concurrencyRedemption')
    if (valid) value = text(Math.abs(row.value) === 1 ? 'redeem.request' : 'redeem.requests', { count: row.value.toLocaleString(format, { signDisplay: 'always' }) })
  }

  const maskedCode = !adjustment && row.code ? (row.code.length > 8 ? `${row.code.slice(0, 8)}…` : '••••') : undefined
  return {
    title,
    value,
    groupValue,
    tone,
    maskedCode,
    source: adjustment ? text('redeem.adminAdjustment') : undefined,
    // The user-history DTO intentionally supplies reasons for these two adjustment types.
    note: isAdminBalance || isAdminConcurrency ? row.notes?.trim() : undefined,
  }
}

export function formatRedeemActivityTime(value: string | null, locale: Locale) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? date.toLocaleString(formatLocale(locale), {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }) : '—'
}
