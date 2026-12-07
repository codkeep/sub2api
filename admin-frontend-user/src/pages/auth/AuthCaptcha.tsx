import { useEffect, useId, useRef, useState } from 'react'
import type { PublicSettings } from '@/types'
import { Button } from '@/components/ui/button'
import { usePortalPreferences } from '@/components/layout/portal'

type Proof = { turnstile_token?: string; tencent_captcha_ticket?: string; tencent_captcha_randstr?: string }
type Widget = { show(): void; destroy(): void }
type TencentResult = { ret: number; ticket?: string; randstr?: string; errorCode?: number }
type TencentCallback = (result: TencentResult) => void
type TencentConstructor = {
  new (app: string, callback: TencentCallback, options: object): Widget
  new (container: HTMLElement, app: string, callback: TencentCallback, options: object): Widget
}

const sdk = window as Window & {
  TencentCaptcha?: TencentConstructor
  TCaptchaGlobal?: boolean
  turnstile?: { render(container: HTMLElement, options: object): string; remove(id: string): void }
  AliyunCaptchaConfig?: { region: string; prefix: string }
  initAliyunCaptcha?: (options: object) => void
}
const scripts = new Map<string, Promise<void>>()

function loadScript(src: string) {
  const existing = scripts.get(src)
  if (existing) return existing
  const script = document.createElement('script')
  const loading = new Promise<void>((resolve, reject) => {
    script.src = src
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Captcha SDK could not be loaded'))
    document.head.append(script)
  }).catch((error: unknown) => {
    scripts.delete(src)
    script.remove()
    throw error
  })
  scripts.set(src, loading)
  return loading
}

export function captchaRequired(settings?: PublicSettings) {
  return Boolean(settings?.tencent_captcha_enabled || settings?.aliyun_captcha_enabled || settings?.turnstile_enabled)
}

export function AuthCaptcha({ settings, onProof }: { settings: PublicSettings; onProof: (proof: Proof | null) => void }) {
  const { locale, text } = usePortalPreferences()
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<Widget | null>(null)
  const alive = useRef(false)
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState(false)
  const [failed, setFailed] = useState(false)
  const tencent = settings.tencent_captcha_enabled
  const international = settings.tencent_captcha_region === 'intl'
  const aliyun = !tencent && settings.aliyun_captcha_enabled
  const turnstile = !tencent && !aliyun && settings.turnstile_enabled

  useEffect(() => {
    alive.current = true
    let active = true
    let widget: string | undefined
    if (turnstile && settings.turnstile_site_key) {
      void loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit').then(() => {
        const target = container.current
        if (!active || !target) return
        if (!sdk.turnstile) throw new Error('Turnstile is unavailable')
        widget = sdk.turnstile.render(target, {
          sitekey: settings.turnstile_site_key,
          theme: 'auto',
          // Flexible widgets have a 300px minimum; avoid clipping on narrow entry forms.
          size: target.clientWidth < 300 ? 'compact' : 'flexible',
          callback: (token: string) => { if (active) onProof({ turnstile_token: token }) },
          'expired-callback': () => { if (active) onProof(null) },
          'error-callback': () => { if (active) { onProof(null); setFailed(true) } },
        })
      }).catch(() => { if (active) setFailed(true) })
    }
    return () => {
      alive.current = false
      active = false
      instance.current?.destroy()
      instance.current = null
      if (widget) sdk.turnstile?.remove(widget)
    }
  }, [onProof, settings.turnstile_site_key, turnstile])

  const [aliyunReady, setAliyunReady] = useState(false)

  async function launch() {
    setBusy(true)
    setFailed(false)
    try {
      if (tencent) {
        const app = settings.tencent_captcha_app_id
        if (!app) throw new Error('Missing Tencent Captcha app ID')
        if (!sdk.TencentCaptcha) {
          await loadScript(international ? 'https://ca.turing.captcha.qcloud.com/TJNCaptcha-global.js' : 'https://turing.captcha.qcloud.com/TJCaptcha.js')
        }
        if (!alive.current) return
        const TencentCaptcha = sdk.TencentCaptcha
        if (!TencentCaptcha || Boolean(sdk.TCaptchaGlobal) !== international) throw new Error('Tencent Captcha is unavailable')
        const completed: TencentCallback = (result) => {
          if (!alive.current) return
          setBusy(false)
          if (result.ret === 2) return
          if (result.ret === 0 && result.ticket && !result.ticket.startsWith('trerror_') && result.randstr && result.errorCode === undefined) {
            onProof({ tencent_captcha_ticket: result.ticket, tencent_captcha_randstr: result.randstr })
            setVerified(true)
          } else setFailed(true)
        }
        const options = { userLanguage: locale === 'zh' ? 'zh-cn' : 'en' }
        instance.current?.destroy()
        instance.current = international && container.current
          ? new TencentCaptcha(container.current, app, completed, { ...options, enableAutoCheck: false, type: 'popup' })
          : new TencentCaptcha(app, completed, options)
        instance.current.show()
      } else if (aliyun) {
        const prefix = settings.aliyun_captcha_prefix
        if (!prefix || !settings.aliyun_captcha_scene_id) throw new Error('Missing Aliyun Captcha settings')
        sdk.AliyunCaptchaConfig = { region: settings.aliyun_captcha_region || 'cn', prefix }
        await loadScript('https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js')
        if (!alive.current) return
        if (!sdk.initAliyunCaptcha) throw new Error('Aliyun Captcha is unavailable')
        sdk.initAliyunCaptcha({
          SceneId: settings.aliyun_captcha_scene_id,
          prefix,
          mode: 'popup',
          element: `#captcha-${id}`,
          button: `#captcha-trigger-${id}`,
          language: locale === 'zh' ? 'cn' : 'en',
          captchaVerifyCallback: (token: string) => {
            if (alive.current) { onProof({ turnstile_token: token }); setVerified(true) }
            return { captchaResult: true }
          },
        })
        setAliyunReady(true)
        setBusy(false)
      }
    } catch {
      if (alive.current) { setFailed(true); setBusy(false) }
    }
  }

  if (!captchaRequired(settings)) return null
  return (
    <div className="space-y-2">
      {tencent && <Button variant="outline" disabled={busy || verified} onClick={() => void launch()}>{verified ? text('auth.captcha.verified') : busy && !international ? text('auth.captcha.verifying') : text('auth.captcha.verifyYouAreHuman')}</Button>}
      {aliyun && !aliyunReady && <Button variant="outline" disabled={busy} onClick={() => void launch()}>{text('auth.captcha.loadVerification')}</Button>}
      {aliyun && <Button id={`captcha-trigger-${id}`} variant="outline" className={aliyunReady ? undefined : 'hidden'} disabled={verified}>{verified ? text('auth.captcha.verified') : text('auth.captcha.verifyYouAreHuman')}</Button>}
      <div id={`captcha-${id}`} ref={container} />
      {failed && <p role="alert" className="text-sm text-destructive">{text('auth.captcha.verificationIsUnavailableTryAgainOr')}</p>}
    </div>
  )
}
