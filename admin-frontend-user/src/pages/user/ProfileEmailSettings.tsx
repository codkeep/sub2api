import { useState } from 'react'
import { Mail } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { errorText } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { hasBoundEmail, primaryAccountEmail } from '@/lib/account-identity'
import { postPanel } from '@/services/api'
import { usePanelMutation } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import type { User } from '@/types'
import { Field } from './shared'

export default function ProfileEmailSettings({ user }: { user: User }) {
  const { text } = usePortalPreferences()
  const navigate = useNavigate()
  const primary = primaryAccountEmail(user)
  const bound = hasBoundEmail(user)
  const [address, setAddress] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [editing, setEditing] = useState(false)
  const send = usePanelMutation((email: string) => postPanel('/user/account-bindings/email/send-code', { email }))
  const bind = usePanelMutation((payload: { email: string; verify_code: string; password: string }) => postPanel('/user/account-bindings/email', payload))
  const busy = send.isPending || bind.isPending
  const error = bind.error ?? send.error
  const confirmedAddress = !!sentTo && sentTo === address.trim()

  return <section className="space-y-4" aria-label={text('profile.email.signInEmail')}>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-card px-4 py-4">
      <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 grow basis-44"><p className="text-sm font-medium [overflow-wrap:anywhere]">{primary || text('profile.email.noSignInEmailLinked')}</p><p className="mt-0.5 text-xs text-muted-foreground">{primary ? text('profile.email.currentEmail') : text('profile.email.thisAccountSignsInAnotherWay')}</p></div>
      {!editing && <Button type="button" size="sm" variant="secondary" className="ml-auto" onClick={() => setEditing(true)}>{bound ? text('profile.email.changeEmail') : text('profile.email.linkEmail')}</Button>}
    </div>
    {editing && <form autoComplete="off" className="space-y-3" onSubmit={(event) => {
      event.preventDefault()
      if (busy) return
      const email = address.trim()
      if (!confirmedAddress) {
        if (primary && email.toLowerCase() === primary.toLowerCase()) {
          toast.error(text('profile.email.enterAnAddressDifferentFromYour'))
          return
        }
        send.mutate(email, { onSuccess: () => { setSentTo(email); toast.success(text('profile.email.aCodeWasSentToThe')) } })
        return
      }
      const data = new FormData(event.currentTarget)
      bind.mutate({ email, verify_code: String(data.get('code') ?? '').trim(), password: String(data.get('password') ?? '') }, { onSuccess: () => {
        // The binding changes token-version inputs and revokes refresh sessions on the server.
        bind.reset()
        useAuthStore.getState().clearSession()
        toast.success(bound ? text('profile.email.signInEmailUpdatedSignIn') : text('profile.email.emailLinkedSignInAgainTo'))
        navigate('/login?redirect=%2Fprofile', { replace: true })
      } })
    }}>
      <Field label={text('profile.email.newEmail')}><Input type="email" autoComplete="email" placeholder="name@company.com" required className="rounded-full bg-card shadow-none" disabled={busy} value={address} onChange={(event) => { setAddress(event.currentTarget.value); setSentTo(''); if (send.isError) send.reset(); if (bind.isError) bind.reset() }} /></Field>
      <p className="text-xs leading-relaxed text-muted-foreground">{bound ? text('profile.email.weLlSendACodeTo') : text('profile.email.verifyYourNewEmailAddressAnd')}</p>
      {confirmedAddress && <div className="grid gap-3 sm:grid-cols-2">
        <Field label={text('profile.email.emailVerificationCode')}><Input name="code" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} inputMode="numeric" disabled={busy} /></Field>
        <Field label={bound ? text('profile.email.currentPassword') : text('profile.email.createPassword')}><Input name="password" type="password" autoComplete={bound ? 'current-password' : 'new-password'} required minLength={bound ? undefined : 6} disabled={busy} /></Field>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className="rounded-full" disabled={busy}>{confirmedAddress ? (bound ? text('profile.email.updateEmail') : text('profile.email.linkEmail2')) : text('profile.email.sendCode')}</Button>
        {confirmedAddress && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => send.mutate(sentTo, { onSuccess: () => toast.success(text('profile.email.verificationCodeSentAgain')) })}>{text('profile.email.resendCode')}</Button>}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setEditing(false); setAddress(''); setSentTo(''); send.reset(); bind.reset() }}>{text('common.cancel')}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{errorText(error)}</p>}
    </form>}
  </section>
}
