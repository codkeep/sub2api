import { GroupLabel } from '@/components/common/GroupLabel'
import { SubscriptionQuotaPanel } from '@/components/common/SubscriptionQuotaPanel'
import * as Popover from '@radix-ui/react-popover'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatNumber } from '@/lib/number-format'
import { Link } from 'react-router-dom'
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Infinity as InfinityIcon, Info, Layers, RefreshCw } from 'lucide-react'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { configuredSubscriptionAllowances, subscriptionAllowanceLabels } from '@/lib/subscription-allowances'
import { api, type SubscriptionProgressEntry } from '@/services/api'
import { usePanelQuery, usePublicSettingsQuery, useSubscriptionProgressQuery } from '@/services/query-hooks'
import type { PublicSettings, UserSubscription } from '@/types'
import { dateTime, QueryResult } from './shared'
import { quotaAmount } from '@/lib/subscription-units'
import '@/styles/subscriptions.css'

const day = 86_400_000
const time = (value?: string | null) => value ? Date.parse(value) : NaN
const isActive = (sub: UserSubscription, now: number) => {
  const expires = time(sub.expires_at)
  return sub.status === 'active' && (!Number.isFinite(expires) || expires > now)
}

function SubscriptionOverview({ total, active, expiry, now, action }: { total: number; active: number; expiry: number; now: number; action: ReactNode }) {
  const { locale, text } = usePortalPreferences()
  const format = formatLocale(locale)
  const next = Number.isFinite(expiry) ? new Date(expiry).toISOString() : undefined
  const days = Math.ceil((expiry - now) / day)
  return <section className="subscription-overview" aria-labelledby="subscription-overview-heading">
    <svg className="subscription-orbit" viewBox="0 0 640 240" preserveAspectRatio="xMaxYMid slice" fill="none" aria-hidden="true" focusable="false">
      <g transform="translate(494 101) rotate(-27)" stroke="currentColor">
        {Array.from({ length: 11 }, (_, ring) => <ellipse key={ring} cx={ring * 4} cy={ring * 5} rx={62 + ring * 16} ry={33 + ring * 9} opacity={.64 - ring * .038} />)}
        <circle cx="-62" r="2.5" fill="currentColor" />
        <circle cx="108" cy="-56" r="2.5" fill="currentColor" />
      </g>
    </svg>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="subscription-overview-heading"><Layers aria-hidden="true" />{text('subscriptions.subscriptionOverview')}</h2>
      {action}
    </div>
    <dl className="subscription-metrics">
      <div><dt>{text('subscriptions.totalSubscriptions')}</dt><dd>{formatNumber(total, format)}</dd></div>
      <div><dt><span className="subscription-live-dot" aria-hidden="true" />{text('subscriptions.activePlans')}</dt><dd>{formatNumber(active, format)}</dd></div>
      <div><dt>{text('subscriptions.nextExpiration')}</dt><dd>{next ? <time dateTime={next} title={dateTime(next)}>{formatNumber(days, format)} <span>{text(days === 1 ? 'subscriptions.expiryDayOne' : 'subscriptions.expiryDayOther')}</span></time> : '—'}</dd></div>
    </dl>
  </section>
}

