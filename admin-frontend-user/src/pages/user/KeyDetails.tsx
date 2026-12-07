import { GroupLabel } from '@/components/common/GroupLabel'
import { formatLocale, type Translate } from '@/i18n'
import { Progress } from '@/components/ui/progress'
import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { KeyUsageTotals } from '@/services/api'
import type { ApiKey, KeyGroup } from '@/types'
import { KeyDialog } from './KeyDialog'
import { keyWindows } from './key-management'
import { formatKeyDateTime, formatKeyLimitAmounts, formatKeyMultiplier, formatKeyPeakRate, formatKeyResetCountdown } from './key-format'
import { count } from './shared'
import { formatUsageUsd } from './usage-format'

export function keyStatusName(status: ApiKey['status'], text: Translate) {
  switch (status) {
    case 'active': return text('keys.details.active')
    case 'inactive': case 'disabled': return text('keys.details.inactive')
    case 'quota_exhausted': return text('keys.details.quotaExhausted')
    case 'expired': return text('keys.details.expired')
    default: return status
  }
}

export function KeyStatus({ status }: { status: ApiKey['status'] }) {
  const { text } = usePortalPreferences()
  return <span className={cn('portal-key-status', status === 'active' && 'portal-key-status-active')}><span aria-hidden="true" />{keyStatusName(status, text)}</span>
}

export function GroupAccess({ group, rate, labelled, expanded, singleLine, serverOffset }: {
  group?: KeyGroup
  rate?: number
  labelled?: boolean
  expanded?: boolean
  singleLine?: boolean
  serverOffset?: string | null
}) {
  const { text, locale } = usePortalPreferences()
  if (!group) return <span className="text-muted-foreground">{text('keys.details.noGroup')}</span>
  const numberLocale = formatLocale(locale)
  const standard = group.rate_multiplier
  const effective = rate ?? standard
  const customized = rate != null && standard != null && rate !== standard
  const peak = formatKeyPeakRate(group, serverOffset, numberLocale)
  const subscription = group.subscription_type === 'subscription'
  // Only the group name can shrink in the table; each billing badge stays intact.
  const badgeClass = 'shrink-0 gap-1 whitespace-nowrap rounded border-0 px-1.5 py-0 text-[.65rem] font-semibold leading-4 tabular-nums'
  return <span className={cn('flex min-w-0 items-center gap-x-1.5', singleLine ? 'flex-nowrap whitespace-nowrap' : 'flex-wrap gap-y-0.5')} title={group.description || group.name}>
    <GroupLabel group={group} className={expanded ? 'font-semibold' : undefined} truncate={!expanded}>{group.name}</GroupLabel>
    {subscription && <Badge variant="secondary" className={cn(badgeClass, 'bg-[hsl(var(--brand)/.1)] text-[hsl(var(--brand))]')}>
      {text('keys.details.subscription')}
    </Badge>}
    {(expanded || !subscription) && effective != null && <Badge variant="secondary" className={badgeClass}
      title={customized ? text('keys.details.personalMultiplier') : text('keys.details.standardMultiplier')}>
      {customized && <del className="font-medium text-muted-foreground">{formatKeyMultiplier(standard, numberLocale)}</del>}
      <span>{formatKeyMultiplier(effective, numberLocale)}</span>
    </Badge>}
    {peak && <Badge variant="secondary" className={cn(badgeClass, 'bg-[hsl(var(--chart-amber)/.12)] text-[hsl(var(--chart-amber))]')} title={peak.title}>
      <span>{labelled && `${text('keys.details.peak')} `}{peak.multiplier}{!labelled && <sup> {text('keys.details.peak2')}</sup>}</span>
    </Badge>}
  </span>
}

