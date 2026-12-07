import { usePortalPreferences } from '@/components/layout/portal'
import { Progress } from '@/components/ui/progress'
import { formatLocale, type Translate } from '@/i18n'
import { subscriptionAllowanceLabels, subscriptionAllowanceReset, type SubscriptionAllowance } from '@/lib/subscription-allowances'
import { quotaAmountPair } from '@/lib/subscription-units'
import type { SubscriptionProgressEntry } from '@/services/api'
import type { PublicSettings, UserSubscription } from '@/types'
import '@/styles/subscription-allowances.css'

function duration(value: number, now: number, text: Translate) {
  const minutes = Math.max(1, Math.ceil((value - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  const rest = minutes % 60
  return days ? text('subscriptions.dH', { days, hours }) : hours ? text('subscriptions.hM', { hours, minutes: rest }) : text('subscriptions.m', { minutes: rest })
}

export function SubscriptionQuotaPanel({ subscription, allowances, progress, settings, now, showHeading = true }: {
  subscription: UserSubscription
  allowances: readonly SubscriptionAllowance[]
  progress?: SubscriptionProgressEntry['progress']
  settings?: PublicSettings
  now: number
  showHeading?: boolean
}) {
  const { text, locale } = usePortalPreferences()
  const group = subscription.group
  const format = formatLocale(locale)
  const percentage = group?.subscription_usage_display === 'percentage'
    ? new Intl.NumberFormat(format, { style: 'percent', maximumFractionDigits: 1 })
    : undefined

  return <>
    {showHeading && <h4 className="subscription-allowances-heading">{text('subscriptions.usedAndRemaining')}</h4>}
    <ul className="subscription-quotas">
      {allowances.map(({ period, limit, used, fraction }) => {
        const label = text(subscriptionAllowanceLabels[period])
        const remaining = Math.max(0, limit - used)
        const usage = percentage
          ? { used: percentage.format(fraction), reference: percentage.format(remaining / limit), unit: null }
          : quotaAmountPair(used, remaining, group, settings, locale)
        const withUnit = (value: string) => usage.unit ? `${value} ${usage.unit}` : value
        const reset = subscriptionAllowanceReset(subscription, period, progress?.[period], now)
        const date = reset?.kind === 'scheduled' ? new Date(reset.at) : undefined
        return <li className="subscription-quota" key={period}>
          <div className="subscription-quota-cycle">
            <span className="subscription-quota-period">{label}</span>
            <span className="subscription-quota-note">
              {date ? <time dateTime={date.toISOString()} title={date.toLocaleString(format)}>{text('subscriptions.resetsIn', { duration: duration(date.getTime(), now, text) })}</time>
                : reset?.kind === 'notStarted' ? text('subscriptions.cycleNotStarted') : null}
            </span>
          </div>
          <strong className="subscription-quota-value">
            <span className="subscription-quota-used">{usage.used}</span>
            <span className="subscription-quota-divider">{' / '}</span>{usage.reference}
            {usage.unit && <> <span className="subscription-quota-unit">{usage.unit}</span></>}
          </strong>
          <Progress aria-label={label} className="subscription-meter" value={Math.min(fraction, 1) * 100}
            aria-valuetext={text('subscriptions.quotaUsageValues', { used: withUnit(usage.used), remaining: withUnit(usage.reference) })} />
        </li>
      })}
    </ul>
  </>
}
