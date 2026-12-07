import en from './locales/en.ts'
import zh from './locales/zh.ts'

export const supportedLocales = ['en', 'zh'] as const
export type Locale = (typeof supportedLocales)[number]
export type MessageKey = keyof typeof en
export type MessageValues = Readonly<Record<string, string | number>>
export type Translate = (key: MessageKey, values?: MessageValues) => string

const catalogs = { en, zh } satisfies Record<Locale, Record<MessageKey, string>>
export const localeDetails = {
  en: { format: 'en-US', nativeName: 'English' },
  zh: { format: 'zh-CN', nativeName: '简体中文' },
} satisfies Record<Locale, { format: string; nativeName: string }>

export function isLocale(value: unknown): value is Locale {
  return supportedLocales.some((locale) => locale === value)
}

export function formatLocale(locale: Locale): string {
  return localeDetails[locale].format
}

export function messagePlaceholders(template: string): string[] {
  return [...new Set(Array.from(template.matchAll(/\{([a-zA-Z]\w*)\}/g), (match) => match[1]))].sort()
}

function translator(locale: Locale): Translate {
  const messages = catalogs[locale]
  return (key, values) => {
    const template = messages[key] ?? en[key]
    if (!values) return template
    return template.replace(/\{([a-zA-Z]\w*)\}/g, (token, name: string) => {
      if (!Object.hasOwn(values, name)) return token
      return String(values[name])
    })
  }
}

const translators: Record<Locale, Translate> = { en: translator('en'), zh: translator('zh') }

export function getTranslator(locale: Locale): Translate {
  return translators[locale]
}