export function KeyMeter({ label, used, limit, reset, compact, now }: { label: string; used?: number; limit?: number; reset?: string | null; compact?: boolean; now?: number }) {
  const { text, locale } = usePortalPreferences()
  const cap = limit != null && Number.isFinite(limit) && limit > 0 ? limit : undefined
  const current = Math.max(used ?? 0, 0)
  const complete = cap != null && current >= cap
  const countdown = cap != null && now != null ? formatKeyResetCountdown(reset, now) : null
  return <div className={cn('min-w-24 space-y-1 tabular-nums', compact ? 'text-[.7rem]' : 'text-xs')}>
    <div className="portal-key-meter-line flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5"><span className="text-muted-foreground">{label}</span><span className={cn('whitespace-nowrap font-medium', complete && 'text-destructive')}>{cap != null ? formatKeyLimitAmounts(used, cap, compact ? 2 : 4, formatLocale(locale)) : text('keys.details.unlimited')}</span></div>
    {cap != null && <Progress aria-label={label} className="portal-key-meter block h-1.5 w-full" max={cap} value={Math.min(current, cap)} data-complete={complete} />}
    {countdown && <p className="whitespace-nowrap text-muted-foreground" title={formatKeyDateTime(reset, locale)}>{countdown.status === 'due' ? text('keys.details.resetNow') : text('keys.details.resets', { duration: countdown.duration })}</p>}
  </div>
}

export function KeyDetails({ row, group, rate, usage, usageBusy, usageError, now, serverOffset, onSetup, onClose }: { row: ApiKey; group?: KeyGroup; rate?: number; usage?: KeyUsageTotals; usageBusy?: boolean; usageError?: boolean; now: number; serverOffset?: string | null; onSetup: () => void; onClose: () => void }) {
  const { text, locale } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const peak = formatKeyPeakRate(group, serverOffset, numberLocale)
  const cost = (value?: number) => value == null && usageBusy ? text('common.loading') : formatUsageUsd(value, 4, numberLocale)
  return <KeyDialog title={row.name} description={text('keys.details.keyDetailsAndActualCharges')} onClose={onClose}>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm sm:grid-cols-3 [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:text-muted-foreground">
      <div><dt>{text('keys.details.keyId')}</dt><dd className="tabular-nums">{row.id}</dd></div>
      <div><dt>{text('keys.details.status')}</dt><dd><KeyStatus status={row.status} /></dd></div>
      <div><dt>{text('keys.details.concurrency')}</dt><dd className="tabular-nums">{count(row.current_concurrency ?? 0)}</dd></div>
      <div className="col-span-2 sm:col-span-3"><dt>{text('keys.details.accessGroup')}</dt><dd><GroupAccess group={group} rate={rate} serverOffset={serverOffset} labelled /></dd>{peak && <dd className="mt-1 text-xs tabular-nums text-muted-foreground">{text('keys.details.peakHours')} {peak.schedule}</dd>}</div>
      <div><dt>{text('keys.details.lastUsed')}</dt><dd>{formatKeyDateTime(row.last_used_at, locale)}</dd></div>
      <div><dt>{text('keys.details.lastIp')}</dt><dd className="break-all font-mono text-xs">{row.last_used_ip || '—'}</dd></div>
      <div><dt>{text('keys.details.created')}</dt><dd>{formatKeyDateTime(row.created_at, locale)}</dd></div>
      <div><dt>{text('keys.details.expires')}</dt><dd>{row.expires_at ? formatKeyDateTime(row.expires_at, locale) : text('keys.details.neverExpires')}</dd></div>
      <div><dt>{text('keys.details.actualCostToday')}</dt><dd className="tabular-nums">{cost(usage?.today_actual_cost)}</dd></div>
      <div><dt>{text('keys.details.actualCostToDate')}</dt><dd className="tabular-nums">{cost(usage?.total_actual_cost)}</dd></div>
    </dl>
    {usageError && <p className="mt-3 text-xs text-muted-foreground">{text('keys.details.costStatisticsAreTemporarilyUnavailable')}</p>}
    <div className="mt-4 grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2">
      <KeyMeter label={text('keys.details.totalQuota')} used={row.quota_used} limit={row.quota} />
      {keyWindows(row).map((window) => <KeyMeter key={window.name} {...window} label={window.name} now={now} />)}
    </div>
    <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={onClose}>{text('common.close')}</Button><Button onClick={onSetup}>{text('keys.details.setUpClient')}</Button></div>
  </KeyDialog>
}
