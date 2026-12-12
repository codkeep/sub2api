import { extractApiErrorCode, extractApiErrorMessage } from '@/utils/apiError'

const errorKeys: Readonly<Record<string, string>> = {
  OPENAI_BATCH_OAUTH_CLOUDFLARE_CHALLENGE: 'cloudflareChallenge',
  OPENAI_BATCH_OAUTH_HTTP_ERROR: 'httpRejected',
  OPENAI_BATCH_OAUTH_RATE_LIMITED: 'rateLimited',
  OPENAI_BATCH_OAUTH_INVALID_CREDENTIALS: 'invalidCredentials',
  OPENAI_BATCH_OAUTH_INVALID_TOTP: 'invalidTotp',
  OPENAI_BATCH_OAUTH_NETWORK_ERROR: 'networkError',
  OPENAI_BATCH_OAUTH_SESSION_INIT_FAILED: 'sessionInitFailed',
  OPENAI_BATCH_OAUTH_INVALID_RESPONSE: 'invalidResponse',
  OPENAI_BATCH_OAUTH_PROXY_INVALID: 'proxyInvalid',
  OPENAI_BATCH_OAUTH_CURL_UNAVAILABLE: 'curlUnavailable'
}

// Only trust fixed public codes, not upstream HTML or arbitrary error text, to
// identify a challenge. The exact legacy pair supports older HTTP-only servers.
export function oauthJsonErrorMessage(
  error: unknown,
  translate: (key: string) => string,
  fallback: string
): string {
  const code = extractApiErrorCode(error)
  const key = code && Object.prototype.hasOwnProperty.call(errorKeys, code) ? errorKeys[code] : undefined
  if (key) return translate(`admin.oauthJson.errors.${key}`)
  const message = extractApiErrorMessage(error, fallback)
  if (code === 'OPENAI_BATCH_OAUTH_LOGIN_FAILED' && message === 'OpenAI HTTP session was challenged by Cloudflare') {
    return translate('admin.oauthJson.errors.cloudflareChallenge')
  }
  return message
}
