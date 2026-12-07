import assert from 'node:assert/strict'
import test from 'node:test'
import { describeRedeemActivity, formatRedeemActivityTime } from '../src/pages/user/redeem-history.ts'

const activity = (type, value, fields = {}) => ({ id: 1, type, value, code: 'ABCDEFGH-sensitive-part', status: 'used', used_at: null, created_at: '', ...fields })

test('activity keeps legacy categories, signed amounts and request units', () => {
  const cases = [
    ['balance', 10, '余额充值（兑换码）', '+$10.00', 'balanceAdded'],
    ['admin_balance', 100000000, '余额充值（管理员）', '+$100,000,000.00', 'balanceAdded'],
    ['admin_balance', -5.25, '余额扣除（管理员）', '-$5.25', 'balanceDeducted'],
    ['concurrency', 3, '并发增加（兑换码）', '+3 请求', 'concurrencyAdded'],
    ['admin_concurrency', 50, '并发增加（管理员）', '+50 请求', 'concurrencyAdded'],
    ['admin_concurrency', -5, '并发减少（管理员）', '-5 请求', 'concurrencyReduced'],
  ]
  for (const [type, value, title, amount, tone] of cases) {
    const result = describeRedeemActivity(activity(type, value), 'zh')
    assert.deepEqual([result.title, result.value, result.tone], [title, amount, tone])
  }
  assert.equal(describeRedeemActivity(activity('concurrency', 1), 'en').value, '+1 request')
  assert.equal(describeRedeemActivity(activity('concurrency', 2), 'en').value, '+2 requests')
})

test('subscription value pairs the duration and the complete group name without inventing points', () => {
  const group = { id: 12, name: '官方精品 VIP 订阅 / 90000 积分' }
  const assigned = describeRedeemActivity(activity('subscription', 1, { validity_days: 2, group }), 'zh')
  assert.equal(assigned.title, '订阅已分配')
  assert.equal(assigned.value, `2 天 - ${group.name}`)
  assert.deepEqual(assigned.groupValue, { before: '2 天 - ', name: group.name, after: '' })
  assert.equal(assigned.tone, 'subscription')
  assert.equal(describeRedeemActivity(activity('subscription', 1, { validity_days: 0 }), 'en', 'Basic').value, '1 day - Basic')
  assert.equal(describeRedeemActivity(activity('subscription', 0), 'zh').value, '—')
})

test('only masked user codes and permitted adjustment metadata reach the activity display', () => {
  const admin = describeRedeemActivity(activity('admin_concurrency', -1, { notes: '已同步当前账户并发。' }), 'zh')
  assert.equal(admin.source, '管理员调整')
  assert.equal(admin.maskedCode, undefined)
  assert.equal(admin.note, '已同步当前账户并发。')
  const code = describeRedeemActivity(activity('balance', 1, { notes: 'not adjustment metadata' }), 'zh')
  assert.equal(code.maskedCode, 'ABCDEFGH…')
  assert.equal(code.source, undefined)
  assert.equal(code.note, undefined)
  assert.equal(describeRedeemActivity(activity('subscription', 30, { code: 'short' }), 'en').maskedCode, '••••')
})

test('activity time follows the locale and handles absent or invalid times', () => {
  assert.match(formatRedeemActivityTime('2026-11-23T01:02:03', 'zh'), /2026\/11\/23.*01:02:03/)
  assert.equal(formatRedeemActivityTime(null, 'zh'), '—')
  assert.equal(formatRedeemActivityTime('bad-date', 'en'), '—')
})
