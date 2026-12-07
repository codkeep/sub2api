import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { cn } from '@/lib/utils'

type ModalProps = Omit<ComponentProps<typeof DialogContent>, 'children'> & {
  busy?: boolean; onClose: () => void; returnFocus?: () => HTMLElement | null; children: ReactNode | ((close: () => void) => ReactNode)
}

// The background route or detail stays mounted until Radix finishes its exit
// animation. Programmatic changes (a successful form submit, navigation) may
// still unmount directly, but must not invoke the user-dismiss callback again.
export function PortalModal({ busy, onClose, returnFocus, children, ...props }: ModalProps) {
  const [open, setOpen] = useState(true)
  const notified = useRef(false)
  const previous = useRef<HTMLElement | null>(null)
  function close() {
    if (!busy) setOpen(false)
  }
  return <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
    <DialogContent {...props} onOpenAutoFocus={(event) => {
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body && !(event.target instanceof HTMLElement && event.target.contains(active))) previous.current = active
      props.onOpenAutoFocus?.(event)
    }} onCloseAutoFocus={(event) => {
      event.preventDefault()
      if (!open && !notified.current) {
        notified.current = true
        onClose()
      }
      const target = returnFocus?.() ?? previous.current
      requestAnimationFrame(() => {
        if (target?.isConnected && !target.closest('[aria-hidden="true"], [inert]') && (document.activeElement === document.body || !document.activeElement?.isConnected)) target.focus({ preventScroll: true })
      })
    }} onEscapeKeyDown={(event) => {
      if (busy) event.preventDefault()
      props.onEscapeKeyDown?.(event)
    }} onPointerDownOutside={(event) => {
      if (busy) event.preventDefault()
      props.onPointerDownOutside?.(event)
    }}>{typeof children === 'function' ? children(close) : children}</DialogContent>
  </Dialog>
}

type PortalDialogProps = { title: string; description?: ReactNode; children: ModalProps['children']; busy?: boolean; wide?: boolean; className?: string; onClose: () => void; returnFocus?: ModalProps['returnFocus'] }
export function PortalDialog({ title, description, children, busy, wide, className, onClose, returnFocus }: PortalDialogProps) {
  const { text } = usePortalPreferences()
  return <PortalModal busy={busy} onClose={onClose} returnFocus={returnFocus} {...(!description && { 'aria-describedby': undefined })} className={cn('portal-dialog', className)} data-wide={wide || undefined}>
    {(close) => <>
      <div className="portal-dialog-heading px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <DialogTitle className="min-w-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogClose asChild><Button type="button" size="icon" variant="ghost" className="size-7 shrink-0" disabled={busy} aria-label={text('common.close')}><X aria-hidden="true" /></Button></DialogClose>
        </div>
        {description && <DialogDescription className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</DialogDescription>}
      </div>
      <div className="min-w-0 px-5 pb-5 pt-2 sm:px-6">{typeof children === 'function' ? children(close) : children}</div>
    </>}
  </PortalModal>
}
