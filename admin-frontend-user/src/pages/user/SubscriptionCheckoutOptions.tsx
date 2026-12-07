import { GroupLabel } from '@/components/common/GroupLabel'
import { ArrowRight, ChartNoAxesCombined, Check, LayoutGrid, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatNumber } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import type { PublicSettings, SubscriptionPlan } from '@/types'
import { paymentAmount } from './payment-flow'
import { quotaAmount } from '@/lib/subscription-units'

const guide = [
  { Icon: LayoutGrid, title: 'purchase.subscription.guideChoose', description: 'purchase.subscription.guideChooseDescription' },
  { Icon: ChartNoAxesCombined, title: 'purchase.subscription.guideQuota', description: 'purchase.subscription.guideQuotaDescription' },
  { Icon: RefreshCw, title: 'purchase.subscription.guideRenew', description: 'purchase.subscription.guideRenewDescription' },
] as const

export function SubscriptionCheckoutOptions({ plans, activeGroups, settings, onSelect }: {
  plans: SubscriptionPlan[]; activeGroups: ReadonlySet<number>; settings?: PublicSettings; onSelect: (id: number) => void
}) {
  return <div className={plans.length > 1 ? 'portal-subscription-plans' : 'grid'}>
    {plans.map((plan) => <SubscriptionPlanCard key={plan.id} plan={plan} active={activeGroups.has(Number(plan.group_id))} settings={settings} onSelect={() => onSelect(plan.id)} />)}
  </div>
}

