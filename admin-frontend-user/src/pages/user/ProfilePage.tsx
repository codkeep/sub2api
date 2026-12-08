import type { Translate } from '@/i18n'
import { rememberOAuthFlow } from '@/services/oauth-return'
import { useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Check, CircleUserRound, Fingerprint, Link2, LockKeyhole, Monitor, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { useNavigate } from 'react-router-dom'
import { usePortalPreferences } from '@/components/layout/portal'
import { cn } from '@/lib/utils'
import { primaryAccountEmail, safeInlineAvatar, type IdentityBinding } from '@/lib/account-identity'
import { PortalDialog } from '@/components/common/PortalDialog'
import { useAuthStore } from '@/stores/auth-store'
import { useAppStore } from '@/stores/app-store'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { errorText } from '@/components/common/PageState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getPanel, postPanel, authAPI } from '@/services/api'
import { usePanelMutation, usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import { apiClient, API_BASE_URL } from '@/services/request'
import type { ProfileSource, User } from '@/types'
import { amount, count, dateTime, Field, QueryResult, Section, Table, safeHttpUrl } from './shared'
import TotpSettings from './TotpSettings'
import ProfileEmailSettings from './ProfileEmailSettings'
import styles from './AccountSettings.module.css'

type Passkey = { id: number; name: string; created_at: string; last_used_at?: string }
const profileDomains = ['profile', 'current-user']
const text = (data: FormData, name: string) => String(data.get(name) ?? '')
const identities = ['email', 'linuxdo', 'dingtalk', 'oidc', 'wechat', 'github', 'google']

function Failure({ error }: { error: unknown }) {
  return error ? <p role="alert" className="text-sm text-destructive">{errorText(error)}</p> : null
}

function providerName(id: string, copy: Translate, oidcName?: string) {
  const labels: Record<string, string> = { linuxdo: 'Linux DO', dingtalk: copy('profile.dingtalk'), oidc: oidcName?.trim() || 'OIDC', wechat: copy('profile.wechat'), github: 'GitHub', google: 'Google' }
  return labels[id]
}

function sourceName(raw: ProfileSource | null | undefined, labels: (id: string) => string | undefined) {
  if (!raw) return undefined
  const provider = (typeof raw === 'string' ? raw : raw.provider || raw.source)?.trim().toLowerCase().split(/[:/]/)[0]
  if (!provider || !identities.includes(provider) || provider === 'email') return undefined
  return (typeof raw === 'object' ? raw.provider_label?.trim() : '') || labels(provider)
}

function ProfileDetails({ user }: { user: User }) {
  const { text: copy, locale } = usePortalPreferences()
  const simple = useAuthStore((state) => state.runMode === 'simple')
  const save = usePanelMutation(async (payload: { username?: string; avatar_url?: string; balance_notify_enabled?: boolean; balance_notify_threshold?: number }) => (await apiClient.put<User>('/user', payload)).data, profileDomains)
  const settings = usePublicSettingsQuery()
  const notify = usePanelMutation(async ({ action, email, code, disabled }: { action: string; email: string; code?: string; disabled?: boolean }) => {
    if (action === 'remove') return (await apiClient.delete('/user/notify-email', { data: { email } })).data
    if (action === 'toggle') return (await apiClient.put('/user/notify-email/toggle', { email, disabled })).data
    if (action === 'send') return postPanel('/user/notify-email/send-code', { email })
    return postPanel('/user/notify-email/verify', { email, code })
  }, profileDomains)
  const avatar = safeInlineAvatar(user.avatar_url) ?? safeHttpUrl(user.avatar_url)
  const displayName = user.username?.trim() || primaryAccountEmail(user) || copy('profile.personalAccount')
  const joined = user.created_at ? new Date(user.created_at) : null
  const joinedLabel = joined && Number.isFinite(joined.getTime()) ? new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en', { month: 'short', year: 'numeric' }).format(joined) : '—'
  const label = (id: string) => providerName(id, copy, settings.data?.oidc_oauth_provider_name)
  const avatarSource = sourceName(user.profile_sources?.avatar ?? user.avatar_source, label)
  const nameSource = sourceName(user.profile_sources?.username ?? user.profile_sources?.display_name ?? user.profile_sources?.nickname ?? user.display_name_source ?? user.username_source ?? user.nickname_source, label)
  const hints = [avatarSource && copy('profile.avatarFrom', { avatarSource }), nameSource && copy('profile.displayNameFrom', { nameSource })].filter(Boolean)
  return <>
    <Section title={copy('profile.profileDetails')}>
      <div className="flex items-center gap-3">
        <div className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-sm font-semibold text-muted-foreground" aria-hidden="true">{avatar ? <img className="size-full object-cover" src={avatar} alt="" referrerPolicy="no-referrer" /> : displayName.slice(0, 1).toLocaleUpperCase()}</div>
        <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{displayName}</p>{hints.length > 0 && <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{hints.map((hint, index) => <span className="inline-flex items-center gap-1" key={index}><Link2 className="size-3 shrink-0" aria-hidden="true" />{hint}</span>)}</div>}</div>
        <StatusBadge status={user.status} />
      </div>
      <dl className={cn('grid grid-cols-2 gap-2', styles.facts)}>{[
        ...(!simple ? [{ id: 'balance', title: copy('profile.balance'), value: amount(user.balance) }] : []),
        { id: 'concurrency', title: copy('profile.concurrencyLimit'), value: count(user.concurrency) },
        { id: 'joined', title: copy('profile.memberSince'), value: joinedLabel },
      ].map(({ id, title, value }) => <div key={id} className={cn('flex min-w-0 flex-col justify-between rounded-lg bg-muted/70 px-3 py-2.5', id === 'balance' && styles.balance)}><dt className="text-xs text-muted-foreground">{title}</dt><dd className="mt-1 break-words text-sm font-semibold tabular-nums">{value}</dd></div>)}</dl>
      <form className={cn('grid gap-3', styles.profileForm)} onSubmit={async (event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const file = data.get('avatar-file')
        const username = text(data, 'username').trim()
        let avatarUrl = text(data, 'avatar').trim()
        if (file instanceof File && file.size > 0) {
          if (file.size > 200 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { toast.error(copy('profile.chooseAPngJpegOrWebp')); return }
          try {
            avatarUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(String(reader.result))
              reader.onerror = () => reject(reader.error)
              reader.readAsDataURL(file)
            })
          } catch { toast.error(copy('profile.couldNotReadTheImage')); return }
        } else if (avatarUrl && !safeHttpUrl(avatarUrl)) { toast.error(copy('profile.enterAValidAvatarUrl')); return }
        const clear = data.has('clear-avatar')
        save.mutate({ username, ...(clear ? { avatar_url: '' } : avatarUrl ? { avatar_url: avatarUrl } : {}) }, { onSuccess: () => toast.success(copy('profile.profileUpdated')) })
      }}>
        <Field label={copy('profile.displayName')}><Input name="username" defaultValue={user.username} required maxLength={100} /></Field>
        <Field label={copy('profile.avatarUrl')}><Input name="avatar" type="url" placeholder="https://" /></Field>
        <div className={cn('col-span-full grid gap-3', styles.avatarFields)}>
          <Field label={copy('profile.avatarFile')}><Input name="avatar-file" type="file" className="min-w-0 text-sm" accept="image/png,image/jpeg,image/webp" /></Field>
          <label className={cn('flex w-fit items-center gap-2 text-sm', styles.clearAvatar)}><input type="checkbox" name="clear-avatar" />{copy('profile.removeAvatar')}</label>
        </div>
        <div><Button type="submit" disabled={save.isPending}>{copy('profile.saveProfile')}</Button></div>
      </form><Failure error={save.error} />
    </Section>
    {!simple && settings.data?.balance_low_notify_enabled && <Section title={copy('profile.balanceAlerts')}>
      <form key={`${user.balance_notify_enabled}/${user.balance_notify_threshold}`} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        save.mutate({ balance_notify_enabled: data.has('enabled'), balance_notify_threshold: Number(text(data, 'threshold')) || 0 }, { onSuccess: () => toast.success(copy('profile.alertSettingsUpdated')) })
      }}><label className="self-center text-sm"><input type="checkbox" name="enabled" defaultChecked={user.balance_notify_enabled} /> {copy('profile.enableBalanceAlerts')}</label><Field label={copy('profile.thresholdInUsd0UsesSite')}><Input name="threshold" type="number" min="0" step="any" defaultValue={user.balance_notify_threshold ?? 0} /></Field><Button type="submit" disabled={save.isPending}>{copy('profile.saveSettings')}</Button></form>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ?? 'verify'
        const code = text(data, 'code').trim()
        if (action === 'verify' && !/^\d{6}$/.test(code)) { toast.error(copy('profile.enterTheSixDigitCode')); return }
        notify.mutate({ action, email: text(data, 'email').trim(), code }, { onSuccess: () => toast.success(action === 'send' ? copy('profile.codeSent') : copy('profile.notificationAddressAdded')) })
      }}><Field label={copy('profile.notificationEmail')}><Input name="email" type="email" required /></Field><Field label={copy('profile.verificationCode')}><Input name="code" inputMode="numeric" maxLength={6} /></Field><Button type="submit" value="send" variant="outline" disabled={notify.isPending}>{copy('profile.sendCode')}</Button><Button type="submit" disabled={notify.isPending}>{copy('profile.verifyAndAdd')}</Button></form>
      <ul className="divide-y">{(user.balance_notify_extra_emails ?? []).map((item) => <li key={item.email} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span className="break-all">{item.email || primaryAccountEmail(user) || copy('profile.defaultRecipient')}{item.disabled ? copy('profile.disabled') : ''}</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={notify.isPending} onClick={() => notify.mutate({ action: 'toggle', email: item.email, disabled: !item.disabled })}>{item.disabled ? copy('profile.enable') : copy('profile.disable')}</Button>{item.email && <Button size="sm" variant="ghost" disabled={notify.isPending} onClick={() => notify.mutate({ action: 'remove', email: item.email })}>{copy('profile.removeNotificationRecipient')}</Button>}</div></li>)}</ul>
      <Failure error={notify.error ?? save.error} />
    </Section>}
  </>
}

