import { GroupLabel } from '@/components/common/GroupLabel'
import { Clock3 } from 'lucide-react'
import { PortalDialog } from '@/components/common/PortalDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatRate } from '@/lib/number-format'
import { Badge } from '@/components/ui/badge'
import type { PublicSettings } from '@/types'
import { baseUnitPrice, billingLabel, billingMode, clockTime, groupRate, modelRate, namedTierLabel, periodWindow, plazaPriceFormatter, resolvePlazaTier, tokenScale, tokenTierLabel, unitSuffix, type PlazaGroup, type PlazaModel, type PlazaText, type TokenPrices } from './model-plaza-pricing'

export type PlazaSelection = { group: PlazaGroup; model: PlazaModel }

export function peakDescription(group: PlazaGroup, settings: PublicSettings | undefined, text: PlazaText, locale: string) {
  if (!group.peak_rate_enabled || !group.peak_start || !group.peak_end || group.peak_rate_multiplier == null) return null
  const window = `${clockTime(group.peak_start)}–${clockTime(group.peak_end)}`
  const timezone = settings?.server_utc_offset || text('models.pricingDialog.serverTime')
  return text('models.pricingDialog.peakAdditional', { window, timezone, rate: formatRate(group.peak_rate_multiplier, locale) })
}

export function PlazaPricingDialog({ selection, settings, onClose }: { selection: PlazaSelection; settings?: PublicSettings; onClose: () => void }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const { group, model } = selection
  const mode = billingMode(model)
  const tokenMode = mode === 'token'
  const pricing = model.pricing
  const official = model.official_pricing
  const rate = modelRate(group, model)
  const format = plazaPriceFormatter(settings, group, text, numberLocale)
  const timed = tokenMode ? model.time_pricing : undefined
  const peak = peakDescription(group, settings, text, numberLocale)
  const tokenFields: Array<[keyof TokenPrices, string]> = [
    ['input_price', text('models.pricingDialog.input')], ['output_price', text('models.pricingDialog.output')], ['cache_read_price', text('models.pricingDialog.cacheRead')],
    ['cache_write_price', text('models.pricingDialog.cacheWrite')], ['cache_write_1h_price', text('models.pricingDialog.cacheWrite1h')], ['cache_write_12h_price', text('models.pricingDialog.cacheWrite12h')],
  ]
  const tiers = tokenMode ? [...(pricing?.intervals ?? [])].sort((a, b) => a.min_tokens - b.min_tokens) : (pricing?.intervals ?? []).filter((tier) => tier.per_request_price != null)
  const referenceTiers = [...(official?.intervals ?? [])].sort((a, b) => a.min_tokens - b.min_tokens)

  function priceList(rows: Array<readonly [string, number | null | undefined]>, scale: number, rate: number, suffix: string, reference = false) {
    const available = rows.filter(([, value]) => value != null)
    if (!available.length) return <p className="text-sm text-muted-foreground">{text('models.pricingDialog.noUnitPricePublished')}</p>
    return <dl className="divide-y rounded-lg border bg-card/50 text-sm">{available.map(([name, value]) => <div key={name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2">
      <dt className="text-muted-foreground">{name}</dt><dd className="text-right font-medium tabular-nums">{format(value, scale, rate, reference)} <span className="text-xs font-normal text-muted-foreground">{suffix}</span></dd>
    </div>)}</dl>
  }

  function tokenPrices(prices: TokenPrices, rate: number, reference = false) {
    return priceList(tokenFields.map(([key, label]) => [label, prices[key]]), tokenScale, rate, unitSuffix('token', text), reference)
  }

  function paidTokens(multiplier: number, includeMedia = false) {
    if (!pricing) return null
    if (!tiers.length) {
      const lines = tokenFields.map(([key, label]) => [label, pricing[key]] as const)
      return priceList(includeMedia ? [...lines, [text('models.pricingDialog.imageInputTokens'), pricing.image_input_price], [text('models.pricingDialog.imageOutputTokens'), pricing.image_output_price]] : lines, tokenScale, multiplier, unitSuffix('token', text))
    }
    return <div className="space-y-2">{tiers.map((tier, index) => <details className="rounded-lg border px-3 py-2.5" key={`${tier.min_tokens}/${tier.max_tokens}/${index}`} open={index === 0}>
      <summary className="cursor-pointer text-sm font-medium">{tokenTierLabel(tier, numberLocale)}</summary><div className="mt-2">{tokenPrices(resolvePlazaTier(tier, pricing), multiplier)}</div>
    </details>)}</div>
  }

  return <PortalDialog wide title={model.name} description={<>{model.platform || group.platform} · <GroupLabel group={group} variant="text">{group.name}</GroupLabel></>} onClose={onClose}>
    <div className="space-y-5">
      <div className="flex flex-wrap gap-1.5">
        <Badge variant="secondary">{billingLabel(mode, text)}</Badge>
        <Badge variant="outline">{text('models.pricingDialog.effectiveRate')} {formatMultiplier(rate, numberLocale)}</Badge>
        {rate !== groupRate(group) && <Badge variant="outline">{text('models.pricingDialog.mediaSpecificRate')}</Badge>}
        {group.is_exclusive && <Badge variant="outline">{text('models.pricingDialog.exclusive')}</Badge>}
        {group.subscription_type === 'subscription' && <Badge variant="outline">{text('models.pricingDialog.subscription')}</Badge>}
      </div>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">{text('models.pricingDialog.standardRates')}</h3>
        {pricing ? tokenMode ? paidTokens(rate, true) : priceList(tiers.length ? tiers.map((tier, index) => [namedTierLabel(tier, index, text), tier.per_request_price]) : [[billingLabel(mode, text), baseUnitPrice(model)]], 1, rate, unitSuffix(mode, text))
          : <p className="text-sm text-muted-foreground">{text('models.pricingDialog.noChannelPricingPublished')}</p>}
        {tokenMode && tiers.length > 1 && <p className="text-xs leading-5 text-muted-foreground">
          {model.long_context_basis === 'marginal' ? text('models.pricingDialog.onlyTokensAboveEachThresholdAre') : text('models.pricingDialog.theSelectedContextTierAppliesTo')}
        </p>}
        {group.long_context_pricing_enabled === false && referenceTiers.length > 1 && <p className="text-xs leading-5 text-muted-foreground">{text('models.pricingDialog.thisGroupDoesNotUseLong')}</p>}
        {peak && <p className="flex gap-1.5 text-xs leading-5 text-muted-foreground"><Clock3 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{peak}</p>}
      </section>
      {!!timed?.periods?.length && <section className="space-y-2">
        <h3 className="text-sm font-semibold">{text('models.pricingDialog.timeBasedRates')}</h3>
        <p className="text-xs leading-5 text-muted-foreground">{timed.timezone}{timed.weekdays_only ? text('models.pricingDialog.weekdaysOnlyStandardRatesApplyOn') : ''}{peak ? text('models.pricingDialog.thePeakMultiplierAlsoAppliesDuring') : ''}</p>
        {timed.periods.map((period, index) => <details key={`${period.start_time}/${index}`} className="rounded-lg border px-3 py-2.5">
          <summary className="cursor-pointer text-sm font-medium">{periodWindow(period)} <span className="ml-1 text-xs text-muted-foreground">{formatMultiplier(period.multiplier, numberLocale)}</span></summary>
          <div className="mt-2">{paidTokens(rate * period.multiplier)}</div>
        </details>)}
      </section>}
      {!!Object.keys(pricing?.reasoning_effort_multipliers ?? {}).length && <section className="space-y-2"><h3 className="text-sm font-semibold">{text('models.pricingDialog.reasoningEffortMultipliers')}</h3><div className="flex flex-wrap gap-1.5">{Object.entries(pricing?.reasoning_effort_multipliers ?? {}).map(([effort, multiplier]) => <Badge key={effort} variant="outline">{effort} {formatMultiplier(multiplier, numberLocale)}</Badge>)}</div></section>}
      {official && <section className="space-y-2"><h3 className="text-sm font-semibold">{text('models.pricingDialog.officialReferenceRatesUsd')}</h3>
        <p className="text-xs text-muted-foreground">{text('models.pricingDialog.groupAndTimeMultipliersAreNot')}</p>
        {referenceTiers.length ? referenceTiers.map((tier, index) => <details key={`${tier.min_tokens}/${tier.max_tokens}/${index}`} open={index === 0} className="rounded-lg border px-3 py-2.5"><summary className="cursor-pointer text-sm font-medium">{tokenTierLabel(tier, numberLocale)}</summary><div className="mt-2">{tokenPrices(tier, 1, true)}</div></details>) : tokenPrices(official, 1, true)}
      </section>}
    </div>
  </PortalDialog>
}
