import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'

import { queryClient } from '@/lib/query-client'
import { authAPI, type CurrentUser, type RunMode } from '@/services/api'
import { queryKeys } from '@/services/query-keys'
import { AUTH_STORAGE_KEYS, clearAuthStorage, getAuthToken, getRefreshToken, getStoredSessionId, getStoredUser, getTokenExpiresAt, refreshAuthTokens, saveAuthResponse, saveAuthUser, setActiveSessionMarker, setSessionEpoch, setSessionObservers, type SessionTokens } from '@/services/request'
import { useAppStore } from './app-store'

function storeUserQuery(user: CurrentUser, epoch: number) {
  queryClient.setQueryData(queryKeys.user({
    epoch,
    userId: user.id,
    locale: useAppStore.getState().locale,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  }), user)
}
import { usePaymentStore } from './payment-store'
import type { AuthResponse, User } from '@/types'

const PENDING_KEY = 'pending_auth_session'

export interface PendingAuthSession {
  token: string
  token_field: 'pending_auth_token' | 'pending_oauth_token'
  provider: string
  redirect?: string
  adoption_required?: boolean
  suggested_display_name?: string
  suggested_avatar_url?: string
}

interface AuthState {
  status: 'initializing' | 'authenticated' | 'anonymous'
  epoch: number
  user: CurrentUser | null
  runMode: RunMode
  pendingAuthSession: PendingAuthSession | null
  establishSession: (response: AuthResponse) => void
  adoptOAuthSession: (tokens: SessionTokens) => Promise<User>
  setPendingAuthSession: (pending: PendingAuthSession | null) => void
  acceptCurrentUser: (user: CurrentUser, requestEpoch: number) => void
  clearSession: (preservePending?: boolean) => void
  logout: () => Promise<void>
}

function pendingFromStorage(): PendingAuthSession | null {
  try {
    const pending: unknown = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null')
    if (typeof pending === 'object' && pending !== null && 'provider' in pending && typeof pending.provider === 'string' && pending.provider) {
      return pending as PendingAuthSession
    }
  } catch {
    // Invalid or inaccessible storage has no pending flow to resume.
  }
  return null
}

function savedUser(): CurrentUser | null {
  try {
    const user: unknown = JSON.parse(getStoredUser() ?? 'null')
    if (user && typeof user === 'object' && 'id' in user && typeof user.id === 'number' && user.id > 0 && 'role' in user && (user.role === 'user' || user.role === 'admin')) {
      return user as CurrentUser
    }
  } catch {
    // The backend is authoritative during restoration.
  }
  return null
}

let activeMarker: string | null = null
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let initialized = false

function scheduleRefresh(delay?: number) {
  clearTimeout(refreshTimer)
  refreshTimer = undefined
  const expiresAt = getTokenExpiresAt()
  if (useAuthStore.getState().status !== 'authenticated' || !expiresAt || !getRefreshToken()) return
  const epoch = useAuthStore.getState().epoch
  const remaining = expiresAt - Date.now()
  const wait = delay ?? Math.max(1000, remaining - Math.min(120_000, Math.max(1000, remaining / 2)))
  refreshTimer = setTimeout(() => {
    if (useAuthStore.getState().epoch !== epoch) return
    void refreshAuthTokens().catch(() => {
      if (useAuthStore.getState().epoch === epoch) scheduleRefresh(30_000)
    })
  }, Math.min(wait, 2_147_483_647))
}

function transitionEpoch(previous: number): number {
  const next = previous + 1
  setSessionEpoch(next)
  clearTimeout(refreshTimer)
  usePaymentStore.getState().reset()
  const queryKey = queryKeys.session(previous)
  void queryClient.cancelQueries({ queryKey })
  queryClient.removeQueries({ queryKey })
  const cache = queryClient.getMutationCache()
  for (const mutation of cache.getAll()) {
    if (mutation.options.mutationKey?.[0] === 'private' && mutation.options.mutationKey[1] === previous) cache.remove(mutation)
  }
  return next
}

