import assert from 'node:assert/strict'
import test from 'node:test'
import { formatLocale, getTranslator, isLocale, messagePlaceholders, supportedLocales } from '../src/i18n/index.ts'
import en from '../src/i18n/locales/en.ts'
import zh from '../src/i18n/locales/zh.ts'

test('both catalogs have the same message keys and named placeholders', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const [key, message] of Object.entries(en)) {
    assert.ok(message.trim() && zh[key].trim(), `Missing translation for ${key}`)
    assert.deepEqual(messagePlaceholders(zh[key]), messagePlaceholders(message), key)
  }
})

test('interpolation preserves IDs, literal replacement characters, and leading zeros', () => {
  for (const locale of supportedLocales) {
    const text = getTranslator(locale)
    for (const name of [1234567890, '000071', 'A$&{name}<测试>']) {
      assert.equal(text('app.documentTitle', { name }), text('app.documentTitle').replace('{name}', () => String(name)))
    }
    assert.equal(text('app.documentTitle', {}), text('app.documentTitle'))
    assert.equal(text('app.documentTitle', Object.create({ name: 'inherited' })), text('app.documentTitle'))
  }
})

test('only supported stored locales map to the expected display formats', () => {
  assert.equal(formatLocale('zh'), 'zh-CN')
  assert.equal(formatLocale('en'), 'en-US')
  for (const locale of supportedLocales) assert.ok(isLocale(locale))
  assert.equal(isLocale('fr'), false)
  assert.equal(isLocale(null), false)
})
