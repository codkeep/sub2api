import type { RefObject } from 'react'
import { ChevronDown, Menu, Moon, PanelsTopLeft, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogTrigger } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { isLocale, localeDetails, supportedLocales } from '@/i18n'
import { useAuthStore } from '@/stores/auth-store'
import AnnouncementMenu from './AnnouncementMenu'
import HeaderSubscriptions from './HeaderSubscriptions'
import { usePortalPreferences, useSiteBrand } from './portal'

const languageMarks = { zh: 'CN', en: 'US' } as const

export default function AppHeader({ menuTrigger }: { menuTrigger: RefObject<HTMLButtonElement | null> }) {
  const { locale, dark, setLocale, toggleTheme, text } = usePortalPreferences()
  const { name, settings } = useSiteBrand()
  const simple = useAuthStore((state) => state.runMode === 'simple')
  const themeAction = text(dark ? 'accountMenu.switchToLight' : 'accountMenu.switchToDark')

  return <>
    <header className="portal-topbar">
      <div className="portal-topbar-identity">
        <span className="hidden items-center gap-2.5 lg:inline-flex">
          <span className="portal-topbar-mark"><PanelsTopLeft aria-hidden="true" /></span>
          {text('header.workspace')}
        </span>
        <DialogTrigger asChild>
          <Button ref={menuTrigger} variant="ghost" size="icon" className="size-10 shrink-0 rounded-lg lg:hidden" aria-label={text('header.openSidebar')}><Menu aria-hidden="true" /></Button>
        </DialogTrigger>
        <span className="truncate lg:hidden">{name}</span>
      </div>

      <div className="portal-topbar-actions">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="portal-topbar-language" aria-label={`${text('header.language')}: ${localeDetails[locale].nativeName}`}>
              <span className="portal-topbar-language-mark" aria-hidden="true">{languageMarks[locale]}</span>
              <span className="portal-topbar-language-code">{locale.toUpperCase()}</span>
              <ChevronDown className="portal-topbar-action-chevron" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={12} collisionPadding={12} className="min-w-36">
            <DropdownMenuRadioGroup value={locale} onValueChange={(value) => { if (isLocale(value)) setLocale(value) }}>
              {supportedLocales.map((code) => <DropdownMenuRadioItem key={code} lang={code} value={code}>
                <span className="portal-topbar-language-mark" aria-hidden="true">{languageMarks[code]}</span>
                {localeDetails[code].nativeName}
              </DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {!simple && settings?.subscription_enabled !== false && <HeaderSubscriptions settings={settings} />}
        <Button variant="ghost" size="icon" className="portal-topbar-theme size-10 shrink-0 rounded-lg text-muted-foreground" aria-label={themeAction} title={themeAction} onClick={toggleTheme}>
          {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </Button>
      </div>
    </header>
    <AnnouncementMenu />
  </>
}
