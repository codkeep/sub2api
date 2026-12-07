import { BookOpen, ChevronRight, ChevronsUpDown, CircleHelp, CircleUserRound, Languages, LogOut, Moon, Sun, Wallet } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatLocale, localeDetails } from '@/i18n'
import { formatUsd } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import { primaryAccountEmail, safeInlineAvatar } from '@/lib/account-identity'
import { useTotpStatusQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import { safeWebUrl, usePortalPreferences, useSiteBrand } from './portal'

export default function AccountMenu({ collapsed, onSettings, onNavigate }: { collapsed?: boolean; onSettings: (trigger: HTMLButtonElement | null) => void; onNavigate?: () => void }) {
  const { text, locale, setLocale, dark, toggleTheme } = usePortalPreferences()
  const nextLocale = locale === 'zh' ? 'en' : 'zh'
  const { docUrl, settings } = useSiteBrand()
  const user = useAuthStore((state) => state.user)
  const logout = useAuthStore((state) => state.logout)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const [origin, setOrigin] = useState(location.key)
  const visible = open && location.key === origin
  const totp = useTotpStatusQuery(visible)
  const simple = useAuthStore((state) => state.runMode === 'simple')
  const email = primaryAccountEmail(user)
  const title = user?.username?.trim() || email || text('accountMenu.personalAccount')
  const avatar = safeInlineAvatar(user?.avatar_url) ?? safeWebUrl(user?.avatar_url, true)
  const money = formatUsd(user?.balance, formatLocale(locale))
  const subtitle = simple ? text('accountMenu.personalAccount') : money
  const badge = (size: string) => <span className={cn('portal-account-avatar grid shrink-0 place-content-center overflow-hidden rounded-full text-xs font-semibold', size)}>{avatar ? <img className="size-full object-cover" src={avatar} referrerPolicy="no-referrer" alt="" /> : title.slice(0, 1).toLocaleUpperCase()}</span>
  const follow = () => onNavigate?.()
  const handoff = useRef(false)
  return <div className="mt-auto shrink-0 px-2.5 pb-2.5 pt-2">
    <DropdownMenu modal={false} open={visible} onOpenChange={(next) => { if (next) setOrigin(location.key); setOpen(next) }}>
      <DropdownMenuTrigger ref={trigger} className={cn('portal-account-trigger flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left', collapsed && 'justify-center p-1.5')} aria-label={text('accountMenu.accountMenu')} title={collapsed ? title : undefined}>
        {badge('size-8')}
        {!collapsed && <><span className="min-w-0 flex-1"><span className="block truncate text-[.8125rem] font-semibold">{title}</span><span className="block truncate text-xs tabular-nums text-muted-foreground" title={simple ? subtitle : text('accountMenu.availableBalance', { money })}>{subtitle}</span></span><ChevronsUpDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /></>}
      </DropdownMenuTrigger>
      <DropdownMenuContent inline={!!onNavigate} side="top" align="start" collisionPadding={8} className="portal-popover portal-account-popover w-[min(16.75rem,calc(100vw-1.25rem))] rounded-xl p-1.5" onCloseAutoFocus={(event) => {
        if (handoff.current) { event.preventDefault(); handoff.current = false }
      }}>
        <DropdownMenuLabel className="flex items-center gap-2.5 px-2 py-2 font-normal">{badge('size-9')}<span className="min-w-0"><span className="block truncate text-sm font-semibold" title={title}>{title}</span>{email && email !== title && <span className="block truncate text-xs text-muted-foreground" title={email}>{email}</span>}</span></DropdownMenuLabel>
        <DropdownMenuSeparator />
        {!simple && <div className="mb-1 rounded-md bg-card">
          {settings?.payment_enabled !== false ? <DropdownMenuItem asChild onSelect={follow}><Link to="/purchase"><Wallet aria-hidden="true" />{text('accountMenu.personalAccount')}<span className="ml-auto text-xs tabular-nums text-muted-foreground">{money}</span></Link></DropdownMenuItem> : <DropdownMenuLabel className="flex items-center gap-2 px-2 py-1.5 text-sm font-normal"><Wallet className="size-4 text-muted-foreground" aria-hidden="true" />{text('accountMenu.balance')}<span className="ml-auto text-xs tabular-nums text-muted-foreground">{money}</span></DropdownMenuLabel>}
        </div>}
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => { handoff.current = true; onSettings(trigger.current) }}><CircleUserRound aria-hidden="true" />{text('accountMenu.accountSettings')}{!totp.isError && totp.data?.feature_enabled && <span className={cn('ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full bg-secondary px-2 py-0.5 text-[.67rem] font-medium text-muted-foreground', !totp.data.enabled && 'bg-amber-500/10 text-amber-800 dark:text-amber-300')}><span className={cn('size-1.5 rounded-full', totp.data.enabled ? 'bg-[hsl(var(--status-positive))]' : 'bg-amber-500')} aria-hidden="true" />{totp.data.enabled ? text('accountMenu.2faOn') : text('accountMenu.2faOff')}</span>}</DropdownMenuItem>
          <DropdownMenuItem onSelect={toggleTheme}>{dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}{dark ? text('accountMenu.switchToLight') : text('accountMenu.switchToDark')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setLocale(nextLocale)}><Languages aria-hidden="true" /><span lang={nextLocale}>{localeDetails[nextLocale].nativeName}</span></DropdownMenuItem>
          {docUrl ? <DropdownMenuItem asChild onSelect={follow}><a href={docUrl} target="_blank" rel="noreferrer"><CircleHelp aria-hidden="true" />{text('accountMenu.helpDocs')}<ChevronRight className="ml-auto !size-3.5" aria-hidden="true" /></a></DropdownMenuItem> : <DropdownMenuItem asChild onSelect={follow}><Link to="/key-usage"><BookOpen aria-hidden="true" />{text('accountMenu.keyUsageLookup')}<ChevronRight className="ml-auto !size-3.5" aria-hidden="true" /></Link></DropdownMenuItem>}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { follow(); void logout().finally(() => navigate('/login', { replace: true })).catch(() => undefined) }}><LogOut aria-hidden="true" />{text('accountMenu.logOut')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
}