function SubscriptionCard({ sub, progress, settings, now }: { sub: UserSubscription; progress?: SubscriptionProgressEntry['progress']; settings?: PublicSettings; now: number }) {
  const { text, locale } = usePortalPreferences()
  const group = sub.group
  const expires = time(sub.expires_at)
  const finiteExpiry = Number.isFinite(expires)
  const active = isActive(sub, now)
  const urgent = active && finiteExpiry && expires - now <= 3 * day
  const peak = group?.peak_rate_enabled && group.peak_start && group.peak_end
  const title = group?.name?.trim() || sub.group_name?.trim() || text('subscriptions.group', { id: sub.group_id })
  const status = sub.status === 'active' && !active ? 'expired' : sub.status
  const format = formatLocale(locale)
  const daysLeft = Math.ceil((expires - now) / day)
  const statusLabel = active
    ? finiteExpiry ? text(daysLeft === 1 ? 'subscriptions.daysLeftOne' : 'subscriptions.daysLeftOther', { days: formatNumber(daysLeft, format) }) : text('subscriptions.noExpiration')
    : status === 'suspended' ? text('subscriptions.suspended') : status === 'expired' ? text('subscriptions.expired') : status || '—'
  const asPercent = group?.subscription_usage_display === 'percentage'
  const expiryLabel = finiteExpiry ? new Intl.DateTimeFormat(format, { dateStyle: 'medium', timeStyle: 'short' }).format(expires) : undefined
  const detailsId = `subscription-details-${sub.id}`
  const unitAmount = (value: number) => quotaAmount(value, group, settings, locale)
  const quotas = configuredSubscriptionAllowances(sub)

  return <article className="subscription-pass" data-active={active} aria-labelledby={`subscription-${sub.id}`}>
    <header className="subscription-pass-header">
      <div className="subscription-pass-kicker">
        {group?.platform && <GroupLabel group={{ platform: group.platform, subscription_type: 'subscription' }} variant="text" className="subscription-pass-platform">{group.platform}</GroupLabel>}
        <div className="subscription-pass-meta">
          <span className="subscription-pass-status">{statusLabel}</span>
          <Popover.Root>
            <Popover.Trigger asChild><Button className="subscription-pass-info" variant="ghost" size="icon" aria-label={text('subscriptions.planDetailsFor', { title })} title={text('subscriptions.planDetails')}><Info aria-hidden="true" /></Button></Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="ui-popover-content portal-popover subscription-detail" align="end" sideOffset={8} collisionPadding={12} aria-labelledby={detailsId}>
                <h4 id={detailsId}>{text('subscriptions.planDetails')}</h4>
                {!!group?.description?.trim() && <p className="subscription-detail-description">{group.description.trim()}</p>}
                <dl className="subscription-detail-rates">
                  <div><dt>{text('subscriptions.rate')}</dt><dd>{formatMultiplier(group?.rate_multiplier ?? 1, format)}</dd></div>
                  {peak && <div><dt>{text('subscriptions.peak')}</dt><dd>{group.peak_start}–{group.peak_end} · {formatMultiplier(group.peak_rate_multiplier ?? 1, format)}{settings?.server_utc_offset ? ` (UTC${settings.server_utc_offset})` : ''}</dd></div>}
                </dl>
                {!asPercent && quotas.length > 0 && <table className="subscription-detail-quotas">
                  <thead><tr><th scope="col">{text('subscriptions.planAllowances')}</th><th scope="col">{text('subscriptions.used3')}</th><th scope="col">{text('subscriptions.totalAllowance')}</th></tr></thead>
                  <tbody>{quotas.map(({ period, used, limit }) => <tr key={period}><th scope="row">{text(subscriptionAllowanceLabels[period])}</th><td>{unitAmount(used)}</td><td>{unitAmount(limit)}</td></tr>)}</tbody>
                </table>}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
      <h3 id={`subscription-${sub.id}`} className="subscription-pass-title">{title}</h3>
    </header>
    <div className="subscription-pass-body">
      {quotas.length > 0 ? <SubscriptionQuotaPanel subscription={sub} allowances={quotas} progress={progress} settings={settings} now={now} />
        : <div className="subscription-unlimited"><InfinityIcon aria-hidden="true" /><strong title={text('subscriptions.noDailyWeeklyOrMonthlyLimits')}>{text('subscriptions.unlimitedAllowance')}</strong></div>}
    </div>
    <footer className="subscription-pass-footer">
      <dl className="subscription-validity">
        <dt>{text('subscriptions.expiration')}</dt>
        <dd data-urgent={urgent || undefined}>{expiryLabel ? <time dateTime={sub.expires_at ?? undefined} title={dateTime(sub.expires_at)}>{expiryLabel}</time> : text('subscriptions.noExpiration')}</dd>
      </dl>
      {active && settings?.payment_enabled && <Button asChild variant="ghost" size="sm" className="subscription-pass-renew"><Link to={`/purchase/add-funds?tab=subscription&group=${sub.group_id}`} aria-label={text('subscriptions.seeRenewalPlansFor', { title })}>{text('purchase.subscription.renewalPlans')}<ArrowRight aria-hidden="true" /></Link></Button>}
    </footer>
  </article>
}

export function SubscriptionsPage() {
  const { text } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  const enabled = settings.data?.subscription_enabled !== false
  const subscriptions = usePanelQuery('subscriptions', ['list'], api.subscriptions, { enabled })
  // The list contains the normalized current usage. Only fetch authoritative
  // reset timestamps for initialized active windows, and match the window start
  // before showing them so raw historical data cannot overwrite current usage.
  const wantsProgress = enabled && subscriptions.data?.some((sub) => sub.status === 'active' && configuredSubscriptionAllowances(sub).some(({ period }) => sub[`${period}_window_start`])) === true
  const progress = useSubscriptionProgressQuery(wantsProgress)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!enabled || !subscriptions.data?.length) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [enabled, subscriptions.data])
  const refresh = { isFetching: subscriptions.isFetching || (wantsProgress && progress.isFetching), refetch: () => { setNow(Date.now()); void subscriptions.refetch(); if (wantsProgress) void progress.refetch() } }
  const refreshButton = <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={text('common.refresh')} title={text('common.refresh')} disabled={refresh.isFetching} onClick={refresh.refetch}>
    <RefreshCw aria-hidden="true" className={refresh.isFetching ? 'motion-safe:animate-spin' : undefined} />
  </Button>
  return <WorkspacePage title={text('subscriptions.mySubscriptions')} className="subscription-page">
    {!enabled ? <PageState empty={text('subscriptions.subscriptionsAreDisabledForThisSite')} /> : <QueryResult query={subscriptions}>{(items) => {
      const visible = items.filter(({ status }) => status !== 'expired')
      const active = visible.filter((sub) => isActive(sub, now))
      const nextExpiry = active.reduce((next, sub) => {
        const expires = time(sub.expires_at)
        return Number.isFinite(expires) ? Math.min(next, expires) : next
      }, Infinity)
      const byId = new Map(progress.data?.map(({ subscription, progress: windows }) => [subscription.id, windows]))
      return <>
        {visible.length > 0 && <>
          <SubscriptionOverview total={visible.length} active={active.length} expiry={nextExpiry} now={now} action={refreshButton} />
          <section className="subscription-plans" aria-labelledby="subscription-plans-heading">
            <h2 id="subscription-plans-heading">{text('subscriptions.yourPlans')}</h2>
            <div className="subscription-pass-grid">{visible.map((sub) => <SubscriptionCard key={sub.id} sub={sub} progress={byId.get(sub.id)} settings={settings.data} now={now} />)}</div>
          </section>
        </>}
        {visible.length === 0 && <PageState title={text('subscriptions.noSubscriptions')} description={text('subscriptions.planExpirationAndUsageAppearHere')} action={<div className="flex flex-wrap items-center justify-center gap-2">
          {settings.data?.payment_enabled && <Button asChild><Link to="/purchase/add-funds?tab=subscription">{text('subscriptions.explorePlans')}</Link></Button>}
          {refreshButton}
        </div>} />}
      </>
    }}</QueryResult>}
  </WorkspacePage>
}
export default SubscriptionsPage
