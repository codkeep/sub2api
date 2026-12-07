import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppStore, getUserTimezone } from '@/stores/app-store'
import { useAuthStore } from '@/stores/auth-store'
import type { KeyGroup, PublicSettings } from '@/types'
import { api, authAPI, getPanel } from './api'
import { queryKeys, type QueryPart, type UserQueryContext } from './query-keys'

export function useUserQueryContext(): UserQueryContext {
  const epoch = useAuthStore((state) => state.epoch)
  const userId = useAuthStore((state) => state.user?.id ?? null)
  const locale = useAppStore((state) => state.locale)
  return { epoch, userId, locale, timezone: getUserTimezone() }
}

interface PanelQueryOptions<T> {
  enabled?: boolean
  staleTime?: number
  gcTime?: number
  keepPreviousPage?: boolean
  refetchOnWindowFocus?: boolean
  refetchInterval?: number | false | ((data: T | undefined) => number | false)
}

export function usePanelQuery<T>(
  domain: string,
  parts: readonly QueryPart[],
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: PanelQueryOptions<T> = {},
) {
  const context = useUserQueryContext()
  const status = useAuthStore((state) => state.status)
  const { keepPreviousPage, refetchInterval, ...queryOptions } = options
  return useQuery<T>({
    ...queryOptions,
    queryKey: queryKeys.private(context, domain, ...parts),
    queryFn: ({ signal }) => fetcher(signal),
    enabled: status === 'authenticated' && context.userId !== null && options.enabled !== false,
    placeholderData: keepPreviousPage ? (previous, previousQuery) => {
      const oldKey = previousQuery?.queryKey
      if (oldKey?.[1] !== context.epoch || oldKey[2] !== context.userId || oldKey[3] !== context.locale || oldKey[4] !== context.timezone) return undefined
      return previous
    } : undefined,
    refetchInterval: typeof refetchInterval === 'function' ? (query) => refetchInterval(query.state.data) : refetchInterval,
    refetchIntervalInBackground: false,
  })
}

export function usePanelMutation<T, V>(
  mutation: (variables: V) => Promise<T>,
  invalidateDomains: readonly string[] = [],
) {
  const context = useUserQueryContext()
  const client = useQueryClient()
  const { epoch, userId } = context
  const isCurrentSession = () => {
    const state = useAuthStore.getState()
    return state.status === 'authenticated' && state.epoch === epoch && state.user?.id === userId
  }
  return useMutation({
    mutationKey: queryKeys.session(epoch, userId ?? undefined),
    async mutationFn(variables: V) {
      if (!isCurrentSession()) throw new Error('Authentication session changed.')
      const result = await mutation(variables)
      if (!isCurrentSession()) throw new Error('Authentication session changed.')
      return result
    },
    onSuccess: () => {
      if (!isCurrentSession() || !invalidateDomains.length) return
      return client.invalidateQueries({
        queryKey: queryKeys.session(epoch, userId ?? undefined),
        predicate: (query) => typeof query.queryKey[5] === 'string' && invalidateDomains.includes(query.queryKey[5]),
      })
    },
  })
}

export function useRedeemMutation() {
  return usePanelMutation(api.redeem, ['redeem-history', 'current-user', 'profile', 'subscriptions', 'dashboard', 'affiliate'])
}

function getInjectedSettings(): PublicSettings | undefined {
  const value = typeof window === 'undefined' ? undefined : window.__APP_CONFIG__
  return value && typeof value.site_name === 'string' ? value : undefined
}

export function usePublicSettingsQuery() {
  const locale = useAppStore((state) => state.locale)
  return useQuery<PublicSettings>({
    queryKey: queryKeys.publicSettings(locale, getUserTimezone()),
    queryFn: ({ signal }) => authAPI.getPublicSettings(signal),
    placeholderData: getInjectedSettings(),
    staleTime: 5 * 60_000,
  })
}

export function useTotpStatusQuery(enabled = true) {
  return usePanelQuery('totp', ['status'], (signal) => getPanel<{ feature_enabled: boolean; enabled: boolean; enabled_at?: number }>('/user/totp/status', { signal }), { enabled })
}

export function useCurrentUserQuery(enabled = true, poll = false) {
  const { epoch } = useUserQueryContext()
  return usePanelQuery('current-user', [], async (signal) => {
    const user = await authAPI.getCurrentUser(signal)
    if (!signal.aborted) useAuthStore.getState().acceptCurrentUser(user, epoch)
    return user
  }, { enabled, staleTime: 60_000, refetchInterval: poll ? 60_000 : false, refetchOnWindowFocus: poll })
}

export function useAvailableGroupsQuery(enabled = true) {
  return usePanelQuery('groups', ['available'], api.availableGroups<KeyGroup[]>, { enabled, staleTime: 60_000 })
}

export function useActiveSubscriptionsQuery(enabled = true) {
  return usePanelQuery('subscriptions', ['active'], api.activeSubscriptions, {
    enabled, staleTime: 60_000, refetchInterval: 5 * 60_000, refetchOnWindowFocus: true,
  })
}

export function useSubscriptionProgressQuery(enabled: boolean) {
  return usePanelQuery('subscriptions', ['progress'], api.subscriptionProgress, { enabled, staleTime: 60_000 })
}

export function useAnnouncementsQuery(enabled = true) {
  return usePanelQuery('announcements', [], api.announcements, {
    enabled, staleTime: 20 * 60_000, refetchOnWindowFocus: true,
  })
}
