import * as Popover from '@radix-ui/react-popover'
import { Archive, ArrowDown, ArrowUp, CornerDownRight, Image, Info, Layers3, Network, SquarePen, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { GroupLabel } from '@/components/common/GroupLabel'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import type { PublicSettings, UsageLog } from '@/types'
import { billingModes, billingSource, labelFor, logTokens, requestLabel, usageRequestKind, type Translate } from './usage-data'
import { formatUsageCacheTokens, formatUsageCharge } from './usage-format'
import { billingMode, cacheCreationBuckets, formatReasoningEffort, isImageUsage, usageGroupName, usageTokenCounts } from './usage-record'
import { hasUsageImages, UsageBillingFacts, UsageImageFacts, UsageTokenFacts, usageImageSize, type UsageFactsProps } from './UsageLogFacts'

// Pointer hover is a preview. Activate the same trigger to pin it, including
// on touch and keyboard. Radix handles placement, outside clicks and Escape.
function UsageCellDetails({ title, value, className, children }: { title: string; value?: string; className?: string; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const mode = useRef<'preview' | 'pinned' | null>(null)
  const focusOnEscape = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function show(next: typeof mode.current) {
    window.clearTimeout(timer.current)
    mode.current = next
    setOpen(next != null)
  }

  return <Popover.Root open={open} onOpenChange={(next) => show(next ? 'pinned' : null)}>
    <Popover.Trigger asChild>
      <Button ref={trigger} variant="ghost" size="sm" className={cn('usage-record-inspect', className)} aria-label={value ? `${value} · ${title}` : title}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse') return
          window.clearTimeout(timer.current)
          if (!mode.current) timer.current = window.setTimeout(() => show('preview'), 160)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return
          window.clearTimeout(timer.current)
          if (mode.current === 'preview') timer.current = window.setTimeout(() => show(null), 150)
        }}
        onClick={(event) => {
          if (mode.current !== 'preview') return
          event.preventDefault()
          show('pinned')
          content.current?.focus({ preventScroll: true })
        }}>
        {value && <span className="usage-record-charge">{value}</span>}
        <Info aria-hidden="true" />
      </Button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={content} side="top" align="start" sideOffset={6} collisionPadding={12} hideWhenDetached aria-labelledby={id}
        className="ui-popover-content portal-popover usage-record-popover"
        onOpenAutoFocus={(event) => { if (mode.current === 'preview') event.preventDefault() }}
        onEscapeKeyDown={() => { focusOnEscape.current = mode.current === 'pinned' }}
        onCloseAutoFocus={(event) => {
          // A click on the hover preview's trigger is seen as outside by Radix.
          // Return focus explicitly on Escape, without stealing it on outside clicks.
          event.preventDefault()
          if (focusOnEscape.current) trigger.current?.focus({ preventScroll: true })
          focusOnEscape.current = false
        }}
        onPointerEnter={() => window.clearTimeout(timer.current)}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse' && mode.current === 'preview') timer.current = window.setTimeout(() => show(null), 150)
        }}>
        <h3 id={id}>{title}</h3>
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

type Tone = 'blue' | 'teal' | 'violet' | 'amber' | 'rose' | 'neutral'

function UsageBadge({ tone, compact = false, wrap = false, title, children }: { tone: Tone; compact?: boolean; wrap?: boolean; title?: string; children: ReactNode }) {
  return <Badge variant="secondary" className="usage-record-badge" data-tone={tone} data-compact={compact || undefined} data-wrap={wrap || undefined} title={title}>{children}</Badge>
}

const effortLevels = ['Low', 'Medium', 'High', 'XHigh', 'Max']
const effortBarHeights = [3, 4.5, 6, 8, 10]

