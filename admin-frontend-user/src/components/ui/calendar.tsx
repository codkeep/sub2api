import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ComponentProps } from 'react'
import { DayPicker } from 'react-day-picker'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const navButton = cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-8 rounded-md aria-disabled:pointer-events-none aria-disabled:opacity-40')

// shadcn Calendar (React DayPicker), using the portal's Tailwind 3 tokens.
export function Calendar({ className, classNames, components, showOutsideDays = true, ...props }: ComponentProps<typeof DayPicker>) {
  return <DayPicker
    navLayout="around"
    showOutsideDays={showOutsideDays}
    className={cn('w-fit max-w-full p-3', className)}
    classNames={{
      months: 'flex flex-wrap gap-4',
      month: 'grid grid-cols-[2rem_1fr_2rem] items-center gap-y-1',
      button_previous: cn(navButton, 'z-10 col-start-1 row-start-1'),
      button_next: cn(navButton, 'z-10 col-start-3 row-start-1'),
      month_caption: 'col-span-3 col-start-1 row-start-1 flex h-8 items-center justify-center px-8 text-sm font-semibold',
      dropdowns: 'flex items-center gap-1.5',
      dropdown_root: 'relative rounded-md bg-secondary has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
      dropdown: 'absolute inset-0 h-full w-full cursor-pointer opacity-0',
      caption_label: 'pointer-events-none flex h-7 items-center gap-1 px-1.5 text-xs [&>svg]:size-3 [&>svg]:text-muted-foreground',
      month_grid: 'col-span-3 table-fixed border-collapse',
      weekday: 'h-8 p-0 text-center text-xs font-normal text-muted-foreground',
      day: 'group/day size-8 p-0 text-center',
      day_button: cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-8 rounded-md text-xs font-normal tabular-nums aria-disabled:opacity-50 group-data-[today=true]/day:bg-accent group-data-[today=true]/day:font-semibold group-data-[selected=true]/day:bg-brand group-data-[selected=true]/day:text-white dark:group-data-[selected=true]/day:text-background'),
      outside: 'text-muted-foreground',
      disabled: 'opacity-50',
      hidden: 'invisible',
      ...classNames,
    }}
    components={{
      Chevron: ({ orientation, className }) => {
        const Icon = orientation === 'left' ? ChevronLeft : orientation === 'right' ? ChevronRight : ChevronDown
        return <Icon className={cn('size-4', className)} aria-hidden="true" />
      },
      ...components,
    }}
    {...props}
  />
}
