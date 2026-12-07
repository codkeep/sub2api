import assert from 'node:assert/strict'
import test from 'node:test'
import { cacheHitPercent, formatChartCost, formatChartTokens, formatDashboardTokens, granularityForRange, rankDistribution } from '../src/pages/user/usage-chart.ts'
import { formatAverageDuration, formatRequestDuration, formatUsageCharge, formatUsageMultiplier, formatUsageUsd } from '../src/pages/user/usage-format.ts'
import { formatMonitorChartMs, smoothMonitorTrend } from '../src/pages/user/monitor-chart.ts'
import { applyWheelZoom, isZoomed, MIN_ZOOM_SPAN, resetZoom } from '../src/pages/user/monitor-chart-zoom.ts'

test('usage and dashboard preserve their distinct legacy token precisions', () => {
  assert.deepEqual([999, 1234, 2590000, 9012345678].map((n) => formatChartTokens(n, 'en-US')), ['999', '1.23K', '2.59M', '9.01B'])
  assert.deepEqual([999, 1234, 2590000].map(formatDashboardTokens), ['999', '1.2K', '2.6M'])
  assert.equal(formatChartTokens(undefined), '—')
  assert.equal(formatDashboardTokens(NaN), '—')
})

test('summary dollars, per-request precision and distribution tiered digits', () => {
  assert.equal(formatUsageUsd(0), '$0.0000')
  assert.equal(formatUsageUsd(12.04613), '$12.0461')
  assert.equal(formatUsageUsd(0.0000006, 8), '$0.00000060')
  assert.equal(formatUsageUsd(0.0032, 6), '$0.003200')
  assert.equal(formatUsageUsd(12.4, 2), '$12.40')
  assert.equal(formatUsageUsd(undefined), '—')
  assert.deepEqual([0, 0.0016, 0.0367, 1.039, 8765.43].map(formatChartCost), ['0.0000', '0.0016', '0.037', '1.04', '8.77K'])
})

test('request charges honor configured subscription units without altering stored values', () => {
  const settings = { subscription_units: [{ id: 'credits', name: 'Credits', units_per_usd: 100 }] }
  assert.equal(formatUsageCharge(0.0034567891, { pricing_unit: 'credits' }, settings, 'Points', 6), '0.34567891 Credits')
  assert.equal(formatUsageCharge(0.0034567891, { pricing_unit: 'usd', subscription_type: 'subscription' }, settings, 'Points', 6), '$0.003457')
  assert.equal(formatUsageCharge(0, { subscription_type: 'subscription' }, settings, 'Points', 8), '0 Points')
  assert.equal(formatUsageMultiplier(0.035), '×0.035')
  assert.equal(formatUsageMultiplier(2), '×2.00')
})

test('duration formatting uses legacy summary units and handles long requests', () => {
  assert.deepEqual([0, 916.7, 1000, 1428, 60901, null].map((ms) => formatAverageDuration(ms)), ['0ms', '917ms', '1.00s', '1.43s', '60.90s', '—'])
  assert.deepEqual([123, 1428, 65000, 3599800, 4200000, undefined, Infinity].map((ms) => formatRequestDuration(ms)), ['123ms', '1.43s', '1m 5s', '1h 0m', '1h 10m', '—', '—'])
})

test('chart distributions sort by their own metrics without dropping or mutating rows', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: i, total_tokens: i, actual_cost: 20 - i, cost: i, requests: 1 }))
  assert.deepEqual(rankDistribution(rows, 'total_tokens').map((row) => row.id), rows.map((row) => 19 - row.id))
  assert.deepEqual(rankDistribution(rows, 'actual_cost'), rows)
  assert.equal(rows[0].id, 0)
})

test('cache hit rate uses all prompt tokens; calendar ranges choose hourly and daily buckets', () => {
  const point = { input_tokens: 30, output_tokens: 100, cache_creation_tokens: 20, cache_read_tokens: 50 }
  assert.equal(cacheHitPercent(point), 50)
  assert.equal(cacheHitPercent({ ...point, input_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0 }), 0)
  assert.equal(granularityForRange('2026-11-01', '2026-11-02'), 'hour')
  assert.equal(granularityForRange('2026-11-01', '2026-11-03'), 'day')
})

test('monitor trend latency groups large numbers without changing its ms/s units', () => {
  assert.equal(formatMonitorChartMs(916.7, 'zh-CN'), '917ms')
  assert.equal(formatMonitorChartMs(1234567, 'en-US'), '1,234.6s')
  assert.equal(formatMonitorChartMs(Infinity), '—')
})

test('monitor smoothing keeps missing TTFT samples and zoom anchors the pointer', () => {
  assert.deepEqual(smoothMonitorTrend([200, 400, null, 600, 900]), [300, 300, null, 750, 750])
  const original = resetZoom()
  const anchor = 0.75
  const zoom = applyWheelZoom(original, { deltaX: 0, deltaY: -100, shiftKey: false }, anchor)
  assert.equal(isZoomed(zoom), true)
  assert.ok(Math.abs(zoom.offset + zoom.span * anchor - anchor) < 1e-8)
  const pan = applyWheelZoom(zoom, { deltaX: 5000, deltaY: 0, shiftKey: false }, 0.5)
  assert.equal(pan.offset, 1 - zoom.span)
  const min = Array.from({ length: 30 }).reduce((state) => applyWheelZoom(state, { deltaX: 0, deltaY: -100, shiftKey: false }, 0.5), zoom)
  assert.equal(min.span, MIN_ZOOM_SPAN)
  assert.equal(isZoomed(original), false)
})
