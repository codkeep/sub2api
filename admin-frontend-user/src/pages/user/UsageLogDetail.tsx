import { GroupLabel } from '@/components/common/GroupLabel'
import { PortalDialog } from '@/components/common/PortalDialog'
import type { PublicSettings } from '@/types'
import { logTokens, requestLabel } from './usage-data'
import { formatOutputRate, formatRequestDuration } from './usage-format'
import { billingMode, formatReasoningEffort, usageGroupName, usageKeyName, usageOutputRate } from './usage-record'
import { hasUsageImages, UsageBillingFacts, UsageDetailSection, UsageFactList, UsageImageFacts, UsageTokenFacts, type UsageFactsProps } from './UsageLogFacts'

export function UsageLogDetail({ row, text, locale, settings, onClose }: UsageFactsProps & { settings?: PublicSettings; onClose: () => void }) {
  const facts = { row, text, locale }
  const created = new Date(row.created_at)
  return <PortalDialog title={text('usage.tables.requestDetails')} className="portal-usage-detail" onClose={onClose}>
    <div className="usage-detail-layout">
      <div className="usage-detail-column">
        <UsageDetailSection title={text('usage.detail.request')}>
          <UsageFactList items={[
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
        </UsageDetailSection>
        <UsageDetailSection title={text('usage.tables.latency')}>
          <UsageFactList numeric items={[
            { label: text('usage.tables.firstToken'), value: formatRequestDuration(row.first_token_ms, locale) },
            { label: text('usage.tables.totalDuration'), value: formatRequestDuration(row.duration_ms, locale) },
            { label: text('usage.detail.outputRate'), value: formatOutputRate(usageOutputRate(row), locale) },
          ]} />
        </UsageDetailSection>
        {hasUsageImages(row) && <UsageDetailSection title={text('usage.detail.imageUsage')}><UsageImageFacts {...facts} /></UsageDetailSection>}
      </div>
      <div className="usage-detail-column">
        <UsageDetailSection title={text('usage.detail.billing')}><UsageBillingFacts {...facts} settings={settings} /></UsageDetailSection>
        {(billingMode(row) === 'token' || logTokens(row) > 0 || row.cache_ttl_overridden) && <UsageDetailSection title={text('usage.detail.tokens')}><UsageTokenFacts {...facts} /></UsageDetailSection>}
      </div>
    </div>
  </PortalDialog>
}
