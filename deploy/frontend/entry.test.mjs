import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { assemble } from './assemble.mjs'
import { isSetupRequired, selectFrontend } from './entry.mjs'

const pick = (path, previous) => selectFrontend(new URL(path, 'https://site.example'), previous)

test('admin entry and existing admin deep links load legacy without changing their paths', () => {
  for (const path of ['/admin', '/admin/', '/admin/dashboard', '/admin/accounts?group=3#x', '/ADMIN/settings', '/setup']) {
    assert.equal(pick(path, 'portal'), 'legacy', path)
  }
})

test('the portal remains the default even when the same tab previously opened admin', () => {
  for (const path of ['/', '/home', '/keys', '/purchase', '/login', '/administrator', '/admin-help', '/?redirect=/admin']) {
    assert.equal(pick(path, 'legacy'), 'portal', path)
  }
})

test('legacy login can refresh and provider returns keep the originating frontend', () => {
  assert.equal(pick('/login?redirect=%2Fadmin%2Fusers'), 'legacy')
  assert.equal(pick('/login?redirect=https://site.example/admin/users'), 'portal')
  assert.equal(pick('/login?redirect=//other.example/admin'), 'portal')
  assert.equal(pick('/auth/linuxdo/callback#redirect=%2Fadmin%2Fdashboard'), 'legacy')
  assert.equal(pick('/auth/dingtalk/email-completion?redirect=%2Fadmin%2Fsettings'), 'legacy')
  assert.equal(pick('/auth/wechat/callback', 'legacy'), 'legacy')
  assert.equal(pick('/auth/wechat/callback', 'portal'), 'portal')
  assert.equal(pick('/payment/result?oid=1', 'legacy'), 'legacy')
  assert.equal(pick('/payment/result?oid=1'), 'portal')
  assert.equal(pick('/auth/oauth/callback', 'legacy'), 'portal')
})

test('setup is probed only without injected settings and requires an affirmative status', async () => {
  const response = needs_setup => new Response(JSON.stringify({ code: 0, data: { needs_setup } }))
  assert.equal(await isSetupRequired({}, () => assert.fail('unexpected network request')), false)
  assert.equal(await isSetupRequired(undefined, async (url, options) => {
    assert.equal(url, '/setup/status')
    assert.equal(options.cache, 'no-store')
    assert.ok(options.signal instanceof AbortSignal)
    return response(true)
  }), true)
  assert.equal(await isSetupRequired(undefined, async () => response(false)), false)
  assert.equal(await isSetupRequired(undefined, async () => new Response('', { status: 503 })), false)
  assert.equal(await isSetupRequired(undefined, async () => new Response('<html>')), false)
})

test('combined distribution keeps shared directories, isolated assets and only one default logo', t => {
  const temp = realpathSync(tmpdir())
  const stage = mkdtempSync(join(temp, 'dual-frontend-test-'))
  t.after(() => {
    const target = realpathSync(stage)
    if (target !== stage || !target.startsWith(join(temp, 'dual-frontend-test-'))) throw new Error('Unexpected test path')
    rmSync(target, { recursive: true, force: true })
  })
  function fixture(variant, root) {
    const folder = join(stage, variant)
    const assets = join(folder, 'assets', variant)
    mkdirSync(assets, { recursive: true })
    writeFileSync(join(assets, 'app.js'), variant)
    writeFileSync(join(folder, 'logo.svg'), variant)
    writeFileSync(join(folder, 'index.html'), `<html><head><link rel="icon" href="/logo.svg"><script type="module" src="/assets/${variant}/app.js"></script></head><body><div id="${root}"></div></body></html>`)
    return folder
  }
  const legacy = fixture('legacy', 'app')
  const portal = fixture('portal', 'root')
  const dist = join(stage, 'dist')
  assemble(legacy, portal, dist)
  const html = readFileSync(join(dist, 'index.html'), 'utf8')
  assert.match(html, /<script id="release-entry"[^>]*nonce="__CSP_NONCE_VALUE__"[^>]*>/)
  for (const variant of ['legacy', 'portal']) {
    assert.match(html, new RegExp(`<template id="release-${variant}-head"><script[^>]+/assets/${variant}/app.js`))
    assert.equal(readFileSync(join(dist, 'assets', variant, 'app.js'), 'utf8'), variant)
  }
  assert.equal(readFileSync(join(dist, 'logo.svg'), 'utf8'), 'portal')

  mkdirSync(join(portal, 'assets', 'legacy'))
  writeFileSync(join(portal, 'assets', 'legacy', 'app.js'), 'conflict')
  assert.throws(() => assemble(legacy, portal, join(stage, 'conflict')), { code: 'EEXIST' })
})