function IdentitySettings({ user }: { user: User }) {
  const { text: copy } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  const [unlink, setUnlink] = useState<string | null>(null)
  const bindings = { ...user.identity_bindings, ...user.auth_bindings }
  const update = usePanelMutation(async ({ provider, action }: { provider: string; action: 'bind' | 'remove' }) => {
    if (action === 'remove') return (await apiClient.delete(`/user/account-bindings/${encodeURIComponent(provider)}`)).data
    const provided = bindings[provider]
    const response = await postPanel<{ authorize_url: string }>('/user/auth-identities/bind/start', { provider, redirect_to: '/profile' })
    const base = new URL(API_BASE_URL, window.location.origin)
    const target = new URL(response.authorize_url || (typeof provided === 'object' ? provided.bind_start_path : '') || '', base.origin)
    if (target.origin !== base.origin || !target.pathname.startsWith('/api/v1/auth/oauth/') || target.username || target.password) throw new Error(copy('profile.theIdentityProviderReturnedAnInvalid'))
    await authAPI.prepareOAuthBindAccessTokenCookie()
    rememberOAuthFlow(provider, 'bind', user.id)
    window.location.assign(target.href)
  }, profileDomains)
  const providers = identities.filter((provider) => provider !== 'email' && bindings[provider] !== undefined)
  const label = (id: string) => providerName(id, copy, settings.data?.oidc_oauth_provider_name) || id
  if (!providers.length) return null
  return <Section title={copy('profile.otherSignInMethods')}>
    <ul className="divide-y">{providers.map((provider) => {
      const value = bindings[provider]
      const status: Exclude<IdentityBinding, boolean> = typeof value === 'boolean' ? { bound: value } : value
      return <li key={provider} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
        <div className="min-w-0 space-y-1"><p className="flex flex-wrap items-center gap-2 font-medium">{label(provider)}<span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">{status.bound ? copy('profile.linked') : copy('profile.notLinked')}</span></p>
          {(status.display_name || status.subject_hint) && <p className="break-words text-xs text-muted-foreground">{[status.display_name, status.subject_hint].filter(Boolean).join(' · ')}</p>}
          {(status.bound_count ?? 0) > 1 && <p className="text-xs text-muted-foreground">{copy('profile.identitiesLinked', { count: count(status.bound_count) })}</p>}
          {status.note && <p className="break-words text-xs text-muted-foreground">{status.note}</p>}
        </div>
        {status.can_unbind ? <Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={() => { update.reset(); setUnlink(provider) }}>{copy('profile.unlink')}</Button> : status.can_bind && <Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate({ provider, action: 'bind' })}>{copy('profile.link')}</Button>}
      </li>
    })}</ul>
    {!unlink && <Failure error={update.error} />}
    {unlink && <PortalDialog title={copy('profile.unlink2', { name: label(unlink) })} description={copy('profile.thisIdentityWillNoLongerSign')} busy={update.isPending} onClose={() => { setUnlink(null); update.reset() }}>
      <Failure error={update.error} />
      <div className="mt-3 flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={update.isPending} onClick={() => { setUnlink(null); update.reset() }}>{copy('common.cancel')}</Button><Button variant="destructive" disabled={update.isPending} onClick={() => update.mutate({ provider: unlink, action: 'remove' }, { onSuccess: () => { setUnlink(null); toast.success(copy('profile.identityUnlinked')) } })}>{copy('profile.unlink')}</Button></div>
    </PortalDialog>}
  </Section>
}

