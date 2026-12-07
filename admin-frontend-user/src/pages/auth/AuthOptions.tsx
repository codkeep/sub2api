import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { errorMessage, safeWebUrl, usePortalPreferences } from '@/components/layout/portal'
import { authAPI } from '@/services/auth'
import { rememberOAuthFlow } from '@/services/oauth-return'
import { useAuthStore } from '@/stores/auth-store'
import type { LoginRequest, PublicSettings } from '@/types'
import { FormNotice } from './AuthFields'

type Proof = Pick<LoginRequest, 'turnstile_token' | 'tencent_captcha_ticket' | 'tencent_captcha_randstr'>

export default function AuthOptions({ settings, redirect, locked, proof, onResetProof, onSuccess, affiliate }: {
  settings: PublicSettings
  redirect: string
  locked: boolean
  proof: Proof | null
  onResetProof: () => void
  onSuccess: () => void
  affiliate?: string
}) {
  const { text } = usePortalPreferences()
  const establishSession = useAuthStore((state) => state.establishSession)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const inWeChat = /MicroMessenger/i.test(navigator.userAgent)
  const wechatMode = inWeChat ? 'mp' : 'open'
  const wechatEnabled = (inWeChat ? settings.wechat_oauth_mp_enabled : settings.wechat_oauth_open_enabled) ?? settings.wechat_oauth_enabled
  const providers = [
    { id: 'github', label: 'GitHub', enabled: settings.github_oauth_enabled },
    { id: 'google', label: 'Google', enabled: settings.google_oauth_enabled },
    { id: 'linuxdo', label: 'Linux.do', enabled: settings.linuxdo_oauth_enabled },
    { id: 'dingtalk', label: text('auth.options.dingtalk'), enabled: settings.dingtalk_oauth_enabled },
    { id: 'wechat', label: text('auth.options.wechat'), enabled: wechatEnabled },
    { id: 'oidc', label: settings.oidc_oauth_provider_name || 'OIDC', enabled: settings.oidc_oauth_enabled },
  ] as const
  const enabledProviders = providers.filter((provider) => provider.enabled)
  const passkey = settings.passkey_enabled && window.isSecureContext && 'PublicKeyCredential' in window
  if (!passkey && !enabledProviders.length) return null

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(errorMessage(reason, text('auth.options.authenticationCouldNotBeCompletedTry')))
      onResetProof()
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="auth-methods" role="group" aria-label={text('auth.options.otherSignInMethods')}>
      <p className="auth-methods-label" aria-hidden="true">{text('auth.options.otherSignInMethods')}</p>
      {error && <FormNotice error>{error}</FormNotice>}
      {passkey && (
        <Button variant="outline" className="auth-method-button" disabled={locked || pending} onClick={() => void run(async () => {
          establishSession(await authAPI.loginWithPasskey(proof ?? undefined))
          onSuccess()
        })}><KeyRound aria-hidden="true" />{text('auth.options.useAPasskey')}</Button>
      )}
      {enabledProviders.length > 0 && (
        <div className="auth-methods-grid">
          {enabledProviders.map(({ id, label }) => (
            <Button key={id} variant="outline" className="auth-method-button" disabled={locked || pending} onClick={() => void run(async () => {
              const response = await authAPI.startOAuthLogin({
                provider: id,
                params: { redirect, ...(id === 'wechat' ? { mode: wechatMode } : {}), ...(affiliate ? { aff_code: affiliate } : {}) },
              }, proof ?? undefined)
              const url = safeWebUrl(response.authorize_url, true)
              if (!url) throw new Error(text('auth.options.theProviderReturnedAnInvalidSign'))
              rememberOAuthFlow(id, 'login', undefined, affiliate)
              window.location.assign(url)
            })}>{label}</Button>
          ))}
        </div>
      )}
    </div>
  )
}