export const useAuthStore = create<AuthState>()(immer((set, get) => ({
  status: 'initializing',
  epoch: 0,
  user: null,
  runMode: 'standard',
  pendingAuthSession: pendingFromStorage(),
  establishSession(response) {
    const epoch = transitionEpoch(get().epoch)
    saveAuthResponse(response)
    activeMarker = getStoredSessionId()
    setActiveSessionMarker(activeMarker)
    set((draft) => {
      draft.status = 'authenticated'
      draft.epoch = epoch
      draft.user = response.user
      draft.runMode = response.user.run_mode ?? 'standard'
    })
    get().setPendingAuthSession(null)
    storeUserQuery(response.user, epoch)
    scheduleRefresh()
  },
  async adoptOAuthSession(tokens) {
    const epoch = transitionEpoch(get().epoch)
    saveAuthResponse(tokens)
    activeMarker = getStoredSessionId()
    setActiveSessionMarker(activeMarker)
    set((draft) => {
      draft.status = 'initializing'
      draft.epoch = epoch
      draft.user = null
    })
    try {
      const user = await authAPI.getCurrentUser()
      if (get().epoch !== epoch) throw new Error('Authentication session changed.')
      get().acceptCurrentUser(user, epoch)
      storeUserQuery(user, get().epoch)
      get().setPendingAuthSession(null)
      return user
    } catch (error) {
      if (get().epoch === epoch) get().clearSession(true)
      throw error
    }
  },
  setPendingAuthSession(pending) {
    set((draft) => { draft.pendingAuthSession = pending })
    try {
      if (pending) localStorage.setItem(PENDING_KEY, JSON.stringify(pending))
      else localStorage.removeItem(PENDING_KEY)
    } catch {
      // The current tab can still complete the flow without storage.
    }
  },
  acceptCurrentUser(user, requestEpoch) {
    if (get().epoch !== requestEpoch || !getAuthToken()) return
    const former = get().user
    const epoch = former && (former.id !== user.id || former.role !== user.role) ? transitionEpoch(requestEpoch) : requestEpoch
    saveAuthUser(user)
    set((draft) => {
      draft.status = 'authenticated'
      draft.epoch = epoch
      draft.user = user
      draft.runMode = user.run_mode ?? 'standard'
    })
    scheduleRefresh()
  },
  clearSession(preservePending = false) {
    const epoch = transitionEpoch(get().epoch)
    clearAuthStorage()
    activeMarker = null
    setActiveSessionMarker(activeMarker)
    set((draft) => {
      draft.status = 'anonymous'
      draft.epoch = epoch
      draft.user = null
      draft.runMode = 'standard'
    })
    if (!preservePending) get().setPendingAuthSession(null)
  },
  async logout() {
    const refreshToken = getRefreshToken()
    get().clearSession()
    try {
      await authAPI.logout(refreshToken)
    } catch {
      // The browser session has already ended. A server retry is not automatic.
    }
  },
})))

async function restoreSession(epoch: number) {
  const auth = useAuthStore.getState()
  if (!getAuthToken()) {
    if (auth.epoch === epoch) useAuthStore.setState({ status: 'anonymous' })
    return
  }
  try {
    const user = await authAPI.getCurrentUser()
    const state = useAuthStore.getState()
    if (state.epoch !== epoch) return
    state.acceptCurrentUser(user, epoch)
    storeUserQuery(user, useAuthStore.getState().epoch)
  } catch (error) {
    const state = useAuthStore.getState()
    if (state.epoch !== epoch) return
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
    if (status === 401) {
      state.clearSession(true)
      return
    }
    const cached = status === 403 ? null : savedUser()
    if (cached) state.acceptCurrentUser(cached, epoch)
    else useAuthStore.setState({ status: 'anonymous' })
  }
}

export function initializeAuth() {
  if (initialized) return
  initialized = true
  activeMarker = getStoredSessionId()
  setActiveSessionMarker(activeMarker)
  setSessionObservers(() => {
    useAuthStore.getState().clearSession(true)
    try { sessionStorage.setItem('auth_expired', '1') } catch { /* Storage may be disabled. */ }
  }, () => scheduleRefresh())
  void restoreSession(useAuthStore.getState().epoch)

  globalThis.addEventListener?.('storage', (event: StorageEvent) => {
    if (event.key !== null && event.key !== AUTH_STORAGE_KEYS[4] && event.key !== AUTH_STORAGE_KEYS[1]) return
    const nextMarker = getStoredSessionId()
    if (nextMarker === activeMarker && getAuthToken() && savedUser()?.id === useAuthStore.getState().user?.id) {
      scheduleRefresh()
      return
    }
    if (event.key === AUTH_STORAGE_KEYS[1] && nextMarker !== null) return
    activeMarker = nextMarker
    setActiveSessionMarker(activeMarker)
    const epoch = transitionEpoch(useAuthStore.getState().epoch)
    useAuthStore.setState({ status: getAuthToken() ? 'initializing' : 'anonymous', epoch, user: null, runMode: 'standard' })
    if (getAuthToken()) void restoreSession(epoch)
  })
}
