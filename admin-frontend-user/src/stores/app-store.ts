import { isLocale, type Locale } from '@/i18n'
import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'

export type { Locale } from '@/i18n'
export type Theme = 'light' | 'dark'
export type ThemePreference = Theme | 'system'

const systemThemeQuery = '(prefers-color-scheme: dark)'

function readPreference(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function savePreference(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // The in-memory preference applies when storage is unavailable.
  }
}

function initialLocale(): Locale {
  const saved = readPreference('sub2api_locale')
  if (isLocale(saved)) return saved
  return globalThis.navigator?.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

function initialThemePreference(): ThemePreference {
  const saved = readPreference('theme')
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

function resolveTheme(preference: ThemePreference): Theme {
  if (preference !== 'system') return preference
  return globalThis.matchMedia?.(systemThemeQuery).matches ? 'dark' : 'light'
}

export function applyAppPreferences(locale: Locale, theme: Theme) {
  if (typeof document === 'undefined') return
  document.documentElement.lang = locale
  document.documentElement.classList.toggle('dark', theme === 'dark')
}

interface AppState {
  locale: Locale
  theme: Theme
  themePreference: ThemePreference
  sidebar: { collapsed: boolean; mobileOpen: boolean }
  setLocale: (locale: Locale) => void
  setTheme: (preference: ThemePreference) => void
  toggleTheme: () => void
  setSidebarCollapsed: (collapsed: boolean) => void
  setMobileOpen: (open: boolean) => void
}

const savedTheme = initialThemePreference()

export const useAppStore = create<AppState>()(immer((set, get) => ({
  locale: initialLocale(),
  theme: resolveTheme(savedTheme),
  themePreference: savedTheme,
  sidebar: { collapsed: false, mobileOpen: false },
  setLocale(locale) {
    set((draft) => { draft.locale = locale })
    savePreference('sub2api_locale', locale)
    applyAppPreferences(locale, get().theme)
  },
  setTheme(preference) {
    const theme = resolveTheme(preference)
    set({ theme, themePreference: preference })
    savePreference('theme', preference)
    applyAppPreferences(get().locale, theme)
  },
  toggleTheme() {
    get().setTheme(get().theme === 'dark' ? 'light' : 'dark')
  },
  setSidebarCollapsed(collapsed) {
    set((draft) => { draft.sidebar.collapsed = collapsed })
  },
  setMobileOpen(open) {
    set((draft) => { draft.sidebar.mobileOpen = open })
  },
})))

export function observeSystemTheme() {
  const media = globalThis.matchMedia?.(systemThemeQuery)
  if (!media) return
  const sync = () => {
    const { locale, theme: current, themePreference } = useAppStore.getState()
    if (themePreference !== 'system') return
    const theme = media.matches ? 'dark' : 'light'
    if (current === theme) return
    useAppStore.setState({ theme })
    applyAppPreferences(locale, theme)
  }
  sync()
  media.addEventListener?.('change', sync)
  return () => media.removeEventListener?.('change', sync)
}

export function getUserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
