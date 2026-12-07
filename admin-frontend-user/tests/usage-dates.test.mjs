import assert from 'node:assert/strict'
import test from 'node:test'
import { getTranslator } from '../src/i18n/index.ts'
import { granularityForRange } from '../src/pages/user/usage-chart.ts'
import { detectDatePreset, latestUsageDate, rangeForPreset, usageDatePresets } from '../src/pages/user/usage-dates.ts'

const dates = (start_date, end_date) => ({ start_date, end_date })
const now = new Date(2026, 11, 7, 1, 12)

test('usage starts on the legacy local last-24-hours dates with hourly chart buckets', () => {
  const value = rangeForPreset('last24Hours', now)
  assert.deepEqual(value.dates, dates('2026-12-06', '2026-12-07'))
  assert.equal(granularityForRange(value.dates.start_date, value.dates.end_date), 'hour')
  assert.equal(granularityForRange('2026-12-07', '2026-12-07'), 'hour')
  assert.equal(granularityForRange('2026-12-05', '2026-12-07'), 'day')
  assert.equal(getTranslator('zh')(usageDatePresets[2][1]), '近24小时')
})

test('usage picker returns eight legacy presets with inclusive calendar boundaries', () => {
  const expected = {
    today: dates('2026-12-07', '2026-12-07'),
    yesterday: dates('2026-12-06', '2026-12-06'),
    last24Hours: dates('2026-12-06', '2026-12-07'),
    last7Days: dates('2026-12-01', '2026-12-07'),
    last14Days: dates('2026-11-24', '2026-12-07'),
    last30Days: dates('2026-11-08', '2026-12-07'),
    thisMonth: dates('2026-12-01', '2026-12-07'),
    lastMonth: dates('2026-11-01', '2026-11-30'),
  }
  assert.deepEqual(usageDatePresets.map(([preset]) => [preset, rangeForPreset(preset, now).dates]), Object.entries(expected))
  assert.equal(detectDatePreset(expected.last14Days, now), 'last14Days')
  assert.equal(detectDatePreset(dates('2026-10-11', '2026-10-12'), now), null)
})

test('reopening after midnight recalculates presets and the tomorrow limit', () => {
  const yearEnd = new Date(2026, 11, 31, 23, 59)
  const nextDay = new Date(2027, 0, 1, 0, 1)
  assert.equal(latestUsageDate(yearEnd), '2027-01-01')
  assert.equal(latestUsageDate(nextDay), '2027-01-02')
  assert.deepEqual(rangeForPreset('last7Days', nextDay).dates, dates('2026-12-26', '2027-01-01'))
  assert.deepEqual(rangeForPreset('lastMonth', nextDay).dates, dates('2026-12-01', '2026-12-31'))
})
