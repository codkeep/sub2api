import type { UserSubscription } from '@/types'
import { configuredSubscriptionAllowances } from '../../lib/subscription-allowances.ts'

const day = 86_400_000

export function quotaTone(fraction: number) {
  return fraction >= .9 ? 'critical' : fraction >= .7 ? 'warning' : 'normal'
}

export function subscriptionPreviewRows(subscriptions: readonly UserSubscription[]) {
  return subscriptions.map((subscription) => {
    const meters = configuredSubscriptionAllowances(subscription)
    const highestUsage = Math.max(0, ...meters.map(({ fraction }) => fraction))
    return { subscription, meters, highestUsage }
  }).sort((a, b) => b.highestUsage - a.highestUsage)
}

export function subscriptionExpiry(expiresAt: string, now: number) {
  const expires = new Date(expiresAt)
  const time = expires.getTime()
  if (!Number.isFinite(time)) return null
  const today = new Date(now)
  const tomorrow = new Date(now)
  tomorrow.setDate(today.getDate() + 1)
  const days = Math.ceil((time - now) / day)
  const relation = time <= now ? 'expired' : expires.toDateString() === today.toDateString() ? 'today'
    : expires.toDateString() === tomorrow.toDateString() ? 'tomorrow' : 'later'
  return { days, relation }
}
