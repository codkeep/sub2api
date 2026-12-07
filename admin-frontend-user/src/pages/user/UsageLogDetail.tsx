import type { ReactNode } from 'react'
import { GroupLabel } from '@/components/common/GroupLabel'
import { PortalDialog } from '@/components/common/PortalDialog'
import { formatNumber } from '@/lib/number-format'
import type { PublicSettings, UsageLog } from '@/types'
import { billingModes, billingSource, labelFor, logTokens, requestLabel, type Translate } from './usage-data'
import { formatOutputRate, formatRequestDuration, formatUsageCharge, formatUsageMultiplier } from './usage-format'
import { billingMode, cacheCreationBuckets, formatReasoningEffort, imageSizeBreakdown, isImageUsage, textTokenCount, usageGroupName, usageKeyName, usageOutputRate, usageServiceTier, usageUnitPrice } from './usage-record'

type Field = { label: string; value: ReactNode; note?: ReactNode }

function Fields({ items, numeric = false }: { items: Field[]; numeric?: boolean }) {
  return <dl className="usage-detail-fields" data-numeric={numeric || undefined}>
    {items.map(({ label, value, note }) => <div key={label}>
      <dt>{label}</dt><dd>{value}{note && <div className="usage-detail-note">{note}</div>}</dd>
    </div>)}
  </dl>
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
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

export function UsageLogDetail({ row, text, locale, settings, onClose }: { row: UsageLog; text: Translate; locale: string; settings?: PublicSettings; onClose: () => void }) {
  const count = (value?: number | null) => formatNumber(value, locale)
  const charge = (value: number | null | undefined, digits: 4 | 8 = 8) => formatUsageCharge(value, row.group, settings, text('subscriptions.unit.points'), digits, locale)
  const mode = billingMode(row)
  const rate = usageOutputRate(row)
  const created = new Date(row.created_at)
  const imageSizes = imageSizeBreakdown(row)
  const billingSize = row.image_size?.trim()
  const sizeSource = row.image_size_source?.trim().toLowerCase()
  const showImages = mode === 'image' || (row.image_count ?? 0) > 0 || Boolean(billingSize || row.image_input_size || row.image_output_size || sizeSource || imageSizes.length)
  const imagePrice = isImageUsage(row) ? usageUnitPrice(row.total_cost, row.image_count) : undefined
  const imageInput = row.image_input_tokens ?? 0
  const imageOutput = row.image_output_tokens ?? 0
  const input = textTokenCount(row.input_tokens, imageInput)
  const output = textTokenCount(row.output_tokens, imageOutput)
  const buckets = cacheCreationBuckets(row)
  const total = logTokens(row)

  // These are the standard user-facing cost components, before the multiplier.
  // Input/output costs already exclude the separate image components.
  const components = [
    [text('usage.detail.textInput'), row.input_cost, input],
    [text('usage.detail.imageInput'), row.image_input_cost, imageInput],
    [text('usage.detail.textOutput'), row.output_cost, output],
    [text('usage.detail.imageOutput'), row.image_output_cost, imageOutput],
    [text('usage.overview.cacheRead'), row.cache_read_cost, row.cache_read_tokens],
    [text('usage.overview.cacheCreation'), row.cache_creation_cost, row.cache_creation_tokens],
  ] as const
  const costs = components.flatMap(([label, cost, quantity]): Field[] => {
    if (cost == null || !Number.isFinite(cost) || (cost === 0 && (mode !== 'token' || quantity <= 0))) return []
    const price = mode === 'token' ? usageUnitPrice(cost, quantity, 1_000_000) : undefined
    return [{ label, value: charge(cost), note: price == null ? undefined : text('usage.detail.perMillion', { price: charge(price, 4) }) }]
  })

  return <PortalDialog title={text('usage.tables.requestDetails')} className="portal-usage-detail" onClose={onClose}>
    <div className="usage-detail-layout">
      <div className="usage-detail-column">
        <DetailSection title={text('usage.detail.request')}>
          <Fields items={[
            { label: text('usage.tables.time'), value: Number.isFinite(created.valueOf()) ? <time dateTime={row.created_at}>{created.toLocaleString(locale)}</time> : '—' },
            { label: text('usage.tables.apiKey'), value: usageKeyName(row) },
            { label: text('usage.tables.requestedModel'), value: row.model || '—' },
            ...(row.response_model && row.response_model !== row.model ? [{ label: text('usage.tables.responseModel'), value: row.response_model }] : []),
            { label: text('usage.tables.reasoningEffort'), value: formatReasoningEffort(row.reasoning_effort) },
            { label: text('usage.tables.group'), value: <GroupLabel group={row.group} variant="text" className="p-0 font-medium">{usageGroupName(row)}</GroupLabel> },
            { label: text('usage.tables.requestType'), value: requestLabel(row, text), note: row.native_compaction_v2 ? text('usage.tables.nativeCompactionV2') : undefined },
            { label: text('usage.tables.endpoint'), value: <code>{row.inbound_endpoint || '—'}</code> },
            { label: 'IP', value: <code>{row.ip_address || '—'}</code> },
            { label: 'User Agent', value: row.user_agent || '—' },
          ]} />
        </DetailSection>
        <DetailSection title={text('usage.tables.latency')}>
          <Fields numeric items={[
            { label: text('usage.tables.firstToken'), value: formatRequestDuration(row.first_token_ms, locale) },
            { label: text('usage.tables.totalDuration'), value: formatRequestDuration(row.duration_ms, locale) },
            ...(rate != null ? [{ label: text('usage.detail.outputRate'), value: formatOutputRate(rate, locale) }] : []),
          ]} />
        </DetailSection>
        {showImages && <DetailSection title={text('usage.detail.imageUsage')}>
          <Fields items={[
            { label: text('usage.tables.imageCount'), value: count(row.image_count) },
            { label: text('usage.detail.imageBillingSize'), value: billingSize?.toLowerCase() === 'mixed' ? text('usage.tables.imageSizeMixed') : billingSize || text('usage.detail.notRecorded') },
            { label: text('usage.detail.imageSizeSource'), value: labelFor(sizeSources, sizeSource || (billingSize ? 'legacy' : undefined), text) },
            { label: text('usage.detail.imageInputSize'), value: row.image_input_size?.trim() || '—' },
            { label: text('usage.detail.imageOutputSize'), value: row.image_output_size?.trim() || '—' },
            ...(imageSizes.length ? [{ label: text('usage.detail.imageSizes'), value: imageSizes.map(([size, quantity]) => `${size} × ${count(quantity)}`).join(' · ') }] : []),
            ...(imagePrice == null ? [] : [{ label: text('usage.detail.imageAvgPrice'), value: charge(imagePrice) }]),
          ]} />
        </DetailSection>}
      </div>
      <div className="usage-detail-column">
        <DetailSection title={text('usage.detail.billing')}>
          <dl className="usage-detail-charges">
            <div><dt>{text('usage.tables.billedCost')}</dt><dd>{charge(row.actual_cost)}</dd></div>
            <div><dt>{text('usage.tables.standardCost')}</dt><dd>{charge(row.total_cost)}</dd></div>
          </dl>
          <Fields numeric items={[
            { label: text('usage.tables.billingMode'), value: labelFor(billingModes, mode, text) },
            { label: text('usage.tables.billedTo'), value: billingSource(row, text) },
            { label: text('usage.tables.rateMultiplier'), value: formatUsageMultiplier(row.rate_multiplier, locale) },
            { label: text('usage.tables.serviceTier'), value: labelFor(serviceTiers, usageServiceTier(row.service_tier), text) },
            ...(row.long_context_billing_applied ? [{ label: text('usage.tables.longContextPricing'), value: text('usage.tables.yes') }] : []),
          ]} />
          {costs.length > 0 && <div className="usage-detail-breakdown"><h4>{text('usage.detail.costBreakdown')}</h4><Fields numeric items={costs} /></div>}
        </DetailSection>
        {(mode === 'token' || total > 0 || row.cache_ttl_overridden) && <DetailSection title={text('usage.detail.tokens')}>
          <Fields numeric items={[
            { label: text('usage.overview.totalTokens'), value: <strong>{count(total)}</strong> },
            { label: text('usage.detail.textInput'), value: count(input) },
            ...(imageInput > 0 ? [{ label: text('usage.detail.imageInput'), value: count(imageInput) }] : []),
            { label: text('usage.detail.textOutput'), value: count(output) },
            ...(imageOutput > 0 ? [{ label: text('usage.detail.imageOutput'), value: count(imageOutput) }] : []),
            { label: text('usage.overview.cacheRead'), value: count(row.cache_read_tokens) },
            { label: text('usage.overview.cacheCreation'), value: count(row.cache_creation_tokens), note: buckets.length > 0 && buckets.map(([ttl, tokens]) => `${ttl}: ${count(tokens)}`).join(' · ') },
            ...(row.cache_ttl_overridden ? [{ label: text('usage.tables.cacheTtlOverride'), value: text('usage.tables.yes') }] : []),
          ]} />
        </DetailSection>}
      </div>
    </div>
  </PortalDialog>
}
