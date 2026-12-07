import assert from 'node:assert/strict'
import test from 'node:test'
import { quotaTone, subscriptionExpiry, subscriptionPreviewRows } from '../src/components/layout/header-subscription-details.ts'

test('subscription preview ranks plans by their highest configured utilization without mutating the input', () => {
  const subscriptions = [
    { id: 1, monthly_limit_usd: 100, monthly_usage_usd: 20 },
    { id: 2, group: { daily_limit_usd: 10, weekly_limit_usd: 50, monthly_limit_usd: 1000 }, daily_usage_usd: -1, weekly_usage_usd: 45, monthly_usage_usd: 5 },
  ]
  const rows = subscriptionPreviewRows(subscriptions)
  assert.deepEqual(rows.map(({ subscription }) => subscription.id), [2, 1])
  assert.deepEqual(subscriptions.map(({ id }) => id), [1, 2])
  assert.deepEqual(rows[0].meters, [
    { period: 'daily', limit: 10, used: 0, fraction: 0 },
    { period: 'weekly', limit: 50, used: 45, fraction: .9 },
    { period: 'monthly', limit: 1000, used: 5, fraction: .005 },
  ])
  assert.equal(rows[0].highestUsage, .9)
})

test('only positive configured limits get meters; quota tones retain the legacy thresholds', () => {
  const [row] = subscriptionPreviewRows([{ group: { daily_limit_usd: null, weekly_limit_usd: 0, monthly_limit_usd: NaN }, daily_limit_usd: 100 }])
  assert.deepEqual(row.meters, [])
  assert.equal(row.highestUsage, 0)
  assert.deepEqual([0, .699, .7, .899, .9, 1.2].map(quotaTone), ['normal', 'normal', 'warning', 'warning', 'critical', 'critical'])
})

test('subscription expiry uses the local calendar for today and tomorrow before reporting a day count', () => {
  const now = new Date(2026, 11, 7, 23, 50).getTime()
  const expiry = (date, hour, minute = 0) => subscriptionExpiry(new Date(2026, 11, date, hour, minute).toISOString(), now)
  assert.equal(subscriptionExpiry('invalid', now), null)
  assert.equal(expiry(7, 23, 50).relation, 'expired')
  assert.equal(expiry(7, 23, 59).relation, 'today')
  assert.equal(expiry(8, 0).relation, 'tomorrow')
  assert.deepEqual(expiry(10, 0), { relation: 'later', days: 3 })
})
