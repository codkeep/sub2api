import { useQuery } from '@tanstack/react-query'
import { getPanel } from '@/services/api'
import { useUserQueryContext } from '@/services/query-hooks'
import { queryKeys } from '@/services/query-keys'
import { useAuthStore } from '@/stores/auth-store'
import type { PlazaResponse } from './model-plaza-pricing'

export function useModelPlaza(enabled: boolean, requireAuth = false) {
  const context = useUserQueryContext()
  const status = useAuthStore((state) => state.status)
  const hasUser = status === 'authenticated' && context.userId != null
  const canLoad = enabled && status !== 'initializing' && (!requireAuth || hasUser)
  const models = useQuery({
    queryKey: hasUser ? queryKeys.private(context, 'model-plaza') : queryKeys.public(context.locale, context.timezone, 'model-plaza'),
    enabled: canLoad,
    staleTime: 120_000,
    queryFn: ({ signal }) => getPanel<PlazaResponse>('/model-plaza', { signal, panelAuth: hasUser ? 'optional' : 'public' }),
  })
  return { context, status, hasUser, canLoad, models }
}