function PasswordSettings() {
  const { text: copy } = usePortalPreferences()
  const navigate = useNavigate()
  const password = usePanelMutation(async (payload: { old_password: string; new_password: string }) => (await apiClient.put('/user/password', payload)).data)
  return <Section title={copy('profile.changePassword')}>
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => {
      event.preventDefault()
      if (password.isPending) return
      const data = new FormData(event.currentTarget)
      if (text(data, 'new') !== text(data, 'confirm')) { toast.error(copy('profile.theNewPasswordsDoNotMatch')); return }
      password.mutate({ old_password: text(data, 'old'), new_password: text(data, 'new') }, { onSuccess: () => {
        password.reset()
        useAuthStore.getState().clearSession()
        toast.success(copy('profile.passwordUpdatedSignInAgainTo'))
        navigate('/login?redirect=%2Fprofile', { replace: true })
      } })
    }}>
      <div className="sm:col-span-2"><Field label={copy('profile.currentPassword')}><Input name="old" type="password" required autoComplete="current-password" /></Field></div>
      <Field label={copy('profile.newPassword')}><Input name="new" type="password" required autoComplete="new-password" minLength={6} /></Field>
      <Field label={copy('profile.confirmNewPassword')}><Input name="confirm" type="password" required autoComplete="new-password" minLength={6} /></Field>
      <div className="sm:col-span-2"><Button type="submit" size="sm" className="rounded-full" disabled={password.isPending}>{copy('profile.savePassword')}</Button></div>
    </form><Failure error={password.error} />
  </Section>
}

