import { formatLocale, getTranslator, type Locale } from '../i18n/index.ts'
import type { PublicSettings, SubscriptionGroup } from '@/types'

type QuotaGroup = Pick<SubscriptionGroup, 'pricing_unit' | 'subscription_type'> | undefined
type QuotaSettings = Pick<PublicSettings, 'subscription_units' | 'subscription_unit_name'> | undefined

export function resolveSubscriptionUnit(group: QuotaGroup, settings: QuotaSettings, fallbackPoints: string) {
  const id = group?.pricing_unit || (group?.subscription_type === 'subscription' ? 'points' : 'usd')
  if (id === 'usd') return { id, rate: 1, name: 'USD' }
  const unit = settings?.subscription_units?.find((item) => item.id === id)
  const configuredRate = unit?.units_per_usd
  const rate = typeof configuredRate === 'number' && Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : 1
  const name = unit?.name || (id === 'points' ? settings?.subscription_unit_name || fallbackPoints : id)
  return { id, rate, name }
}

const formatQuotaValue = (format: Intl.NumberFormat, value: number) => Number.isFinite(value) ? format.format(value) : '—'

export function quotaAmount(value: number, group: QuotaGroup, settings: QuotaSettings, locale: Locale) {
  const { id, rate, name } = resolveSubscriptionUnit(group, settings, getTranslator(locale)('subscriptions.unit.points'))
  const format = new Intl.NumberFormat(formatLocale(locale), {
    maximumFractionDigits: 6,
    ...(id === 'usd' && { style: 'currency', currency: 'USD' }),
  })
  const display = formatQuotaValue(format, value * rate)
  return id === 'usd' || display === '—' ? display : `${display} ${name}`
}

export function quotaAmountPair(used: number, reference: number, group: QuotaGroup, settings: QuotaSettings, locale: Locale, precision: 'default' | 'compact' = 'default') {
  const { id, rate, name } = resolveSubscriptionUnit(group, settings, getTranslator(locale)('subscriptions.unit.points'))
  const format = new Intl.NumberFormat(formatLocale(locale), {
    minimumFractionDigits: id === 'usd' && precision === 'default' ? 2 : 0,
    maximumFractionDigits: precision === 'compact' ? 2 : 6,
  })
  const values = { used: formatQuotaValue(format, used * rate), reference: formatQuotaValue(format, reference * rate), unit: name }
  return { ...values, text: `${values.used} / ${values.reference} ${values.unit}` }
}
