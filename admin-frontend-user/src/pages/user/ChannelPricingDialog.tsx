import { PortalDialog } from '@/components/common/PortalDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatUnitPrice } from '@/lib/number-format'
import { Badge } from '@/components/ui/badge'
import type { ChannelModel, ChannelModelPricing, ChannelPlatform, ChannelPricingInterval, PublicSettings } from '@/types'

import { namedTierLabel, tokenTierLabel } from './model-plaza-pricing'

export type PricingSelection = { section: ChannelPlatform; model: ChannelModel }

const inherited = (price?: number | null, base?: number | null, multiplier?: number | null) => price ?? (base == null ? null : base * (multiplier ?? 1))

function intervalRates(interval: ChannelPricingInterval, base: ChannelModelPricing): ChannelPricingInterval {
  return {
    ...interval,
    input_price: inherited(interval.input_price, base.input_price, interval.input_multiplier),
    output_price: inherited(interval.output_price, base.output_price, interval.output_multiplier),
    cache_write_price: inherited(interval.cache_write_price, base.cache_write_price, interval.cache_write_multiplier),
    cache_write_1h_price: inherited(interval.cache_write_1h_price ?? interval.cache_write_price, base.cache_write_1h_price, interval.cache_write_multiplier),
    cache_write_12h_price: interval.cache_write_12h_price ?? (base.cache_write_12h_price == null ? null : inherited(interval.cache_write_price, base.cache_write_12h_price, interval.cache_write_multiplier)),
    cache_read_price: inherited(interval.cache_read_price, base.cache_read_price, interval.cache_read_multiplier),
  }
}

export function ChannelPricingDialog({ selection, settings, onClose, returnFocus }: { selection: PricingSelection; settings?: PublicSettings; onClose: () => void; returnFocus: () => HTMLElement | null }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const scaled = (value: number) => formatUnitPrice(value, 10, numberLocale)
  const { section, model } = selection
  const pricing = model.pricing
  const groupUnits = [...new Set(section.groups.map((group) => group.pricing_unit || (group.subscription_type === 'subscription' ? 'points' : 'usd')))]
  const units = groupUnits.length ? groupUnits : ['usd']
  const billingTypes = [...new Set(section.groups.map((group) => group.subscription_type === 'subscription' ? text('channels.pricing.subscription') : text('channels.pricing.balance')))]
  const modes: Record<string, string> = { token: text('channels.pricing.perToken'), per_request: text('channels.pricing.perRequest'), image: text('channels.pricing.perImage'), video: text('channels.pricing.perSecond') }
  const tokenMode = pricing?.billing_mode === 'token'
  const perMillion = text('channels.pricing.1mTokens')
  const perItem = pricing?.billing_mode === 'video' ? text('channels.pricing.second') : pricing?.billing_mode === 'image' ? text('channels.pricing.image') : text('channels.pricing.request')
  const tokenFields = [
    ['input_price', text('channels.pricing.input')], ['output_price', text('channels.pricing.output')],
    ['cache_write_price', text('channels.pricing.cacheWrite')], ['cache_write_1h_price', text('channels.pricing.cacheWrite1h')],
    ['cache_write_12h_price', text('channels.pricing.cacheWrite12h')], ['cache_read_price', text('channels.pricing.cacheRead')],
  ] as const

  function price(value: number | null | undefined, scale: number) {
    if (value == null || !Number.isFinite(value)) return '—'
    return units.map((id) => {
      if (id === 'usd') {
        const amount = scaled(value * scale)
        return amount === '—' ? amount : `$${amount}`
      }
      const unit = settings?.subscription_units?.find((candidate) => candidate.id === id)
      const label = unit?.name || (id === 'points' ? settings?.subscription_unit_name || text('channels.pricing.points') : id)
      const amount = scaled(value * scale * (unit?.units_per_usd || 1))
      return amount === '—' ? amount : `${amount} ${label}`
    }).join(' · ')
  }

  function rateRows(entries: ReadonlyArray<readonly [string, number | null | undefined]>, scale: number, unit: string) {
    const known = entries.filter((entry) => entry[1] != null)
    return known.length ? <dl className="divide-y rounded-lg border text-sm">{known.map(([label, value]) => <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 px-3 py-2" key={label}><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{price(value, scale)} <span className="text-xs text-muted-foreground">{unit}</span></dd></div>)}</dl> : <p className="text-sm text-muted-foreground">{text('channels.pricing.basePricesAreNotPublished')}</p>
  }

  return <PortalDialog title={model.name} description={text('channels.pricing.basePricesPublishedForThisChannel')} onClose={onClose} returnFocus={returnFocus}>
    {!pricing ? <p className="text-sm text-muted-foreground">{text('channels.pricing.thisChannelHasNotPublishedPricing')}</p> : <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5"><Badge variant="outline">{model.platform || section.platform}</Badge><Badge variant="secondary">{modes[pricing.billing_mode] || pricing.billing_mode || '—'}</Badge>{billingTypes.map((type) => <Badge variant="outline" key={type}>{type}</Badge>)}</div>
      {tokenMode
        ? rateRows([...tokenFields.map(([key, label]) => [label, pricing[key]] as const), [text('channels.pricing.imageInput'), pricing.image_input_price], [text('channels.pricing.imageOutput'), pricing.image_output_price]], 1_000_000, perMillion)
        : rateRows(pricing.billing_mode === 'image' ? [[text('channels.pricing.imageOutput'), pricing.image_output_price ?? pricing.per_request_price]] : [[text('channels.pricing.basePrice'), pricing.per_request_price]], 1, perItem)}
      {!!pricing.intervals?.length && <section className="space-y-2"><h3 className="text-sm font-semibold">{text('channels.pricing.pricingTiers')}</h3><div className="divide-y rounded-lg border text-sm">{pricing.intervals.map((interval, index) => {
        const rates = intervalRates(interval, pricing)
        const range = tokenMode ? tokenTierLabel(interval, numberLocale) : namedTierLabel(interval, index, text)
        return <details key={`${range}-${index}`} className="px-3 py-2.5"><summary className="cursor-pointer break-words focus-visible:outline focus-visible:outline-2">{range}{tokenMode && <span className="ml-2 text-xs text-muted-foreground">{price(rates.input_price, 1_000_000)} / {price(rates.output_price, 1_000_000)}</span>}</summary><div className="mt-2">{tokenMode ? rateRows(tokenFields.map(([key, label]) => [label, rates[key]]), 1_000_000, perMillion) : rateRows([[text('channels.pricing.tierPrice'), rates.per_request_price]], 1, perItem)}</div></details>
      })}</div></section>}
      {!!Object.keys(pricing.reasoning_effort_multipliers ?? {}).length && <section><h3 className="mb-2 text-sm font-semibold">{text('channels.pricing.reasoningEffortMultipliers')}</h3><div className="flex flex-wrap gap-1.5">{Object.entries(pricing.reasoning_effort_multipliers ?? {}).map(([effort, rate]) => <Badge key={effort} variant="outline" className="tabular-nums">{effort} {formatMultiplier(rate, numberLocale)}</Badge>)}</div></section>}
    </div>}
  </PortalDialog>
}
