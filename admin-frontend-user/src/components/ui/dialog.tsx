import * as DialogPrimitive from '@radix-ui/react-dialog'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close
const DialogTitle = DialogPrimitive.Title
const DialogDescription = DialogPrimitive.Description

function DialogContent({ className, children, overlayClassName, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { overlayClassName?: string }) {
  return <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className={cn('ui-dialog-overlay', overlayClassName)} />
    <DialogPrimitive.Content className={cn('ui-dialog-content', className)} {...props}>{children}</DialogPrimitive.Content>
  </DialogPrimitive.Portal>
}

export { Dialog, DialogTrigger, DialogClose, DialogTitle, DialogDescription, DialogContent }
