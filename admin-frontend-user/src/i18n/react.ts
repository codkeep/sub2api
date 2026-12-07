import { getTranslator, type Locale } from '@/i18n'
import { useAppStore } from '@/stores/app-store'

export function useTranslation() {
  const locale = useAppStore((state) => state.locale)
  return getTranslator(locale)
}

export function currentLocale(): Locale {
  return useAppStore.getState().locale
}

export function currentTranslator() {
  return getTranslator(currentLocale())
}
