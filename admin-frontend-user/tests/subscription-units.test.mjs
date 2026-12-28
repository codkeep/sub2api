import assert from 'node:assert/strict'
import test from 'node:test'
import { quotaAmount, quotaAmountPair } from '../src/lib/subscription-units.ts'

const subscription = { subscription_type: 'subscription' }

test('quota comparisons group configured points with one trailing unit', () => {
  const settings = { subscription_units: [{ id: 'points', name: '积分', units_per_usd: 100 }] }
  const quota = quotaAmountPair(28.68, 240, subscription, settings, 'zh', 'compact')
  assert.deepEqual(quota, { used: '2,868', reference: '24,000', unit: '积分', text: '2,868 / 24,000 积分' })
  assert.equal(quotaAmountPair(0, 300, subscription, undefined, 'en').text, '0 / 300 points')
})

test('quota comparisons use two decimal places for custom units on every surface', () => {
  const group = { ...subscription, pricing_unit: 'credits' }
  const settings = { subscription_units: [{ id: 'credits', name: 'Credits', units_per_usd: 3 }] }
  assert.equal(quotaAmountPair(0.041234, 3300, group, settings, 'en').text, '0.12 / 9,900 Credits')
  assert.equal(quotaAmountPair(0.041234, 3300, group, settings, 'en', 'compact').text, '0.12 / 9,900 Credits')
  assert.equal(quotaAmount(12, group, settings, 'en'), '36 Credits')
})

test('USD stays distinct from points and invalid rates fall back to one', () => {
  assert.equal(quotaAmountPair(2.5, 1_000, undefined, undefined, 'en').text, '2.50 / 1,000.00 USD')
  assert.equal(quotaAmountPair(69.176087, 2_000, undefined, undefined, 'en').text, '69.18 / 2,000.00 USD')
  assert.equal(quotaAmount(2.5, undefined, undefined, 'en'), '$2.50')
  const settings = { subscription_unit_name: '点数', subscription_units: [{ id: 'points', name: '', units_per_usd: 0 }] }
  assert.equal(quotaAmountPair(12.5, 30, subscription, settings, 'zh').text, '12.5 / 30 点数')
  assert.equal(quotaAmount(Infinity, subscription, settings, 'zh'), '—')
})
