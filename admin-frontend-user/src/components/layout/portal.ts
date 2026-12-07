import { getTranslator } from '@/i18n'
import { resolveSiteName } from '@/lib/site-brand'
import { usePublicSettingsQuery } from '@/services/queries'
import { useAppStore } from '@/stores/app-store'

export const DEFAULT_SITE_LOGO = `${import.meta.env.BASE_URL}logo.svg?v=portal-2`

export function usePortalPreferences() {
  const locale = useAppStore((state) => state.locale)
  const theme = useAppStore((state) => state.theme)
  const setLocale = useAppStore((state) => state.setLocale)
  const toggleTheme = useAppStore((state) => state.toggleTheme)
  return {
    locale,
    dark: theme === 'dark',
    setLocale,
    toggleTheme,
    text: getTranslator(locale),
  }
}

export function safeWebUrl(value: string | undefined | null, relative = false): string | undefined {
  const url = value?.trim()
  if (!url) return undefined
  const clean = [...url].every((character) => character.charCodeAt(0) >= 32 && character !== '\\')
  if (!clean) return undefined
  if (relative && /^\/(?!\/)/.test(url)) return url
  try {
    const parsed = new URL(url)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
      return parsed.href
    }
  } catch {
    return undefined
  }
  return undefined
}

export function safeReturnPath(value: string | null): string {
  if (!value || !/^\/(?!\/)/.test(value) || !safeWebUrl(value, true)) return '/dashboard'
  try {
    const parsed = new URL(value, window.location.origin)
    const decoded = decodeURIComponent(parsed.pathname)
    if (parsed.origin !== window.location.origin || !/^\/(?![/\\])/.test(decoded)) return '/dashboard'
    if (/^\/(login|register|email-verify)(?:\/|$)/.test(decoded)) return '/dashboard'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/dashboard'
  }
}

export function useSiteBrand() {
  const locale = useAppStore((state) => state.locale)
  const query = usePublicSettingsQuery()
  const settings = query.data
  const rawLogo = settings?.site_logo?.trim()
  const inlineLogo = rawLogo && /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(rawLogo) ? rawLogo : undefined
  return {
    settings,
    settingsError: query.isError && !settings,
    settingsPending: query.isPending && !settings,
    reloadSettings: query.refetch,
    name: resolveSiteName(settings?.site_name, getTranslator(locale)('app.siteFallbackName'), query.isPlaceholderData),
    liveSiteName: query.isPlaceholderData ? undefined : settings?.site_name,
    logo: inlineLogo ?? safeWebUrl(rawLogo, true) ?? DEFAULT_SITE_LOGO,
    docUrl: safeWebUrl(settings?.doc_url, true),
  }
}

export function errorMessage(error: unknown, fallback: string) {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message || fallback
  }
  return fallback
}
