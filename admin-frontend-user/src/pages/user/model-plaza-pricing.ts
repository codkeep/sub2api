import type { Translate } from '@/i18n'
import { formatNumber, formatUnitPrice } from '@/lib/number-format'
import type { ChannelGroup, ChannelModel, ChannelModelPricing, ChannelPricingInterval, PublicSettings } from '@/types'

export type TokenPrices = Pick<ChannelModelPricing, 'input_price' | 'output_price' | 'cache_write_price' | 'cache_write_1h_price' | 'cache_write_12h_price' | 'cache_read_price'>

type OfficialPricing = TokenPrices & { intervals?: ChannelPricingInterval[] | null }
export type TimePeriod = { start_time: string; end_time: string; multiplier: number }

export interface PlazaModel extends ChannelModel {
  official_pricing: OfficialPricing | null
  long_context_basis?: 'whole_request' | 'marginal'
  time_pricing?: { timezone: string; weekdays_only?: boolean; periods: TimePeriod[] }
}

export interface PlazaGroup extends ChannelGroup {
  user_rate_multiplier?: number | null
  description: string
  image_rate_independent?: boolean
  image_rate_multiplier?: number
  video_rate_independent?: boolean
  video_rate_multiplier?: number
  long_context_pricing_enabled?: boolean
  models: PlazaModel[]
}

export interface PlazaResponse { description: string; groups: PlazaGroup[] }

export type PlazaText = Translate
export const tokenScale = 1_000_000
export const groupRate = (group: PlazaGroup) => group.user_rate_multiplier ?? group.rate_multiplier
export const billingMode = (model: PlazaModel) => model.pricing?.billing_mode || 'token'
export const clockTime = (value: string) => value.replace(/^(\d{2}:\d{2}):00$/, '$1')
export const periodWindow = (period: TimePeriod) => `${clockTime(period.start_time)}–${clockTime(period.end_time)}`
export const baseUnitPrice = (model: PlazaModel) => model.pricing?.per_request_price

export function modelRate(group: PlazaGroup, model: PlazaModel) {
  const mode = billingMode(model)
  if (mode === 'image' && group.image_rate_independent) return group.image_rate_multiplier ?? 1
  if (mode === 'video' && group.video_rate_independent) return Math.max(0, group.video_rate_multiplier ?? 1)
  return groupRate(group)
}

export function billingLabel(mode: string, text: PlazaText) {
  const labels: Record<string, string> = { token: 'Token', per_request: text('models.pricing.request'), image: text('models.pricing.image'), video: text('models.pricing.video') }
  return labels[mode] ?? mode
}

export function unitSuffix(mode: string, text: PlazaText) {
  if (mode === 'video') return text('models.pricing.second')
  if (mode === 'image') return text('models.pricing.image2')
  if (mode === 'token') return text('models.pricing.1mTokens')
  return text('models.pricing.request2')
}

export function plazaPriceFormatter(settings: PublicSettings | undefined, group: PlazaGroup, text: PlazaText, locale: string) {
  const unitId = group.pricing_unit || (group.subscription_type === 'subscription' ? 'points' : 'usd')
  const configuredUnit = settings?.subscription_units?.find((unit) => unit.id === unitId)
  const unit = unitId === 'usd' ? undefined : {
    factor: configuredUnit?.units_per_usd || 1,
    name: configuredUnit?.name || (unitId === 'points' ? settings?.subscription_unit_name?.trim() || text('models.pricing.pts') : unitId),
  }
  return (value: number | null | undefined, scale: number, rate: number, official = false) => {
    if (value == null || !Number.isFinite(value)) return '—'
    const displayUnit = !official && unit
    const total = value * scale * rate * (displayUnit ? displayUnit.factor : 1)
    const number = formatUnitPrice(total, 12, locale, 2)
    if (number === '—') return number
    return displayUnit ? `${number} ${displayUnit.name}` : `$${number}`
  }
}

export function tokenTierLabel(tier: ChannelPricingInterval, locale: string) {
  const min = formatNumber(tier.min_tokens, locale)
  const range = tier.max_tokens == null ? `> ${min} Token` : `${min} < Token ≤ ${formatNumber(tier.max_tokens, locale)}`
  const name = tier.tier_label?.trim()
  return name ? `${name} · ${range}` : range
}

export function namedTierLabel(tier: ChannelPricingInterval, index: number, text: PlazaText) {
  return tier.tier_label?.trim() || text('models.pricing.tier', { index: index + 1 })
}

export function resolvePlazaTier(tier: ChannelPricingInterval, base: TokenPrices): TokenPrices {
  function adjusted(value?: number | null, multiplier?: number | null) { return value == null ? null : value * (multiplier ?? 1) }
  return {
    input_price: tier.input_price ?? adjusted(base.input_price, tier.input_multiplier),
    output_price: tier.output_price ?? adjusted(base.output_price, tier.output_multiplier),
    cache_write_price: tier.cache_write_price ?? adjusted(base.cache_write_price, tier.cache_write_multiplier),
    cache_write_1h_price: tier.cache_write_1h_price ?? tier.cache_write_price ?? adjusted(base.cache_write_1h_price, tier.cache_write_multiplier),
    cache_write_12h_price: tier.cache_write_12h_price ?? (base.cache_write_12h_price == null ? null : tier.cache_write_price ?? adjusted(base.cache_write_12h_price, tier.cache_write_multiplier)),
    cache_read_price: tier.cache_read_price ?? adjusted(base.cache_read_price, tier.cache_read_multiplier),
  }
}
