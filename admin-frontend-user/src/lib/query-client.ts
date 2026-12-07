import { QueryClient } from '@tanstack/react-query'

import type { ApiError } from '@/types'

function requestError(error: unknown): Partial<ApiError> {
  return typeof error === 'object' && error !== null ? error as Partial<ApiError> : {}
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry(failureCount, error) {
        const { status, retry_after_seconds: retryAfter, code } = requestError(error)
        if (failureCount >= 2 || code === 'ERR_CANCELED' || code === 'AUTH_SESSION_CHANGED') return false
        if (status === 429) return failureCount === 0 && (retryAfter ?? 5) <= 30
        return status === 0 || status === 408 || (typeof status === 'number' && status >= 500)
      },
      retryDelay(attempt, error) {
        const { status, retry_after_seconds: retryAfter } = requestError(error)
        if (status === 429) return Math.max(1, retryAfter ?? 5) * 1000
        return Math.min(1000 * 2 ** attempt, 5000)
      },
    },
    mutations: { retry: false },
  },
})