function fromBase64Url(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(normalized + '='.repeat((4 - normalized.length % 4) % 4)), (character) => character.charCodeAt(0)).buffer
}
function toBase64Url(value: ArrayBuffer) {
  return btoa(Array.from(new Uint8Array(value), (byte) => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function PasskeysSettings() {
  const { text: copy } = usePortalPreferences()
  const [selected, setSelected] = useState<Passkey | null>(null)
  const list = usePanelQuery('passkeys', [], (signal) => getPanel<Passkey[]>('/user/passkeys', { signal }))
  const save = usePanelMutation(async ({ action, name, password, id }: { action: 'add' | 'rename' | 'remove'; name?: string; password?: string; id?: number }) => {
    if (action === 'rename') return (await apiClient.patch(`/user/passkeys/${id}`, { name })).data
    if (action === 'remove') return (await apiClient.delete(`/user/passkeys/${id}`, { data: { password } })).data
    if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) throw new Error(copy('profile.passkeys.notSupported'))
    const begin = await postPanel<{ session_token: string; options: { publicKey: PublicKeyCredentialCreationOptionsJSON } }>('/user/passkeys/register/begin', { password })
    const wire = begin.options.publicKey
    const publicKey = typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' ? PublicKeyCredential.parseCreationOptionsFromJSON(wire) : {
      ...wire, challenge: fromBase64Url(wire.challenge), user: { ...wire.user, id: fromBase64Url(wire.user.id) },
      excludeCredentials: wire.excludeCredentials?.map((entry) => ({ ...entry, id: fromBase64Url(entry.id) })),
    } as PublicKeyCredentialCreationOptions
    const credential = await navigator.credentials.create({ publicKey })
    if (!(credential instanceof PublicKeyCredential) || !(credential.response instanceof AuthenticatorAttestationResponse)) throw new Error(copy('profile.passkeys.creationCancelled'))
    const response = credential.response
    return postPanel('/user/passkeys/register/finish', { session_token: begin.session_token, name, credential: {
      id: credential.id, rawId: toBase64Url(credential.rawId), type: credential.type, authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(), response: {
        attestationObject: toBase64Url(response.attestationObject), clientDataJSON: toBase64Url(response.clientDataJSON), transports: response.getTransports?.() ?? [],
      },
    } })
  }, ['passkeys'])
  return <Section title={copy('profile.passkeys.title')}><QueryResult query={list}>{(items) => <Table rows={items ?? []} rowKey={(item) => item.id} columns={[
    { label: copy('profile.passkeys.name'), render: (item) => item.name }, { label: copy('profile.passkeys.createdAt'), render: (item) => dateTime(item.created_at) }, { label: copy('profile.passkeys.lastUsed'), render: (item) => dateTime(item.last_used_at) },
    { label: copy('profile.passkeys.actions'), render: (item) => <Button size="sm" variant="outline" onClick={() => setSelected(item)}>{copy('profile.passkeys.manage')}</Button> },
  ]} />}</QueryResult>
  <form key={selected?.id ?? 'new'} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form)
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'remove' ? 'remove' : selected ? 'rename' : 'add'
    const password = text(data, 'password')
    if (action !== 'rename' && !password) { toast.error(copy('profile.passkeys.passwordRequired')); return }
    save.mutate({ action, name: text(data, 'name').trim(), password, id: selected?.id }, { onSuccess: () => { setSelected(null); form.reset(); toast.success(copy('profile.passkeys.updated')) } })
  }}><Field label={copy('profile.passkeys.name')}><Input name="name" required defaultValue={selected?.name} maxLength={100} /></Field><Field label={copy('profile.passkeys.password')}><Input name="password" type="password" autoComplete="current-password" /></Field><Button type="submit" disabled={save.isPending}>{selected ? copy('profile.passkeys.saveName') : copy('profile.passkeys.create')}</Button>{selected && <><Button value="remove" type="submit" variant="destructive" disabled={save.isPending}>{copy('profile.passkeys.delete')}</Button><Button variant="outline" onClick={() => setSelected(null)}>{copy('common.cancel')}</Button></>}</form><Failure error={save.error} />
  </Section>
}