export function UsageModelCell({ row, text, inlineEffort }: { row: UsageLog; text: Translate; inlineEffort: boolean }) {
  const effort = inlineEffort ? formatReasoningEffort(row.reasoning_effort) : '—'
  const level = effortLevels.indexOf(effort) + 1
  const effortLabel = text('usage.tables.reasoningEffort')
  const response = row.response_model !== row.model ? row.response_model : undefined
  const responseLabel = response ? text('usage.tables.response') : ''

  return <div className="usage-record-model">
    {row.model && <span className="usage-record-model-icon"><Layers3 aria-hidden="true" focusable="false" /></span>}
    <div className="usage-record-stack usage-record-model-copy">
      <span className="usage-record-text usage-record-model-name" title={row.model || undefined}>{row.model || '—'}</span>
      {response && <div className="usage-record-model-response usage-record-secondary">
        <CornerDownRight aria-hidden="true" focusable="false" />
        <span className="usage-record-text" title={`${responseLabel}${response}`}>
          <span className="sr-only">{responseLabel}</span>{response}
        </span>
      </div>}
      {effort !== '—' && <Badge variant="secondary" className="usage-record-model-effort" title={`${effortLabel}: ${effort}`}>
        <span className="sr-only">{effortLabel}: </span>
        {level > 0 && <svg className="usage-record-model-effort-signal" viewBox="0 0 16 10" aria-hidden="true" focusable="false" fill="currentColor">
          {effortBarHeights.map((height, index) => <rect key={height} x={index * 3.5} y={10 - height} width={2} height={height} rx={.7} opacity={index < level ? 1 : .25} />)}
        </svg>}
        <span className="usage-record-model-effort-text">{effort}</span>
      </Badge>}
    </div>
  </div>
}

export function UsageGroupCell({ row }: { row: UsageLog }) {
  const name = usageGroupName(row)
  if (!row.group?.name && row.group_id == null) return <span className="text-muted-foreground">{name}</span>

  return <GroupLabel group={row.group} className="usage-record-group">
    <Network aria-hidden="true" focusable="false" />
    <span className="usage-record-text" title={name}>{name}</span>
  </GroupLabel>
}

const requestTones = new Map<string, Tone>([['sync', 'neutral'], ['stream', 'blue'], ['ws_v2', 'violet'], ['live', 'teal'], ['cyber', 'amber']])
const billingTones = new Map<string, Tone>([['token', 'blue'], ['per_request', 'violet'], ['image', 'rose'], ['video', 'amber']])

export function UsageRequestTypeCell({ row, text }: { row: UsageLog; text: Translate }) {
  return <div className="usage-record-tags">
    <UsageBadge tone={requestTones.get(usageRequestKind(row)) ?? 'neutral'}>{requestLabel(row, text)}</UsageBadge>
    {row.native_compaction_v2 && <UsageBadge tone="teal" wrap>{text('usage.tables.nativeCompactionV2')}</UsageBadge>}
  </div>
}

export function UsageBillingModeCell({ row, text, inlineSource }: { row: UsageLog; text: Translate; inlineSource: boolean }) {
  const mode = billingMode(row)
  return <div className="usage-record-stack usage-record-billing">
    <UsageBadge tone={billingTones.get(mode) ?? 'neutral'}>{labelFor(billingModes, mode, text)}</UsageBadge>
    {inlineSource && <span className="usage-record-secondary">{billingSource(row, text)}</span>}
  </div>
}

function UsageMetric({ icon: Icon, label, value, shortLabel, tone, title }: { icon: LucideIcon; label?: string; value: string; shortLabel?: string; tone: Tone; title?: string }) {
  return <span className="usage-record-metric" data-tone={tone} title={title}>
    <Icon size={13} strokeWidth={1.85} aria-hidden="true" />
    {label && <span className="sr-only">{label}: </span>}{shortLabel && <span className="usage-record-secondary" aria-hidden="true">{shortLabel}</span>}
    <span>{value}</span>
  </span>
}

function hasCache(row: UsageLog) {
  return row.cache_read_tokens > 0 || row.cache_creation_tokens > 0 || row.cache_ttl_overridden
}

