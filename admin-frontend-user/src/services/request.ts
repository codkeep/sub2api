import axios, { type AxiosInstance, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios'
import type { MessageKey } from '@/i18n'
import { currentTranslator } from '@/i18n/react'
import { getUserTimezone, useAppStore } from '@/stores/app-store'
import type { ApiError } from '@/types'

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
export const AUTH_STORAGE_KEYS = ['auth_token', 'refresh_token', 'auth_user', 'token_expires_at', 'sub2api_portal_session'] as const
const [TOKEN, REFRESH, USER, EXPIRES, SESSION] = AUTH_STORAGE_KEYS
const REFRESH_TIMEOUT = 30_000

export interface SessionTokens {
  access_token: string
  refresh_token?: string
  expires_in?: number
  token_type?: string
}

type RequestAuth = 'required' | 'optional' | 'public'
export type PanelRequestConfig<D = unknown> = AxiosRequestConfig<D> & { panelAuth?: RequestAuth }
type PanelInternalConfig = InternalAxiosRequestConfig & {
  panelAuth?: RequestAuth
  sessionEpoch?: number
  sessionMarker?: string | null
  replayed?: boolean
}

let sessionEpoch = 0
let activeSessionMarker: string | null = null
let volatile: Partial<Record<(typeof AUTH_STORAGE_KEYS)[number], string | null>> = {}
let onSessionExpired: (() => void) | undefined
let onTokensRefreshed: (() => void) | undefined
let refreshFlight: { epoch: number; promise: Promise<SessionTokens> } | undefined

function read(key: (typeof AUTH_STORAGE_KEYS)[number]): string | null {
  if (key in volatile) return volatile[key] ?? null
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: (typeof AUTH_STORAGE_KEYS)[number], value: string | null) {
  try {
    if (!globalThis.localStorage) throw new Error('Storage unavailable')
    if (value === null) globalThis.localStorage.removeItem(key)
    else globalThis.localStorage.setItem(key, value)
    delete volatile[key]
  } catch {
    volatile = { ...volatile, [key]: value }
  }
}

export function getAuthToken() { return read(TOKEN) }
export function getRefreshToken() { return read(REFRESH) }
export function getStoredUser() { return read(USER) }
export function getStoredSessionId() { return read(SESSION) }
export function getTokenExpiresAt() { return Number(read(EXPIRES)) || null }
export function getSessionEpoch() { return sessionEpoch }
export function setSessionEpoch(epoch: number) { sessionEpoch = epoch }
export function setActiveSessionMarker(marker: string | null) { activeSessionMarker = marker }
export function setSessionObservers(expired: () => void, refreshed: () => void) {
  onSessionExpired = expired
  onTokensRefreshed = refreshed
}

function persistTokens(tokens: SessionTokens) {
  write(TOKEN, tokens.access_token)
  write(EXPIRES, tokens.expires_in ? String(Date.now() + tokens.expires_in * 1000) : null)
  write(REFRESH, tokens.refresh_token || null)
}

export function saveAuthResponse(response: SessionTokens & { user?: unknown }): void {
  write(USER, response.user === undefined ? null : JSON.stringify(response.user))
  persistTokens(response)
  const marker = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${sessionEpoch}-${Math.random()}`
  write(SESSION, marker)
}

export function saveAuthUser(user: unknown): void { write(USER, JSON.stringify(user)) }
export function clearAuthStorage(): void {
  for (const key of AUTH_STORAGE_KEYS) write(key, null)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function normalizeError(value: unknown, status: number, retryAfter?: unknown): ApiError {
  const data = record(value)
  const message = [data.message, data.detail].find((item): item is string => typeof item === 'string' && item.length > 0)
  const retrySeconds = typeof retryAfter === 'string' && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : undefined
  return {
    status,
    code: typeof data.code === 'string' || typeof data.code === 'number' ? data.code : undefined,
    get message() { return message ?? currentTranslator()(status === 0 ? 'request.connectionFailed' : 'common.requestFailed') },
    reason: typeof data.reason === 'string' ? data.reason : undefined,
    metadata: data.metadata && typeof data.metadata === 'object' ? record(data.metadata) : undefined,
    retry_after_seconds: Number.isSafeInteger(retrySeconds) ? retrySeconds : undefined,
  }
}

function clientError(status: number, code: string, key: MessageKey): ApiError {
  return { status, code, get message() { return currentTranslator()(key) } }
}

function staleSession(): ApiError {
  return clientError(401, 'AUTH_SESSION_CHANGED', 'request.sessionChanged')
}

function persistedUserId(): unknown {
  try { return record(JSON.parse(getStoredUser() ?? 'null')).id ?? null } catch { return null }
}

export function refreshAuthTokens(failedAccessToken?: string): Promise<SessionTokens> {
  const epoch = sessionEpoch
  if (refreshFlight?.epoch === epoch) return refreshFlight.promise
  const refreshToken = getRefreshToken()
  const accessToken = getAuthToken()
  const identity = persistedUserId()
  const marker = getStoredSessionId()
  if (marker !== activeSessionMarker) return Promise.reject(staleSession())
  if (!refreshToken) return Promise.reject(clientError(401, 'TOKEN_REFRESH_FAILED', 'request.sessionExpired'))

  const sameSession = () => epoch === sessionEpoch && identity === persistedUserId() && marker === getStoredSessionId()
  const adoptPeerTokens = (): SessionTokens | undefined => {
    if (!sameSession()) throw staleSession()
    const nextToken = getAuthToken()
    const nextRefresh = getRefreshToken()
    const expiresAt = getTokenExpiresAt()
    if (!nextToken || !nextRefresh || !expiresAt || expiresAt <= Date.now()) return
    if (nextRefresh === refreshToken && (!failedAccessToken || nextToken === failedAccessToken)) return
    onTokensRefreshed?.()
    return { access_token: nextToken, refresh_token: nextRefresh, expires_in: Math.ceil((expiresAt - Date.now()) / 1000) }
  }

  const refresh = async (coordinated: boolean): Promise<SessionTokens> => {
    const peer = adoptPeerTokens()
    if (peer) return peer
    const requestStarted = Date.now()
    try {
      const { data } = await axios.post<unknown>(`${API_BASE_URL}/auth/refresh`, { refresh_token: refreshToken }, {
        withCredentials: true,
        timeout: REFRESH_TIMEOUT,
        headers: { 'Accept-Language': useAppStore.getState().locale, 'Content-Type': 'application/json' },
      })
      if (!sameSession()) throw staleSession()
      const newer = adoptPeerTokens()
      if (newer) return newer
      if (getRefreshToken() !== refreshToken || getAuthToken() !== accessToken) throw staleSession()
      const envelope = record(data)
      if ('code' in envelope && envelope.code !== 0) throw normalizeError(data, 401)
      const body = record('code' in envelope ? envelope.data : data)
      if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string' || typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in) || body.expires_in <= 0) {
        throw clientError(502, 'INVALID_REFRESH_RESPONSE', 'request.sessionRefreshFailed')
      }
      const tokens = { access_token: body.access_token, refresh_token: body.refresh_token, expires_in: body.expires_in }
      persistTokens(tokens)
      onTokensRefreshed?.()
      return tokens
    } catch (error) {
      const normalized = axios.isAxiosError(error)
        ? normalizeError(error.response?.data, error.response?.status ?? 0, error.response?.headers['retry-after'])
        : error
      const status = record(normalized).status
      if (status === 400 || status === 401 || status === 403) {
        const deadline = coordinated ? Date.now() : requestStarted + REFRESH_TIMEOUT + 1000
        let peerTokens = adoptPeerTokens()
        while (!peerTokens && Date.now() < deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, 50))
          peerTokens = adoptPeerTokens()
        }
        if (peerTokens) return peerTokens
        if (sameSession()) onSessionExpired?.()
      }
      throw normalized
    }
  }

  const locks = globalThis.navigator?.locks
  const promise: Promise<SessionTokens> = locks
    ? Promise.resolve(locks.request('sub2api-auth-token-refresh', () => refresh(true)))
    : refresh(false)
  const flight = { epoch, promise }
  refreshFlight = flight
  const clear = () => { if (refreshFlight === flight) refreshFlight = undefined }
  void promise.then(clear, clear)
  return promise
}

export const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
})

const userPanelPath = /^\/(?:auth\/(?:me|revoke-all-sessions|oauth\/bind-token)(?:\/|$)|user(?:\/|$)|keys(?:\/|$)|groups\/(?:available|rates)(?:\/|$)|channels\/available(?:\/|$)|usage(?:\/|$)|announcements(?:\/|$)|redeem(?:\/|$)|subscriptions(?:\/|$)|channel-monitors(?:\/|$)|payment\/(?!public(?:\/|$)|webhook(?:\/|$)))/

function defaultAuthMode(path: string): RequestAuth {
  if (path === '/model-plaza') return 'optional'
  if ((path.startsWith('/auth/') && !userPanelPath.test(path)) || path.startsWith('/settings/') || path.startsWith('/payment/public/')) return 'public'
  return 'required'
}

apiClient.interceptors.request.use((request) => {
  const config = request as PanelInternalConfig
  const target = config.url ?? ''
  if (/^\s*(?:[a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(target)) {
    throw clientError(0, 'INVALID_PANEL_URL', 'common.requestFailed')
  }
  const path = `/${target.replace(/^\/+/, '')}`.split(/[?#]/, 1)[0].replace(/^\/api\/v1(?=\/|$)/, '')
  const mode = config.panelAuth ?? defaultAuthMode(path)
  const marker = getStoredSessionId()
  if (config.sessionEpoch !== undefined && (config.sessionEpoch !== sessionEpoch || config.sessionMarker !== marker)) throw staleSession()
  config.panelAuth = mode
  const token = getAuthToken()
  if (mode !== 'public' && token) {
    if (marker !== activeSessionMarker) throw staleSession()
    config.sessionEpoch = sessionEpoch
    config.sessionMarker = marker
    config.headers.set('Authorization', `Bearer ${token}`)
  }
  config.headers.set('Accept-Language', useAppStore.getState().locale)
  if (userPanelPath.test(path)) config.headers.set('X-User-UI-Request', '1')
  if (config.method?.toLowerCase() === 'get') config.params = { timezone: getUserTimezone(), ...config.params }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) config.headers.delete('Content-Type')
  return config
})

apiClient.interceptors.response.use((response) => {
  const config = response.config as PanelInternalConfig
  if (config.sessionEpoch !== undefined && (config.sessionEpoch !== sessionEpoch || config.sessionMarker !== getStoredSessionId())) throw staleSession()
  const payload = record(response.data)
  if ('code' in payload) {
    if (payload.code !== 0) throw normalizeError(payload, response.status)
    response.data = payload.data
  }
  return response
}, async (error: unknown) => {
  if (!axios.isAxiosError(error) || axios.isCancel(error)) throw error
  const config = error.config as PanelInternalConfig | undefined
  if (config?.sessionEpoch !== undefined && (config.sessionEpoch !== sessionEpoch || config.sessionMarker !== getStoredSessionId())) throw staleSession()
  if (error.response?.status === 401 && config?.sessionEpoch !== undefined) {
    if (!config.replayed && getRefreshToken()) {
      const authorization = config.headers.get('Authorization')
      const failedToken = typeof authorization === 'string' ? authorization.replace(/^Bearer /i, '') : undefined
      await refreshAuthTokens(failedToken)
      if (config.sessionEpoch !== sessionEpoch) throw staleSession()
      if (config.signal?.aborted) throw new axios.CanceledError()
      config.replayed = true
      return apiClient(config)
    }
    onSessionExpired?.()
  }
  throw normalizeError(error.response?.data, error.response?.status ?? 0, error.response?.headers['retry-after'])
})

export function buildGatewayUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`
  const gatewayBase = (import.meta.env.VITE_GATEWAY_BASE_URL || '').replace(/\/$/, '')
  if (gatewayBase) return `${gatewayBase}${suffix}`
  try {
    return `${new URL(API_BASE_URL, window.location.origin).origin}${suffix}`
  } catch {
    return suffix
  }
}