const categories = [
  { id: 'account', messageKey: 'profile.section.account', icon: CircleUserRound },
  { id: 'password', messageKey: 'profile.section.password', icon: LockKeyhole },
  { id: 'security', messageKey: 'profile.section.security', icon: ShieldCheck },
  { id: 'passkeys', messageKey: 'profile.section.passkeys', icon: Fingerprint },
  { id: 'appearance', messageKey: 'profile.section.appearance', icon: Monitor },
] as const

function AppearanceSettings() {
  const { text: copy } = usePortalPreferences()
  const preference = useAppStore((state) => state.themePreference)
  const setTheme = useAppStore((state) => state.setTheme)
  const previews = [
    { id: 'light', label: copy('profile.light'), palette: ['#fff', '#eceef2', '#20252c'] },
    { id: 'dark', label: copy('profile.dark'), palette: ['#111216', '#252832', '#f0f1f3'] },
  ] as const
  return <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
    <legend className="sr-only">{copy('profile.colorTheme')}</legend>
    {previews.map(({ id, label, palette }) => <label key={id} className={cn('portal-theme-option group min-w-0 cursor-pointer overflow-hidden rounded-xl bg-card p-2 hover:bg-secondary', preference === id && 'bg-secondary')}>
      <span className="portal-themed-preview mb-2 grid h-[4.75rem] grid-cols-[25%_1fr] overflow-hidden rounded-md" aria-hidden="true" style={{ '--example-base': palette[0], '--example-line': palette[1], '--example-text': palette[2] } as CSSProperties}>
        <span className="!h-full !rounded-none p-2"><span className="mt-1 w-full opacity-35 !bg-current" /><span className="mt-1 w-3/4 opacity-25 !bg-current" /><span className="mt-1.5 w-full opacity-25 !bg-current" /></span>
        <span className="!h-auto !bg-transparent p-2"><span className="mb-2 w-1/2 opacity-60 !bg-current" /><span className="!h-5 w-full !rounded-sm" /><span className="mt-1.5 w-4/5" /></span>
      </span>
      <span className="flex items-center gap-2 px-1 pb-1 text-sm font-medium"><input className="sr-only" type="radio" name="portal-theme" value={id} checked={preference === id} onChange={() => setTheme(id)} /><span className={cn('grid size-4 place-content-center rounded-full border', preference === id && 'border-primary bg-primary text-primary-foreground')}>{preference === id && <Check className="size-2.5" aria-hidden="true" />}</span>{label}</span>
    </label>)}
    <label className="flex w-fit cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-secondary hover:text-foreground sm:col-span-2">
      <input type="radio" name="portal-theme" value="system" className="size-3.5 accent-primary" checked={preference === 'system'} onChange={() => setTheme('system')} />
      {copy('profile.followSystem')}
    </label>
  </fieldset>
}

