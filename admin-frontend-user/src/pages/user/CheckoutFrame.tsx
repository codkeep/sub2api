import type { ReactNode } from 'react'

import { usePaymentDialogClose } from '@/components/layout/payment-navigation'
import { BrandLink } from '@/components/layout/PublicLayout'

export function CheckoutFrame({ children }: { children: ReactNode }) {
  const close = usePaymentDialogClose()
  if (close) return <div className="portal-payment-content">{children}</div>
  return <main className="mx-auto flex w-full max-w-[37rem] flex-col gap-6 px-5 py-6 sm:px-8"><BrandLink to="/purchase" />{children}</main>
}
