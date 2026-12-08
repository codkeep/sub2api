import assert from 'node:assert/strict'
import test from 'node:test'
import { getTranslator } from '../src/i18n/index.ts'
import { formatKeyDateTime, formatKeyLimitAmounts, formatKeyListCost, formatKeyMultiplier, formatKeyPeakRate, formatKeyResetCountdown } from '../src/pages/user/key-format.ts'

const now = Date.parse('2026-12-07T00:00:00Z')
const resetAfter = (milliseconds) => new Date(now + milliseconds).toISOString()

test('key limit displays follow legacy list and editor USD precision', () => {
  assert.equal(formatKeyLimitAmounts(0.00875, 12.5, 2), '$0.01 / $12.50')
  assert.equal(formatKeyLimitAmounts(0.00875, 12.5, 4), '$0.0088 / $12.50')
  assert.equal(formatKeyLimitAmounts(12345.6, 90000, 2), '$12,345.60 / $90,000.00')
  assert.equal(formatKeyLimitAmounts(undefined, 5, 2), '$0.00 / $5.00')
  assert.equal(formatKeyLimitAmounts(null, 5, 4), '$0.0000 / $5.00')
  assert.equal(formatKeyLimitAmounts(NaN, 5, 4), '— / $5.00')
})

test('key list costs trim padding, retain fractional charges and distinguish missing amounts', () => {
  assert.equal(formatKeyListCost(0), '$0.00')
  assert.equal(formatKeyListCost(5340), '$5,340.00')
  assert.equal(formatKeyListCost(29562.4567, 'zh-CN'), '$29,562.4567')
  assert.equal(formatKeyListCost(0.0719), '$0.0719')
  assert.equal(formatKeyListCost(0.00000001), '$0.00000001')
  assert.equal(formatKeyListCost(undefined), '—')
  assert.equal(formatKeyListCost(NaN), '—')
})

test('key timestamps are 24-hour and zero-padded in the portal language', () => {
  const value = '2026-12-07T00:05:09'
  assert.equal(formatKeyDateTime(value, 'en'), '12/07/2026, 00:05:09')
  assert.equal(formatKeyDateTime(value, 'zh'), '2026/12/07 00:05:09')
  assert.equal(formatKeyDateTime(null, 'zh'), '—')
  assert.equal(formatKeyDateTime('invalid', 'en'), '—')
})

test('rolling windows display days, hours or minutes until the supplied reset time', () => {
  const minute = 60_000
  const hour = 60 * minute
  assert.deepEqual(formatKeyResetCountdown(resetAfter(26 * hour + minute), now), { status: 'remaining', duration: '1d 2h' })
  assert.deepEqual(formatKeyResetCountdown(resetAfter(5 * hour), now), { status: 'remaining', duration: '5h 0m' })
  assert.deepEqual(formatKeyResetCountdown(resetAfter(35 * minute), now), { status: 'remaining', duration: '35m' })
  assert.deepEqual(formatKeyResetCountdown(resetAfter(minute - 1), now), { status: 'remaining', duration: '0m' })
  assert.deepEqual(formatKeyResetCountdown(resetAfter(0), now), { status: 'due' })
  assert.deepEqual(formatKeyResetCountdown(resetAfter(-minute), now), { status: 'due' })
  assert.equal(formatKeyResetCountdown(undefined, now), null)
  assert.equal(formatKeyResetCountdown('invalid', now), null)
})

test('group multipliers are not rounded down and peak windows identify the server zone', () => {
  assert.deepEqual([1, 0, 0.000018, 1.123456].map((rate) => formatKeyMultiplier(rate)), ['1x', '0x', '0.000018x', '1.123456x'])
  const group = { id: 1, name: 'Peak', peak_rate_enabled: true, peak_start: '22:00', peak_end: '02:00', peak_rate_multiplier: 1.25 }
  assert.deepEqual(formatKeyPeakRate(group, '+08:00'), {
    multiplier: '×1.25', schedule: '22:00–02:00 (UTC+08:00)', title: '22:00–02:00 ×1.25 (UTC+08:00)',
  })
  assert.equal(formatKeyPeakRate({ ...group, peak_rate_multiplier: undefined }).title, '22:00–02:00 ×1')
  assert.equal(formatKeyPeakRate({ ...group, peak_rate_enabled: false }), null)
  assert.equal(formatKeyPeakRate({ ...group, peak_end: undefined }), null)
})

test('limit units, expiration presets and countdown labels follow the selected language', () => {
  const en = getTranslator('en')
  const zh = getTranslator('zh')
  assert.equal(en('keys.editors.limitInUsd', { label: en('keys.editors.field.rateLimit_5h') }), '5-hour limit (USD)')
  assert.equal(zh('keys.editors.limitInUsd', { label: zh('keys.editors.field.rateLimit_5h') }), '5 小时限额 (USD)')
  assert.equal(zh('keys.editors.days', { days: 7 }), '7 天')
  assert.equal(en('keys.details.resets', { duration: '2h 5m' }), 'Resets in 2h 5m')
  assert.equal(zh('keys.details.resets', { duration: '2h 5m' }), '2h 5m 后重置')
})
