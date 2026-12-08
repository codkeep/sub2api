import { Copy } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'

type CopyButtonProps = {
  value: string
  label: string
  success: string
  error: string
  iconOnly?: boolean
  className?: string
}

export function HomeCopyButton({ value, label, success, error, iconOnly, className }: CopyButtonProps) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(success)
    } catch {
      toast.error(error)
    }
  }

  return (
    <Button variant="ghost" size={iconOnly ? 'icon' : 'sm'} className={className} title={label} aria-label={label} onClick={copy}>
      <Copy aria-hidden="true" />{!iconOnly && <span>{label}</span>}
    </Button>
  )
}
