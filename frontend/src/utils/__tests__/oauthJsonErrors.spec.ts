import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import { oauthJsonErrorMessage } from '@/utils/oauthJsonErrors'
import zh from '@/i18n/locales/zh/admin/oauthJson'
import en from '@/i18n/locales/en/admin/oauthJson'

const cases = [
  ['CLOUDFLARE_CHALLENGE', 'cloudflareChallenge'],
  ['HTTP_ERROR', 'httpRejected'],
  ['RATE_LIMITED', 'rateLimited'],
  ['INVALID_CREDENTIALS', 'invalidCredentials'],
  ['INVALID_TOTP', 'invalidTotp'],
  ['NETWORK_ERROR', 'networkError'],
  ['SESSION_INIT_FAILED', 'sessionInitFailed'],
  ['INVALID_RESPONSE', 'invalidResponse'],
  ['PROXY_INVALID', 'proxyInvalid'],
  ['CURL_UNAVAILABLE', 'curlUnavailable']
] as const

const translate = (key: string) => key

describe('OAuth JSON HTTP error messages', () => {
  it.each(cases)('maps %s without displaying upstream text', (code, key) => {
    const error = { code: `OPENAI_BATCH_OAUTH_${code}`, message: 'password-canary TOTP-canary cookie-canary token-canary' }
    expect(oauthJsonErrorMessage(error, translate, 'fallback')).toBe(`admin.oauthJson.errors.${key}`)
  })

  it.each(['zh', 'en'] as const)('provides all fixed messages in %s', (locale) => {
    const i18n = createI18n({ legacy: false, locale, messages: { zh: { admin: zh }, en: { admin: en } } })
    for (const [code, key] of cases) {
      const path = `admin.oauthJson.errors.${key}`
      const message = oauthJsonErrorMessage({ code: `OPENAI_BATCH_OAUTH_${code}`, message: 'secret-canary' }, i18n.global.t, 'fallback')
      expect(message).not.toBe(path)
      expect(message).not.toBe('fallback')
      expect(message).not.toContain('secret-canary')
    }
  })

  it('recognizes only the exact legacy challenge code and message pair', () => {
    const message = 'OpenAI HTTP session was challenged by Cloudflare'
    expect(oauthJsonErrorMessage({ code: 'OPENAI_BATCH_OAUTH_LOGIN_FAILED', message }, translate, 'fallback'))
      .toBe('admin.oauthJson.errors.cloudflareChallenge')
    expect(oauthJsonErrorMessage({ code: 'OTHER', message }, translate, 'fallback')).toBe(message)
    expect(oauthJsonErrorMessage({ code: 'OPENAI_BATCH_OAUTH_LOGIN_FAILED', message: '403 Cloudflare' }, translate, 'fallback'))
      .toBe('403 Cloudflare')
  })

  it.each(['UNKNOWN', '__proto__', 'constructor', 'toString'])('preserves unknown code %s behavior', (code) => {
    expect(oauthJsonErrorMessage({ code, message: 'Existing public message' }, translate, 'fallback')).toBe('Existing public message')
  })

  it('handles missing failures and reason-based HTTP errors', () => {
    expect(oauthJsonErrorMessage(undefined, translate, 'fallback')).toBe('fallback')
    expect(oauthJsonErrorMessage({ status: 403, message: 'Permission denied' }, translate, 'fallback')).toBe('Permission denied')
    expect(oauthJsonErrorMessage({ code: 403, reason: 'OPENAI_BATCH_OAUTH_HTTP_ERROR', message: 'secret-canary' }, translate, 'fallback'))
      .toBe('admin.oauthJson.errors.httpRejected')
  })
})