const settingsSidebar = globalThis.matchMedia?.('(min-width: 640px)')
const showSettingsSidebar = () => settingsSidebar?.matches ?? false
const subscribeSettingsSidebar = (listener: () => void) => {
  settingsSidebar?.addEventListener('change', listener)
  return () => settingsSidebar?.removeEventListener('change', listener)
}

export function AccountSettings({ onClose }: { onClose?: () => void }) {
  const [section, setSection] = useState<typeof categories[number]['id']>('account')
  const vertical = useSyncExternalStore(subscribeSettingsSidebar, showSettingsSidebar, () => false)
  const { text: copy } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  const visible = categories.filter(({ id }) => id !== 'passkeys' || settings.data?.passkey_enabled)
  const active = visible.find(({ id }) => id === section)?.id ?? 'account'
  const profile = usePanelQuery('profile', [], (signal) => getPanel<User>('/user/profile', { signal }), { enabled: active === 'account' })
  const panels = {
    account: <QueryResult query={profile}>{(user) => <><ProfileEmailSettings key={user.id} user={user} /><ProfileDetails user={user} /><IdentitySettings user={user} /></>}</QueryResult>,
    password: <PasswordSettings />,
    security: <TotpSettings />,
    passkeys: <PasskeysSettings />,
    appearance: <AppearanceSettings />,
  }
  return <Tabs value={active} onValueChange={(next) => setSection(next as typeof section)} orientation={vertical ? 'vertical' : 'horizontal'} activationMode="manual" className={cn('grid min-w-0 overflow-hidden sm:grid-cols-[10.25rem_minmax(0,1fr)]', onClose ? 'h-full grid-rows-[auto_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)]' : 'rounded-xl bg-card')}>
    <div className={cn('min-w-0 bg-secondary/65 p-2.5', onClose && 'sm:overflow-y-auto sm:overscroll-contain')}>
      <div className="mb-1 flex items-center justify-between px-2 sm:mb-2 sm:mt-1"><p className="text-xs font-medium text-muted-foreground">{copy('profile.accountSettings')}</p>{onClose && <Button size="icon" variant="ghost" className="size-7 sm:hidden" aria-label={copy('common.close')} onClick={onClose}><X /></Button>}</div>
      <TabsList aria-label={copy('profile.settingsSections')} density="compact" className="sm:px-1">
        {visible.map(({ id, icon: Icon, messageKey }) => <TabsTrigger key={id} value={id} icon={<Icon />}>{copy(messageKey)}</TabsTrigger>)}
      </TabsList>
    </div>
    <div className="min-h-0 min-w-0">
      {visible.map(({ id, messageKey }) => <TabsContent key={id} value={id} className={cn(onClose && 'flex h-full min-h-0 flex-col')}>
        <header className="flex shrink-0 justify-between gap-2 px-4 pt-5 sm:px-6">
          <div className="min-w-0"><h2 className="text-xl font-semibold tracking-tight">{copy(messageKey)}</h2><p className="mt-1 text-sm text-muted-foreground">{id === 'appearance' ? copy('profile.chooseHowThePortalLooksOn') : id === 'account' ? copy('profile.manageYourProfileAndSignIn') : copy('profile.manageSignInSecurityForThis')}</p></div>
          {onClose && <Button size="icon" variant="ghost" className="hidden size-7 shrink-0 sm:flex" aria-label={copy('common.close')} onClick={onClose}><X aria-hidden="true" /></Button>}
        </header>
        <div className={cn('mt-4 min-w-0 space-y-4 px-4 pb-5 sm:px-6', styles.panel, onClose && 'min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]')}>
          {panels[id]}
        </div>
      </TabsContent>)}
    </div>
  </Tabs>
}

export default function ProfilePage() {
  const { text: copy } = usePortalPreferences()
  return <WorkspacePage title={copy('profile.accountSettings')}><AccountSettings /></WorkspacePage>
}
