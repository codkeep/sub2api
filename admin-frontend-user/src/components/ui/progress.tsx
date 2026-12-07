import * as ProgressPrimitive from '@radix-ui/react-progress'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Progress({ className, value = 0, max = 100, ...props }: ComponentProps<typeof ProgressPrimitive.Root>) {
  const limit = Number.isFinite(max) && max > 0 ? max : 100
  const bounded = Math.min(limit, Math.max(0, Number.isFinite(value) ? Number(value) : 0))
  return <ProgressPrimitive.Root className={cn('ui-progress relative h-1.5 w-full overflow-hidden rounded-full bg-secondary', className)} value={bounded} max={limit} {...props}>
    <ProgressPrimitive.Indicator className="size-full rounded-full bg-current transition-transform duration-300 ease-out motion-reduce:transition-none" style={{ transform: `translateX(-${100 * (1 - bounded / limit)}%)` }} />
  </ProgressPrimitive.Root>
}
