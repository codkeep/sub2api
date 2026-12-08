import type { ReactNode } from 'react'
import { formatNumber } from '@/lib/number-format'
import type { PublicSettings, UsageLog } from '@/types'
import { billingModes, billingSource, labelFor, logTokens, type Translate } from './usage-data'
import { formatUsageCharge, formatUsageMultiplier } from './usage-format'
import { billingMode, cacheCreationBuckets, imageSizeBreakdown, isImageUsage, usageCostBreakdown, usageServiceTier, usageTokenCounts, usageUnitPrice } from './usage-record'

export type UsageFactsProps = { row: UsageLog; text: Translate; locale: string }
type Field = { label: string; value: ReactNode; note?: ReactNode }

export function UsageFactList({ items, numeric = false }: { items: Field[]; numeric?: boolean }) {
  return <dl className="usage-detail-fields" data-numeric={numeric || undefined}>
    {items.map(({ label, value, note }) => <div key={label}>
      <dt>{label}</dt><dd>{value}{note && <div className="usage-detail-note">{note}</div>}</dd>
    </div>)}
  </dl>
}

export function UsageDetailSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="usage-detail-section"><h3>{title}</h3>{children}</section>
}

const serviceTiers = [
  ['standard', 'usage.detail.tierStandard'], ['priority', 'usage.detail.tierPriority'],
  ['ultrafast', 'usage.detail.tierUltrafast'], ['flex', 'usage.detail.tierFlex'],
] as const
const sizeSources = [
  ['input', 'usage.detail.imageSourceInput'], ['output', 'usage.detail.imageSourceOutput'],
  ['default', 'usage.detail.imageSourceDefault'], ['legacy', 'usage.detail.imageSourceLegacy'],
] as const
const costLabels = {
  textInput: 'usage.detail.textInput', imageInput: 'usage.detail.imageInput',
  textOutput: 'usage.detail.textOutput', imageOutput: 'usage.detail.imageOutput',
  cacheRead: 'usage.overview.cacheRead', cacheCreation: 'usage.overview.cacheCreation',
} as const

export function UsageBillingFacts({ row, text, locale, settings }: UsageFactsProps & { settings?: PublicSettings }) {
  const charge = (value: number | null | undefined, digits: 4 | 8 = 8) => formatUsageCharge(value, row.group, settings, text('subscriptions.unit.points'), digits, locale)
  const mode = billingMode(row)
  const image = isImageUsage(row)
  const imagePrice = image ? usageUnitPrice(row.total_cost, row.image_count) : undefined
  const costs = usageCostBreakdown(row).map(({ kind, cost, pricePerMillion }) => ({
    label: text(costLabels[kind]), value: charge(cost),
    note: pricePerMillion == null ? undefined : text('usage.detail.perMillion', { price: charge(pricePerMillion, 4) }),
  }))
  return <>
    <dl className="usage-detail-charges">
      <div><dt>{text('usage.tables.billedCost')}</dt><dd>{charge(row.actual_cost)}</dd></div>
      <div><dt>{text('usage.tables.standardCost')}</dt><dd>{charge(row.total_cost)}</dd></div>
    </dl>
    <UsageFactList numeric items={[
      { label: text('usage.tables.billingMode'), value: labelFor(billingModes, mode, text) },
      { label: text('usage.tables.billedTo'), value: billingSource(row, text) },
      { label: text('usage.tables.serviceTier'), value: labelFor(serviceTiers, usageServiceTier(row.service_tier), text) },
      { label: text('usage.tables.rateMultiplier'), value: formatUsageMultiplier(row.rate_multiplier, locale) },
      ...(imagePrice != null ? [{ label: text('usage.detail.imageAvgPrice'), value: charge(imagePrice) }] : []),
      ...(!image && mode === 'per_request' ? [{ label: text('usage.detail.perRequestPrice'), value: charge(row.total_cost) }] : []),
      ...(row.long_context_billing_applied ? [{ label: text('usage.tables.longContextPricing'), value: text('usage.tables.yes') }] : []),
    ]} />
    {costs.length > 0 && <div className="usage-detail-breakdown"><h4>{text('usage.detail.costBreakdown')}</h4><UsageFactList numeric items={costs} /></div>}
  </>
}

export function UsageTokenFacts({ row, text, locale }: UsageFactsProps) {
  const { textInput, textOutput, imageInput, imageOutput } = usageTokenCounts(row)
  const count = (value?: number | null) => formatNumber(value, locale)
  return <UsageFactList numeric items={[
    { label: text('usage.overview.totalTokens'), value: <strong>{count(logTokens(row))}</strong> },
    { label: text('usage.detail.textInput'), value: count(textInput) },
    ...(imageInput > 0 ? [{ label: text('usage.detail.imageInput'), value: count(imageInput) }] : []),
    { label: text('usage.detail.textOutput'), value: count(textOutput) },
    ...(imageOutput > 0 ? [{ label: text('usage.detail.imageOutput'), value: count(imageOutput) }] : []),
    { label: text('usage.overview.cacheRead'), value: count(row.cache_read_tokens) },
    { label: text('usage.overview.cacheCreation'), value: count(row.cache_creation_tokens) },
    ...cacheCreationBuckets(row).map(([ttl, tokens]) => ({ label: text('usage.detail.cacheTtl', { ttl }), value: count(tokens) })),
    ...(row.cache_ttl_overridden ? [{ label: text('usage.tables.cacheTtlOverride'), value: text('usage.tables.yes') }] : []),
  ]} />
}

export function usageImageSize(value: string | null | undefined, text: Translate) {
  const size = value?.trim()
  return size?.toLowerCase() === 'mixed' ? text('usage.tables.imageSizeMixed') : size || text('usage.detail.notRecorded')
}

export function hasUsageImages(row: UsageLog) {
  return billingMode(row) === 'image' || (row.image_count ?? 0) > 0 || Boolean(row.image_size?.trim() || row.image_input_size || row.image_output_size || row.image_size_source?.trim() || imageSizeBreakdown(row).length)
}

export function UsageImageFacts({ row, text, locale }: UsageFactsProps) {
  const count = (value?: number | null) => formatNumber(value, locale)
  const sizes = imageSizeBreakdown(row)
  const source = row.image_size_source?.trim().toLowerCase() || (row.image_size?.trim() ? 'legacy' : undefined)
  return <UsageFactList numeric items={[
    { label: text('usage.tables.imageCount'), value: count(row.image_count) },
    { label: text('usage.detail.imageBillingSize'), value: usageImageSize(row.image_size, text) },
    { label: text('usage.detail.imageSizeSource'), value: labelFor(sizeSources, source, text) },
    { label: text('usage.detail.imageInputSize'), value: row.image_input_size?.trim() || '—' },
    { label: text('usage.detail.imageOutputSize'), value: row.image_output_size?.trim() || '—' },
    ...(sizes.length ? [{ label: text('usage.detail.imageSizes'), value: sizes.map(([size, quantity]) => `${size} × ${count(quantity)}`).join(' · ') }] : []),
  ]} />
}
