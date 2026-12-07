import type { OAuthProvider } from './api'

const flowKey = 'sub2api_portal_oauth_flow'
const lifetime = 10 * 60_000
const providers = new Set<OAuthProvider>(['github', 'google', 'linuxdo', 'dingtalk', 'wechat', 'oidc'])

type OAuthFlow = { provider: OAuthProvider; purpose: 'login' | 'bind'; uid?: number; referral?: string; at: number }

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return typeof value === 'string' && providers.has(value as OAuthProvider)
}

// Only flow metadata. Authorization codes, access tokens and pending cookies are never stored here.
export function rememberOAuthFlow(provider: string, purpose: OAuthFlow['purpose'], uid?: number, referral?: string) {
  if (!isOAuthProvider(provider)) return
  try { sessionStorage.setItem(flowKey, JSON.stringify({ provider, purpose, uid, referral: purpose === 'login' ? referral?.trim().slice(0, 128) || undefined : undefined, at: Date.now() } satisfies OAuthFlow)) }
  catch { /* Server cookie exchange remains available when storage is disabled. */ }
}

export function readOAuthFlow(): OAuthFlow | null {
  try {
    const flow = JSON.parse(sessionStorage.getItem(flowKey) ?? 'null') as OAuthFlow | null
    if (!flow || !isOAuthProvider(flow.provider) || !['login', 'bind'].includes(flow.purpose)) return null
    const age = Date.now() - flow.at
    return age >= 0 && age <= lifetime ? flow : null
  } catch { return null }
}

export function clearOAuthFlow() {
  try { sessionStorage.removeItem(flowKey) } catch { /* Optional metadata. */ }
}
