import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

const DropdownMenu = Menu.Root
const DropdownMenuTrigger = Menu.Trigger
const DropdownMenuLabel = Menu.Label
const DropdownMenuGroup = Menu.Group
const DropdownMenuRadioGroup = Menu.RadioGroup

function DropdownMenuContent({ className, sideOffset = 6, inline, ...props }: ComponentProps<typeof Menu.Content> & { inline?: boolean }) {
  const content = <Menu.Content sideOffset={sideOffset} className={cn('ui-menu-content rounded-lg bg-popover p-1 text-popover-foreground shadow-md', className)} {...props} />
  return inline ? content : <Menu.Portal>{content}</Menu.Portal>
}

const itemClasses = 'flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={cn(itemClasses, className)} {...props} />
}

function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Menu.RadioItem>) {
  return <Menu.RadioItem className={cn(itemClasses, className)} {...props}>
    {children}
    <Menu.ItemIndicator className="ms-auto"><Check className="size-4" aria-hidden="true" /></Menu.ItemIndicator>
  </Menu.RadioItem>
}

function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('my-1 h-px bg-border', className)} {...props} />
}

export { DropdownMenu, DropdownMenuTrigger, DropdownMenuLabel, DropdownMenuGroup, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator }
