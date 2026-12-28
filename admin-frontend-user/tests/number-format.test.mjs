import assert from 'node:assert/strict'
import test from 'node:test'
import { formatFixed, formatMultiplier, formatNumber, formatPercent, formatRatioPercent, formatUnitPrice, formatUsd } from '../src/lib/number-format.ts'

test('workspace balances and daily spending use separate legacy precisions', () => {
  assert.equal(formatUsd(99974161.916084, 'zh-CN'), 'US$99,974,161.92')
  assert.equal(formatUsd(139.243835, 'zh-CN', 4), 'US$139.2438')
  assert.equal(formatUsd(0.0000006, 'en-US', 8), '$0.00000060')
  assert.equal(formatUsd(0, 'en-US'), '$0.00')
})

test('model unit prices and configured multipliers retain very small nonzero values', () => {
  assert.equal(formatUnitPrice(0.00000001234, 10, 'en-US'), '0.00000001234')
  assert.equal(formatUnitPrice(0.00000000000054, 12, 'zh-CN', 2), '0.00000000000054')
  assert.equal(formatUnitPrice(1200, 12, 'en-US', 2), '1,200.00')
  assert.equal(formatMultiplier(0.000018, 'en-US', 'suffix'), '0.000018x')
})

test('display values use localized grouping, percentage points and a missing-value placeholder', () => {
  assert.equal(formatNumber(1234567, 'zh-CN'), '1,234,567')
  assert.equal(formatNumber(1234567.891, 'zh-CN'), '1,234,567.89')
  assert.equal(formatFixed(12345.678, 2, 'en-US'), '12,345.68')
  assert.equal(formatPercent(2.5, 'en-US'), '2.5%')
  assert.equal(formatRatioPercent(0.12345, 'en-US'), '12.35%')
  assert.equal(formatRatioPercent(0.025, 'zh-CN', 2), '2.50%')
  assert.equal(formatRatioPercent(null, 'en-US', 2), '—')
  assert.equal(formatPercent(99.995, 'en-US', 2), '100.00%')
  assert.equal(formatUsd(null), '—')
  assert.equal(formatNumber(Infinity), '—')
  assert.equal(formatPercent(NaN), '—')
})
