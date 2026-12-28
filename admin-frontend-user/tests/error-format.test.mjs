import assert from 'node:assert/strict'
import test from 'node:test'
import { getTranslator } from '../src/i18n/index.ts'
import { localizedErrorText } from '../src/lib/error-format.ts'

test('redeem API reasons use localized messages instead of raw backend English', () => {
  assert.equal(localizedErrorText({ reason: 'REDEEM_CODE_NOT_FOUND', message: 'redeem code not found' }, getTranslator('zh')), '兑换码不存在，请检查后重试。')
  assert.equal(localizedErrorText({ reason: 'REDEEM_CODE_EXPIRED', message: 'redeem code expired' }, getTranslator('en')), 'This redemption code has expired.')
})

test('unmapped API errors keep their server message and missing messages use the generic fallback', () => {
  assert.equal(localizedErrorText({ reason: 'SOME_OTHER_ERROR', message: 'server detail' }, getTranslator('zh')), 'server detail')
  assert.equal(localizedErrorText({}, getTranslator('zh')), '请求失败，请稍后重试。')
})
