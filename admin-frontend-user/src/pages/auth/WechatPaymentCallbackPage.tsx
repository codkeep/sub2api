import { useTranslation } from '@/i18n/react'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { PageState } from '@/components/common/PageState'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/stores/auth-store'
import { usePaymentStore } from '@/stores/payment-store'

export default function WechatPaymentCallbackPage() {
  const text = useTranslation()
  const { pathname, hash, search } = useLocation()
  const navigate = useNavigate()
  const status = useAuthStore((state) => state.status)
  const [callback] = useState(() => {
    const fragment = new URLSearchParams(hash.slice(1))
    const query = new URLSearchParams(search)
    const read = (key: string) => fragment.get(key) || query.get(key) || undefined
    const token = read('wechat_resume_token')
    const openid = read('openid')
    const failed = Boolean(read('error') || read('err_msg') || read('errmsg'))
    return { failed, resume: token ? { token } : openid ? { openid, amount: read('amount'), planId: read('plan_id') } : null }
  })
  const completed = useRef(false)
  const scrubbed = useRef(false)
  useEffect(() => {
    // Never carry provider credentials in a login redirect, URL, or storage.
    if (completed.current) return
    if (status === 'authenticated' && callback.resume && !callback.failed) {
      completed.current = true
      usePaymentStore.getState().setWechatResume(callback.resume)
      navigate('/purchase/add-funds', { replace: true })
    } else if (!scrubbed.current && (search || hash)) {
      scrubbed.current = true
      navigate(pathname, { replace: true })
    }
  }, [callback, hash, navigate, pathname, search, status])
  if (callback.failed || !callback.resume) return <PageState title={text('auth.wechatPayment.cannotResume')} description={text('auth.wechatPayment.authorizationUnavailable')} action={<Button asChild><Link to="/purchase">{text('auth.wechatPayment.backToBilling')}</Link></Button>} />
  if (status === 'anonymous') return <PageState title={text('auth.wechatPayment.signInRequired')} description={text('auth.wechatPayment.resumeAfterSignIn')} action={<Button asChild><Link to="/login?redirect=%2Fpurchase">{text('auth.wechatPayment.signIn')}</Link></Button>} />
  return <p role="status" className="text-sm text-muted-foreground">{text('auth.wechatPayment.resuming')}</p>
}
