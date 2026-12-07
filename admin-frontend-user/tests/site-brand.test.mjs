import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { URL } from 'node:url'
import { runInNewContext } from 'node:vm'

const script = await readFile(new URL('../public/portal-bootstrap.js', import.meta.url), 'utf8')
const cacheKey = 'portal.site-name.v1'

function runStartup({ locale = 'en', theme = 'light', cache, injected, storageDisabled = false } = {}) {
  const attributes = new Set()
  let label, apply, observing = false
  const storage = new Map(cache === undefined ? [] : [[cacheKey, cache]])
  const document = {
    documentElement: { lang: '', classList: { toggle: (key, value) => value ? attributes.add(key) : attributes.delete(key) } },
    querySelector: () => label,
    addEventListener() {},
  }
  const window = {
    localStorage: { getItem: (key) => ({ sub2api_locale: locale, theme })[key] },
    get sessionStorage() {
      if (storageDisabled) throw new Error('Storage disabled')
      return { getItem: (key) => storage.get(key), setItem: (key, name) => storage.set(key, name), removeItem: (key) => storage.delete(key) }
    },
  }
  class MutationObserver {
    constructor(callback) { apply = callback }
    observe() { observing = true }
    disconnect() { observing = false }
  }
  runInNewContext(script, { document, window, navigator: { language: 'en' }, MutationObserver })
  assert.equal(observing, true)
  // The document's early script runs before Go's head injection and the body both exist.
  if (injected !== undefined) window.__APP_CONFIG__ = { site_name: injected }
  label = { textContent: '' }
  apply()
  assert.equal(observing, false)
  return { label: label.textContent, title: document.title, cache: storage.get(cacheKey), lang: document.documentElement.lang, dark: attributes.has('dark') }
}

test('startup uses translated names when no settings are known, and the current tab cache on refresh', () => {
  assert.deepEqual(runStartup(), { label: 'User Portal', title: 'User Portal · AI API Gateway', cache: undefined, lang: 'en', dark: false })
  assert.deepEqual(runStartup({ locale: 'zh', theme: 'dark', cache: 'Acme Gateway' }), {
    label: 'Acme Gateway', title: 'Acme Gateway · AI API 网关', cache: 'Acme Gateway', lang: 'zh', dark: true,
  })
})

test('injected names override a stale cache and are displayed as text, even without storage', () => {
  const name = '星海 & "Cloud" <Gateway>'
  const result = runStartup({ cache: 'Old Brand', injected: ` ${name} ` })
  assert.equal(result.label, name)
  assert.equal(result.title, `${name} · AI API Gateway`)
  assert.equal(result.cache, name)
  assert.equal(runStartup({ injected: name, storageDisabled: true }).label, name)
  assert.equal(runStartup({ injected: '   ', cache: name }).cache, undefined)
  assert.equal(runStartup({ injected: '   ', cache: name, locale: 'zh' }).label, '用户门户')
})

test('live names replace startup names without regressing on locale placeholders', async (t) => {
  const store = new Map([[cacheKey, 'Cached']])
  globalThis.window = { sessionStorage: { getItem: (key) => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) } }
  t.after(() => { delete globalThis.window })
  const { resolveSiteName, rememberSiteName } = await import('../src/lib/site-brand.ts')
  const fallback = 'User Portal'
  assert.equal(resolveSiteName(undefined, fallback), 'Cached')
  assert.equal(resolveSiteName('Injected', fallback, true), 'Injected')
  rememberSiteName(' New Brand ')
  assert.equal(store.get(cacheKey), 'New Brand')
  assert.equal(resolveSiteName('Injected', fallback, true), 'New Brand')
  assert.equal(resolveSiteName('', fallback), fallback)
  rememberSiteName('')
  assert.equal(store.has(cacheKey), false)
  assert.equal(resolveSiteName(undefined, fallback), fallback)
  assert.equal(resolveSiteName('Injected', '用户门户', true), '用户门户')
})