function UsageCacheCell({ row, text, locale }: UsageFactsProps) {
  if (!hasCache(row)) return '—'
  const read = text('usage.overview.cacheRead')
  const write = text('usage.overview.cacheCreation')
  const override = text('usage.tables.cacheTtlOverride')
  const compact = (value: number) => formatUsageCacheTokens(value, locale)
  const exact = (label: string, value: number) => `${label}: ${formatNumber(value, locale)}`
  const buckets = cacheCreationBuckets(row).filter(([ttl]) => ttl === '1h' || ttl === '12h')
  return <div className="usage-record-metrics usage-record-cache">
    {row.cache_read_tokens > 0 && <UsageMetric icon={Archive} label={read} value={compact(row.cache_read_tokens)} title={exact(read, row.cache_read_tokens)} tone="blue" />}
    {row.cache_creation_tokens > 0 && <UsageMetric icon={SquarePen} label={write} value={compact(row.cache_creation_tokens)} title={exact(write, row.cache_creation_tokens)} tone="amber" />}
    {(buckets.length > 0 || row.cache_ttl_overridden) && <span className="usage-record-cache-flags">
      {buckets.map(([ttl, tokens]) => <UsageBadge key={ttl} tone="amber" compact title={`${write} (${ttl}): ${formatNumber(tokens, locale)}`}>{ttl}</UsageBadge>)}
      {row.cache_ttl_overridden && <UsageBadge tone="rose" compact title={override}><span aria-hidden="true">R</span><span className="sr-only">{override}</span></UsageBadge>}
    </span>}
  </div>
}

export function UsageTokensCell({ row, text, locale, inlineCache }: UsageFactsProps & { inlineCache: boolean }) {
  const facts = { row, text, locale }
  const image = isImageUsage(row)
  const { imageInput, imageOutput } = usageTokenCounts(row)
  const count = (value?: number | null) => formatNumber(value, locale)
  const title = text(image ? 'usage.detail.imageUsage' : 'usage.detail.tokens')
  return <div className="usage-record-data-cell">
    <div className="usage-record-stack usage-record-usage">
      {image ? <div className="usage-record-metrics">
        <UsageMetric icon={Image} tone="violet" value={text(row.image_count === 1 ? 'usage.tables.imageQuantityOne' : 'usage.tables.imageQuantity', { count: count(row.image_count) })} />
        <span className="usage-record-secondary">{usageImageSize(row.image_size, text)}</span>
      </div> : <>
        <div className="usage-record-metrics usage-record-io">
          <UsageMetric icon={ArrowDown} label={text('usage.overview.input')} value={count(row.input_tokens)} tone="teal" />
          <UsageMetric icon={ArrowUp} label={text('usage.overview.output')} value={count(row.output_tokens)} tone="violet" />
        </div>
        {inlineCache && hasCache(row) && <UsageCacheCell {...facts} />}
        {(imageInput > 0 || imageOutput > 0) && <div className="usage-record-metrics usage-record-image-tokens">
          {imageInput > 0 && <UsageMetric icon={Image} label={text('usage.detail.imageInput')} shortLabel={text('usage.tables.in')} value={count(imageInput)} tone="violet" />}
          {imageOutput > 0 && <UsageMetric icon={Image} label={text('usage.detail.imageOutput')} shortLabel={text('usage.tables.out')} value={count(imageOutput)} tone="rose" />}
        </div>}
      </>}
    </div>
    <UsageCellDetails title={title}>
      {image ? <UsageImageFacts {...facts} /> : <UsageTokenFacts {...facts} />}
      {(image ? logTokens(row) > 0 : hasUsageImages(row)) && <div className="usage-detail-breakdown">
        <h4>{text(image ? 'usage.detail.tokens' : 'usage.detail.imageUsage')}</h4>
        {image ? <UsageTokenFacts {...facts} /> : <UsageImageFacts {...facts} />}
      </div>}
    </UsageCellDetails>
  </div>
}

export function UsageChargeCell({ row, text, locale, settings }: UsageFactsProps & { settings?: PublicSettings }) {
  const charge = formatUsageCharge(row.actual_cost, row.group, settings, text('subscriptions.unit.points'), 6, locale)
  return <div className="usage-record-stack usage-record-cost">
    <UsageCellDetails title={text('usage.detail.billing')} value={charge} className="usage-record-cost-trigger">
      <UsageBillingFacts row={row} text={text} locale={locale} settings={settings} />
    </UsageCellDetails>
    {row.long_context_billing_applied && <UsageBadge tone="amber" compact title={text('usage.tables.longContextPricing')}>{text('usage.tables.longContextShort')}</UsageBadge>}
  </div>
}
