import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOutputRate, formatUsageCharge } from '../src/pages/user/usage-format.ts'
import { billingMode, cacheCreationBuckets, formatReasoningEffort, imageSizeBreakdown, isImageUsage, textTokenCount, usageOutputRate, usageServiceTier, usageUnitPrice } from '../src/pages/user/usage-record.ts'

test('historical image records use image billing, while explicit token/video modes win', () => {
  assert.equal(billingMode({ image_count: 0 }), 'token')
  assert.equal(billingMode({ image_count: 2, billing_mode: null }), 'image')
  assert.equal(billingMode({ image_count: 2, billing_mode: 'per_request' }), 'per_request')
  assert.equal(isImageUsage({ image_count: 2, billing_mode: 'token' }), false)
  assert.equal(isImageUsage({ image_count: 2, billing_mode: 'video' }), false)
  assert.deepEqual(imageSizeBreakdown({ image_size_breakdown: { '4K': 1, '2K': 2, '1K': 0, other: 99 } }), [['2K', 2], ['4K', 1]])
  assert.deepEqual(imageSizeBreakdown({ image_size_breakdown: null }), [])
})

test('output rate uses full duration and omits image/live or unusable samples', () => {
  const row = { output_tokens: 4_000, duration_ms: 2_500, first_token_ms: 800, request_type: 'stream' }
  assert.equal(usageOutputRate(row), 1_600)
  assert.equal(formatOutputRate(usageOutputRate(row), 'zh-CN'), '1,600.0 tok/s')
  for (const overrides of [{ image_count: 1 }, { image_output_tokens: 1 }, { billing_mode: 'image' }, { duration_ms: null }, { duration_ms: 0 }, { output_tokens: 0 }, { request_type: 'live' }]) {
    assert.equal(usageOutputRate({ ...row, ...overrides }), undefined)
  }
})

test('token and cost breakdowns use text-only denominators without double counting images', () => {
  const allInput = 1_200
  const imageInput = 300
  const textInput = textTokenCount(allInput, imageInput)
  assert.equal(textInput + imageInput, allInput)
  assert.equal(textTokenCount(100, 120), 0)
  assert.equal(textTokenCount(100, null), 100)
  assert.equal(formatUsageCharge(usageUnitPrice(0.0009, textInput, 1_000_000), undefined, undefined, 'Points', 4), '$1.0000')
  assert.equal(formatUsageCharge(usageUnitPrice(0.6, 3), { subscription_type: 'subscription' }, {
    subscription_units: [{ id: 'points', name: 'Credits', units_per_usd: 100 }],
  }, 'Points', 8), '20 Credits')
  assert.equal(usageUnitPrice(0, 500), 0)
  assert.equal(usageUnitPrice(0.4, 0), undefined)
  assert.equal(usageUnitPrice(null, 2), undefined)
})

test('cache TTL and billing metadata preserve only valid values and normalize known aliases', () => {
  assert.deepEqual(cacheCreationBuckets({ cache_creation_5m_tokens: 60, cache_creation_30m_tokens: 0, cache_creation_1h_tokens: 90, cache_creation_12h_tokens: 40 }), [['5m', 60], ['1h', 90], ['12h', 40]])
  assert.deepEqual(cacheCreationBuckets({ cache_creation_30m_tokens: 30 }), [['30m', 30]])
  assert.equal(formatReasoningEffort('x-high'), 'XHigh')
  assert.equal(formatReasoningEffort('minimal'), '—')
  assert.equal(usageServiceTier(' fast '), 'priority')
  assert.equal(usageServiceTier('flex'), 'flex')
  assert.equal(usageServiceTier(null), 'standard')
})
