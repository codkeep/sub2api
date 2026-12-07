import assert from 'node:assert/strict'
import test from 'node:test'
import { configuredSubscriptionAllowances, subscriptionAllowanceReset } from '../src/lib/subscription-allowances.ts'

test('subscription quotas follow every combination of configured limits, without requiring started windows', () => {
  const periods = ['daily', 'weekly', 'monthly']
  for (let mask = 0; mask < 8; mask++) {
    const configured = periods.filter((_, index) => mask & (1 << index))
    const group = Object.fromEntries(periods.map((period) => [`${period}_limit_usd`, configured.includes(period) ? 100 : null]))
    const quotas = configuredSubscriptionAllowances({ group })
    assert.deepEqual(quotas, configured.map((period) => ({ period, limit: 100, used: 0, fraction: 0 })))
  }
})

test('group limits override legacy top-level values, including null and zero', () => {
  const quotas = configuredSubscriptionAllowances({
    group: { daily_limit_usd: null, weekly_limit_usd: 0 },
    daily_limit_usd: 10,
    weekly_limit_usd: 20,
    monthly_limit_usd: 100,
    monthly_usage_usd: 25,
  })
  assert.deepEqual(quotas, [{ period: 'monthly', limit: 100, used: 25, fraction: .25 }])
})

test('missing or invalid usage displays as zero; usage over a configured limit is retained', () => {
  const quotas = configuredSubscriptionAllowances({
    group: { daily_limit_usd: 100, weekly_limit_usd: 50, monthly_limit_usd: 200 },
    daily_usage_usd: -5,
    weekly_usage_usd: 52,
    monthly_usage_usd: NaN,
  })
  assert.deepEqual(quotas.map(({ used, fraction }) => [used, fraction]), [[0, 0], [52, 1.04], [0, 0]])
})

test('reset countdown uses only the server time for the current normalized window', () => {
  const now = Date.parse('2026-12-08T03:00:00Z')
  const start = '2026-12-07T16:00:00Z'
  const sub = { status: 'active', expires_at: '2027-01-08T00:00:00Z', daily_window_start: start }
  const window = { window_start: '2026-12-08T00:00:00+08:00', resets_at: '2026-12-08T16:00:00Z' }
  assert.deepEqual(subscriptionAllowanceReset(sub, 'daily', window, now), { kind: 'scheduled', at: Date.parse(window.resets_at) })
  assert.equal(subscriptionAllowanceReset({ ...sub, daily_window_start: '2026-12-08T00:05:00+08:00' }, 'daily', window, now), undefined)
  assert.equal(subscriptionAllowanceReset(sub, 'daily', { ...window, resets_at: start }, now), undefined)
  assert.deepEqual(subscriptionAllowanceReset({ ...sub, daily_window_start: null }, 'daily', window, now), { kind: 'notStarted' })
})

test('a one-time daily quota is ready to use until its window starts, then shows the server estimate', () => {
  const now = Date.parse('2026-12-08T03:00:00Z')
  const start = '2026-12-08T00:00:00Z'
  const expiry = '2026-12-09T00:00:00Z'
  const sub = { status: 'active', starts_at: start, expires_at: expiry }
  assert.deepEqual(subscriptionAllowanceReset(sub, 'daily', undefined, now), { kind: 'notStarted' })
  const window = { window_start: start, resets_at: expiry }
  assert.deepEqual(subscriptionAllowanceReset({ ...sub, daily_window_start: start }, 'daily', window, now), { kind: 'scheduled', at: Date.parse(expiry) })
})

test('active quotas keep the estimate for a reset after expiration', () => {
  const now = Date.parse('2026-12-08T03:00:00Z')
  const start = '2026-12-08T00:00:00Z'
  const expiry = '2026-12-10T00:00:00Z'
  const sub = { status: 'active', starts_at: start, expires_at: expiry, weekly_window_start: start, monthly_window_start: start }
  for (const [period, at] of [['weekly', '2026-12-15T00:00:00Z'], ['monthly', '2027-01-07T00:00:00Z']]) {
    const window = { window_start: start, resets_at: at }
    assert.deepEqual(subscriptionAllowanceReset(sub, period, window, now), { kind: 'scheduled', at: Date.parse(at) })
    assert.equal(subscriptionAllowanceReset(sub, period, window, Date.parse(expiry)), undefined)
    assert.equal(subscriptionAllowanceReset({ ...sub, status: 'suspended' }, period, window, now), undefined)
  }
})
