import { GroupLabel } from '@/components/common/GroupLabel'
import { SubscriptionQuotaPanel } from '@/components/common/SubscriptionQuotaPanel'
import * as Popover from '@radix-ui/react-popover'
import { ArrowRight, ChevronDown, Infinity as InfinityIcon, RefreshCw } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { formatLocale, type Translate } from '@/i18n'
import { formatNumber } from '@/lib/number-format'
import { useActiveSubscriptionsQuery, useSubscriptionProgressQuery } from '@/services/query-hooks'
import type { PublicSettings } from '@/types'
import { quotaTone, subscriptionExpiry, subscriptionPreviewRows } from './header-subscription-details'
import { usePortalPreferences } from './portal'

function expiryLabel(expiry: ReturnType<typeof subscriptionExpiry>, text: Translate, locale: string) {
  if (!expiry) return text('header.expirationUnknown')
  if (expiry.relation === 'expired') return text('subscriptions.expired')
  if (expiry.relation === 'today') return text('subscriptions.expiresToday')
  if (expiry.relation === 'tomorrow') return text('header.expiresTomorrow')
  return text(expiry.days === 1 ? 'subscriptions.daysLeftOne' : 'subscriptions.daysLeftOther', { days: formatNumber(expiry.days, locale) })
}

export default function HeaderSubscriptions({ settings }: { settings?: PublicSettings }) {
  const titleId = useId()
  const { locale, text } = usePortalPreferences()
  const { data, isError, isFetching, refetch } = useActiveSubscriptionsQuery()
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now)
  const rows = useMemo(() => subscriptionPreviewRows(data ?? []), [data])
  // Fetch authoritative reset times only for an open popover with started quota windows.
  const wantsProgress = open && rows.some(({ subscription, meters }) => meters.some(({ period }) => subscription[`${period}_window_start`]))
  const progress = useSubscriptionProgressQuery(wantsProgress)
  const progressById = useMemo(() => new Map(progress.data?.map(({ subscription, progress }) => [subscription.id, progress])), [progress.data])
  const isRefreshing = isFetching || (wantsProgress && progress.isFetching)
  const format = formatLocale(locale)
  const count = formatNumber(rows.length, format)
  const status = rows.length
    ? text(rows.length === 1 ? 'header.activePlan' : 'header.activePlans', { count })
    : data && !isError ? text('header.noActivePlans')
      : isError ? text('header.subscriptionsUnavailable') : text('common.loading')

  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [open])

  const refreshLabel = text('header.refreshSubscriptions')
  const refresh = () => {
    if (isRefreshing) return
    setNow(Date.now())
    void refetch({ cancelRefetch: false })
    if (wantsProgress) void progress.refetch({ cancelRefetch: false })
  }

  return <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) setNow(Date.now()) }}>
    <Popover.Trigger asChild>
      <Button variant="ghost" className="portal-topbar-subscriptions" aria-label={text('header.subscriptionTrigger', { status })}>
        {/* <CreditCard className="portal-topbar-plan-icon" aria-hidden="true" /> */}
        <span className="portal-topbar-plan-label">{text('subscriptions.mySubscriptions')}</span>
        {rows.length > 0 && <>
          <span className="portal-topbar-plan-count" aria-hidden="true">{count}</span>
          <span className="portal-topbar-plan-signals" aria-hidden="true">
            {rows.slice(0, 3).map(({ subscription, highestUsage }) => <span className="portal-topbar-plan-dot" key={subscription.id} data-tone={quotaTone(highestUsage)} />)}
          </span>
        </>}
        <ChevronDown className="portal-topbar-action-chevron" aria-hidden="true" />
      </Button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="ui-popover-content portal-topbar-plan-popover" align="end" sideOffset={12} collisionPadding={12} aria-labelledby={titleId}>
        <div className="portal-topbar-plan-heading">
          <h2 id={titleId}>{text('subscriptions.mySubscriptions')}</h2>
          <div className="portal-topbar-plan-heading-meta">
            <span role="status">{status}</span>
            <Button variant="ghost" size="icon" className="portal-topbar-plan-refresh" aria-label={refreshLabel}
              title={refreshLabel} aria-disabled={isRefreshing} aria-busy={isRefreshing} onClick={refresh}>
              <RefreshCw className={isRefreshing ? 'motion-safe:animate-spin' : undefined} aria-hidden="true" />
            </Button>
          </div>
        </div>
        {rows.length > 0 && <ul className="portal-topbar-plan-list" aria-label={text('header.subscriptionTrigger', { status })}>
          {rows.map(({ subscription, meters }) => {
            const group = subscription.group
            const name = group?.name?.trim() || subscription.group_name?.trim() || text('subscriptions.group', { id: subscription.group_id })
            const expiry = subscription.expires_at ? subscriptionExpiry(subscription.expires_at, now) : null
            return <li key={subscription.id}>
              <div className="portal-topbar-plan-identity">
                <div className="min-w-0">
                  <GroupLabel group={{ platform: group?.platform, subscription_type: 'subscription' }} variant="text" className="portal-topbar-plan-platform">{group?.platform || 'API'}</GroupLabel>
                  <h3>{name}</h3>
                </div>
                {subscription.expires_at && <time className="portal-topbar-plan-expiry" dateTime={expiry ? subscription.expires_at : undefined}
                  title={expiry ? new Date(subscription.expires_at).toLocaleString(format) : undefined}
                  data-tone={expiry ? expiry.days <= 3 ? 'critical' : expiry.days <= 7 ? 'warning' : 'neutral' : 'neutral'}>
                  {expiryLabel(expiry, text, format)}
                </time>}
              </div>
              {meters.length ? <div className="portal-topbar-plan-allowances">
                <SubscriptionQuotaPanel subscription={subscription} allowances={meters} progress={progressById.get(subscription.id)} settings={settings} now={now} showHeading={false} />
              </div> : <div className="portal-topbar-plan-unlimited"><InfinityIcon aria-hidden="true" />{text('subscriptions.unlimitedAllowance')}</div>}
            </li>
          })}
        </ul>}
        {isError && <div className="portal-topbar-plan-error">
          <p className="text-xs text-muted-foreground" role="status">{text(rows.length ? 'header.subscriptionRefreshFailed' : 'header.subscriptionLoadFailed')}</p>
          <Button size="sm" variant="secondary" disabled={isRefreshing} onClick={refresh}>
            {text(isRefreshing ? 'common.loading' : 'common.retry')}
          </Button>
        </div>}
        <Popover.Close asChild>
          <Button asChild variant="ghost" className="portal-topbar-plan-footer">
            <Link to="/subscriptions">{text('header.viewSubscriptions')}<ArrowRight aria-hidden="true" /></Link>
          </Button>
        </Popover.Close>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