export function SubscriptionGuide() {
  const { text } = usePortalPreferences()
  return <aside className="portal-billing-card space-y-4">
    <h2 className="text-sm font-semibold">{text('purchase.subscription.guide')}</h2>
    <ul className="space-y-4">{guide.map(({ Icon, title, description }) => <li key={title} className="flex items-start gap-3"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary"><Icon className="size-4 text-muted-foreground" aria-hidden="true" /></span><div className="min-w-0"><h3 className="text-sm font-medium">{text(title)}</h3><p className="mt-0.5 text-xs leading-5 text-muted-foreground">{text(description)}</p></div></li>)}</ul>
    <Button size="sm" variant="outline" className="w-full rounded-lg" asChild><Link to="/subscriptions">{text('purchase.subscription.viewMySubscriptions')}<ArrowRight aria-hidden="true" /></Link></Button>
  </aside>
}

export function SubscriptionPlanCard({ plan, active, settings, onSelect }: { plan: SubscriptionPlan; active: boolean; settings?: PublicSettings; onSelect?: () => void }) {
  const { locale, text } = usePortalPreferences()
  const format = formatLocale(locale)
  const unit = plan.validity_unit?.trim().toLowerCase()
  const count = plan.validity_days
  const labels = unit === 'month' || unit === 'months' ? ['purchase.subscription.monthOne', 'purchase.subscription.monthOther'] as const
    : unit === 'week' || unit === 'weeks' ? ['purchase.subscription.weekOne', 'purchase.subscription.weekOther'] as const
      : ['purchase.subscription.dayOne', 'purchase.subscription.dayOther'] as const
  const period = text(labels[count === 1 ? 0 : 1], { count: formatNumber(count, format) })
  const allowances = [
    [text('purchase.subscription.dailyAllowance'), plan.daily_limit_usd],
    [text('purchase.subscription.weeklyAllowance'), plan.weekly_limit_usd],
    [text('purchase.subscription.monthlyAllowance'), plan.monthly_limit_usd],
  ] as const
  const limited = allowances.flatMap(([label, value]) => typeof value === 'number' && value > 0 ? [{ label, value }] : [])
  const unlimited = limited.length === 0 && allowances.every(([, value]) => value !== undefined)
  const quotaGroup = { pricing_unit: plan.pricing_unit, subscription_type: 'subscription' }
  const showPeak = plan.peak_rate_enabled && plan.peak_start && plan.peak_end
  return <article className="portal-billing-card flex min-w-0 flex-col gap-4">
    <div className="space-y-2 relative">
      <div className='absolute right-0 top-1'>{plan.group_platform && <span className="max-w-full bg-slate-200/80 text-slate-500 break-words rounded-md text-xs bg-secondary px-2 py-0.5 uppercase">{plan.group_platform}</span>}</div>
      <h3 className="break-words text-sm font-semibold w-[73%]">{plan.name}</h3>
      {/* <div className="flex flex-wrap items-center gap-1.5 text-xs">{active && <span className="text-muted-foreground">{text('purchase.subscription.activeSubscription')}</span>}</div> */}

      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">{plan.original_price != null && plan.original_price > plan.price && <del>{paymentAmount(plan.original_price, plan.currency || 'USD', locale)}</del>}<span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{paymentAmount(plan.price, plan.currency || 'USD', locale)}</span><span>/ {period}</span></p>
      {plan.description && <p className="whitespace-pre-line break-words text-xs leading-5 text-muted-foreground">{plan.description}</p>}
    </div>
    <div className="space-y-3 border-t border-border pt-3">
      {(plan.rate_multiplier != null || limited.length > 0 || unlimited || showPeak) && <dl className={onSelect ? 'space-y-2 text-xs' : 'grid grid-cols-2 gap-3 text-sm sm:grid-cols-4'}>
        {plan.rate_multiplier != null && <PlanMetric label={text('purchase.subscription.usageMultiplier')} value={formatMultiplier(plan.rate_multiplier, format)} stacked={!onSelect} />}
        {showPeak && <PlanMetric label={text('purchase.subscription.peakHours')} value={`${plan.peak_start}–${plan.peak_end} ${formatMultiplier(plan.peak_rate_multiplier ?? 1, format)}${settings?.server_utc_offset ? ` (UTC${settings.server_utc_offset})` : ''}`} stacked={!onSelect} />}
        {limited.map(({ label, value }) => <PlanMetric key={label} label={label} value={quotaAmount(value, quotaGroup, settings, locale)} stacked={!onSelect} />)}
        {unlimited && <PlanMetric label={text('purchase.subscription.periodicAllowance')} value={text('purchase.subscription.unlimited')} stacked={!onSelect} />}
      </dl>}
      {plan.group_name && <p className="break-words text-xs text-muted-foreground flex flex-col gap-2">{text('purchase.subscription.group')} <GroupLabel group={{ platform: plan.group_platform, subscription_type: 'subscription' }}>{plan.group_name}</GroupLabel></p>}
      {!!plan.supported_model_scopes?.length && <p className="break-words text-xs text-muted-foreground">{text('purchase.subscription.modelScope')}{plan.supported_model_scopes.join(' · ')}</p>}
      {!!plan.features?.length && <ul className="space-y-1.5 text-xs text-muted-foreground">{plan.features.map((feature, index) => <li key={`${index}:${feature}`} className="flex items-start gap-1.5"><Check className="mt-0.5 size-3 shrink-0 text-brand" aria-hidden="true" /><span className="min-w-0 break-words">{feature}</span></li>)}</ul>}
    </div>
    {onSelect && <div className="mt-auto pt-1"><Button type="button" className={cn('w-full rounded-xl', !active && 'bg-brand hover:bg-brand/90')} variant={active ? "secondary" : 'default'} onClick={onSelect} aria-label={`${text(active ? 'purchase.subscription.renewNow' : 'purchase.subscription.subscribeNow')} · ${plan.name}`}>{text(active ? 'purchase.subscription.renewNow' : 'purchase.subscription.subscribeNow')}</Button></div>}
  </article>
}

function PlanMetric({ label, value, stacked }: { label: string; value: string; stacked: boolean }) {
  return <div className={stacked ? 'min-w-0 space-y-1' : 'flex min-w-0 justify-between gap-2'}><dt className="text-xs text-muted-foreground">{label}</dt><dd className={`min-w-0 break-words font-medium tabular-nums ${stacked ? '' : 'text-right'}`}>{value}</dd></div>
}
