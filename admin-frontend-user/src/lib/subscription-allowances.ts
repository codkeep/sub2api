import type { UserSubscription } from '@/types'

const periods = ['daily', 'weekly', 'monthly'] as const
export type SubscriptionAllowancePeriod = typeof periods[number]
export type SubscriptionAllowance = { period: SubscriptionAllowancePeriod; limit: number; used: number; fraction: number }
export const subscriptionAllowanceLabels = {
  daily: 'subscriptions.allowance.daily',
  weekly: 'subscriptions.allowance.weekly',
  monthly: 'subscriptions.allowance.monthly',
} as const

export function configuredSubscriptionAllowances(sub: UserSubscription): SubscriptionAllowance[] {
  return periods.flatMap((period) => {
    const key = `${period}_limit_usd` as const
    const groupLimit = sub.group?.[key]
    // A null or zero group limit disables this period. Only fall back to the
    // legacy top-level field when the group did not supply a value.
    const limit = groupLimit === undefined ? sub[key] : groupLimit
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return []
    const value = sub[`${period}_usage_usd`] ?? 0
    const used = Number.isFinite(value) ? Math.max(0, value) : 0
    return [{ period, limit, used, fraction: used / limit }]
  })
}

type WindowClock = { window_start: string; resets_at: string }

export function subscriptionAllowanceReset(sub: UserSubscription, period: SubscriptionAllowancePeriod, window: WindowClock | undefined, now: number) {
  const expires = Date.parse(sub.expires_at ?? '')
  if (sub.status !== 'active' || expires <= now) return

  const stamp = sub[`${period}_window_start`]
  if (!stamp) return { kind: 'notStarted' } as const
  // The progress endpoint can still contain a prior window that the active list has normalized away.
  if (!window || Date.parse(window.window_start) !== Date.parse(stamp)) return

  // Display the server's estimated reset even when the subscription ends first.
  const reset = Date.parse(window.resets_at)
  if (reset > now) return { kind: 'scheduled', at: reset } as const
}
