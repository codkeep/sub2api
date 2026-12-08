import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOutputRate, formatUsageCacheTokens, formatUsageCharge } from '../src/pages/user/usage-format.ts'
import { billingMode, cacheCreationBuckets, formatReasoningEffort, imageSizeBreakdown, isImageUsage, textTokenCount, usageCostBreakdown, usageLatencySeverity, usageOutputRate, usageServiceTier, usageTokenCounts, usageUnitPrice } from '../src/pages/user/usage-record.ts'

test('historical image records use image billing, while explicit token/video modes win', () => {
  assert.equal(billingMode({ image_count: 0 }), 'token')
  assert.equal(billingMode({ image_count: 2, billing_mode: null }), 'image')
  assert.equal(billingMode({ image_count: 2, billing_mode: 'per_request' }), 'per_request')
  assert.equal(isImageUsage({ image_count: 2, billing_mode: 'token' }), false)
  assert.equal(isImageUsage({ image_count: 2, billing_mode: 'video' }), false)
  assert.deepEqual(imageSizeBreakdown({ image_size_breakdown: { '4K': 1, '2K': 2, '1K': 0, other: 99 } }), [['2K', 2], ['4K', 1]])
  assert.deepEqual(imageSizeBreakdown({ image_size_breakdown: null }), [])
})

test('latency uses the legacy cutoffs for first token and total duration independently', () => {
  for (const [metric, warn, slow, critical] of [['firstToken', 10_000, 30_000, 60_000], ['duration', 60_000, 180_000, 300_000]]) {
    const classify = (ms) => usageLatencySeverity(ms, metric)
    assert.deepEqual([warn - 1, warn, slow - 1, slow, critical - 1, critical].map(classify), ['good', 'warn', 'warn', 'slow', 'slow', 'critical'])
    assert.equal(classify(0), 'good')
    for (const invalid of [null, undefined, -1, NaN, Infinity]) assert.equal(classify(invalid), undefined)
  }
})

test('output rate excludes the first-token wait and omits image/live or unusable samples', () => {
  const row = { output_tokens: 4_000, duration_ms: 2_500, first_token_ms: 800, request_type: 'stream' }
  assert.equal(usageOutputRate(row), 4_000_000 / 1700)
  assert.equal(formatOutputRate(usageOutputRate(row), 'zh-CN'), '2,352.9 tok/s')
  assert.equal(usageOutputRate({ ...row, first_token_ms: 0 }), 1_600)
  for (const first_token_ms of [undefined, null, -1, NaN, Infinity, row.duration_ms, row.duration_ms + 1]) {
    assert.equal(usageOutputRate({ ...row, first_token_ms }), undefined)
  }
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

test('legacy inline cache counts are compact without changing the exact numbers in detail views', () => {
  assert.equal(formatUsageCacheTokens(999, 'zh-CN'), '999')
  assert.equal(formatUsageCacheTokens(1_000, 'en-US'), '1.0K')
  assert.equal(formatUsageCacheTokens(559_470, 'zh-CN'), '559.5K')
  assert.equal(formatUsageCacheTokens(1_826_500, 'en-US'), '1.8M')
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

test('shared billing details exclude image tokens from text prices and do not infer token rates for flat fees', () => {
  const row = {
    billing_mode: 'token', input_tokens: 1_250, output_tokens: 100, image_input_tokens: 250,
    input_cost: 0.002, output_cost: 0, image_input_cost: 0.001, cache_read_tokens: 500, cache_read_cost: 0.0005,
    cache_creation_tokens: 0, cache_creation_cost: 0,
  }
  assert.deepEqual(usageTokenCounts(row), { textInput: 1_000, textOutput: 100, imageInput: 250, imageOutput: 0 })
  assert.deepEqual(usageCostBreakdown(row), [
    { kind: 'textInput', cost: 0.002, pricePerMillion: 2 },
    { kind: 'imageInput', cost: 0.001, pricePerMillion: 4 },
    { kind: 'textOutput', cost: 0, pricePerMillion: 0 },
    { kind: 'cacheRead', cost: 0.0005, pricePerMillion: 1 },
  ])
  const flat = usageCostBreakdown({ ...row, billing_mode: 'per_request' })
  assert.deepEqual(flat.map((part) => part.kind), ['textInput', 'imageInput', 'cacheRead'])
  assert.ok(flat.every((part) => part.pricePerMillion === undefined))
})
