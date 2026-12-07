import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Link, useLocation, type LinkProps } from 'react-router-dom'
import { PortalModal } from '@/components/common/PortalDialog'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogTitle } from '@/components/ui/dialog'
import { isPaymentPath, PaymentDialogContext, paymentLinkState } from './payment-navigation'
import { usePortalPreferences } from './portal'

export function PaymentLink(props: LinkProps) {
  const location = useLocation()
  return <Link {...props} replace={isPaymentPath(location.pathname)} state={paymentLinkState(location)} aria-haspopup="dialog" />
}

export function PaymentDialog({ children, onClose, returnFocus, title, wide }: { children: ReactNode; onClose: () => void; returnFocus?: () => HTMLElement | null; title: string; wide?: boolean }) {
  const { text } = usePortalPreferences()
  return <PortalModal className="portal-payment-dialog" data-wide={wide || undefined} aria-describedby={undefined} onClose={onClose} returnFocus={returnFocus}>
    {(close) => <PaymentDialogContext.Provider value={close}>
      <div className="portal-payment-dialog-inner">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogClose asChild><Button type="button" variant="ghost" size="icon" className="portal-payment-close" aria-label={text('payment.dialog.closePaymentDialog')}><X aria-hidden="true" /></Button></DialogClose>
        {children}
      </div>
    </PaymentDialogContext.Provider>}
  </PortalModal>
}
