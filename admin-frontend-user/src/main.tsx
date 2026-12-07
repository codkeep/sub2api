import { QueryClientProvider } from '@tanstack/react-query'
import { lazy, StrictMode, Suspense, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from 'sonner'

import App from '@/App'
import { queryClient } from '@/lib/query-client'
import { applyAppPreferences, observeSystemTheme, useAppStore } from '@/stores/app-store'
import { initializeAuth } from '@/stores/auth-store'
import { useActiveSubscriptionsQuery, useCurrentUserQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import '@/styles/globals.css'
import '@/styles/theme.scss'

const { locale, theme } = useAppStore.getState()
applyAppPreferences(locale, theme)
initializeAuth()

const QueryDevtools = import.meta.env.DEV
  ? lazy(async () => {
      const { ReactQueryDevtools } = await import('@tanstack/react-query-devtools')
      return { default: ReactQueryDevtools }
    })
  : null

function SessionQueries() {
  const settings = usePublicSettingsQuery()
  useCurrentUserQuery(!settings.data?.backend_mode_enabled, true)
  useActiveSubscriptionsQuery(settings.isSuccess && !settings.data?.backend_mode_enabled && settings.data?.subscription_enabled !== false)
  return null
}

function PortalToasts() {
  const theme = useAppStore((state) => state.theme)
  useEffect(observeSystemTheme, [])
  return <Toaster theme={theme} richColors style={{ fontFamily: 'var(--portal-font-sans)' }} />
}

const container = document.getElementById('root')

if (!container) throw new Error('Missing React root element')

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionQueries />
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <App />
        <PortalToasts />
      </BrowserRouter>
      {QueryDevtools && (
        <Suspense fallback={null}>
          <QueryDevtools initialIsOpen={false} />
        </Suspense>
      )}
    </QueryClientProvider>
  </StrictMode>,
)
