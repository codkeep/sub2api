import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { Children, Fragment, isValidElement, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const Select = SelectPrimitive.Root
const SelectValue = SelectPrimitive.Value

function SelectTrigger({ className, children, icon, ...props }: ComponentProps<typeof SelectPrimitive.Trigger> & { icon?: ReactNode }) {
  return <SelectPrimitive.Trigger className={cn('flex h-10 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 text-start text-sm shadow-sm transition-colors hover:bg-accent/40 focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none [&>svg]:size-4 [&>svg]:shrink-0', className)} {...props}>
    {icon}{children}<SelectPrimitive.Icon asChild><ChevronDown className="ml-auto opacity-60" aria-hidden="true" /></SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
}

function SelectContent({ children, className, ...props }: ComponentProps<typeof SelectPrimitive.Content>) {
  return <SelectPrimitive.Portal>
    <SelectPrimitive.Content position="popper" sideOffset={5} align="start" className={cn('ui-select-content min-w-[8rem] rounded-md bg-popover text-popover-foreground shadow-md', className)} {...props}>
      <SelectPrimitive.ScrollUpButton className="flex justify-center py-1"><ChevronUp className="size-4" /></SelectPrimitive.ScrollUpButton>
      <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
      <SelectPrimitive.ScrollDownButton className="flex justify-center py-1"><ChevronDown className="size-4" /></SelectPrimitive.ScrollDownButton>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
}

function SelectItem({ className, children, ...props }: ComponentProps<typeof SelectPrimitive.Item>) {
  return <SelectPrimitive.Item className={cn('relative flex min-h-8 cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-start text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50', className)} {...props}>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    <SelectPrimitive.ItemIndicator className="absolute right-2 inline-flex items-center"><Check className="size-4" /></SelectPrimitive.ItemIndicator>
  </SelectPrimitive.Item>
}

// Preserve the previous option and HTML form contracts while using Radix for
// the visible control. Radix reserves the empty item value for its placeholder.
type FieldProps = Pick<ComponentProps<'select'>, 'id' | 'name' | 'form' | 'disabled' | 'required' | 'className' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'title'> & {
  children: ReactNode; value?: string | number; defaultValue?: string | number; onValueChange?: (value: string) => void; icon?: ReactNode;
  renderOption?: (value: string, label: ReactNode) => ReactNode
}
const encode = (value: string) => `v:${value}`
function collectOptions(children: ReactNode) {
  const options = new Map<string, { value: string; label: ReactNode; disabled?: boolean }>()
  function visit(nodes: ReactNode) {
    Children.forEach(nodes, (option) => {
      if (!isValidElement<ComponentProps<'option'>>(option)) return
      if (option.type === Fragment) { visit(option.props.children); return }
      if (option.type !== 'option') return
      const label = option.props.children
      const value = String(option.props.value ?? label ?? '')
      if (!options.has(value)) options.set(value, { value, label, disabled: option.props.disabled })
    })
  }
  visit(children)
  return [...options.values()]
}

function SelectField({ children, value, defaultValue, onValueChange, name, form, disabled, required, icon, renderOption, ...trigger }: FieldProps) {
  const button = useRef<HTMLButtonElement>(null)
  const options = collectOptions(children)
  const initial = defaultValue == null ? options.find((option) => !option.disabled)?.value : String(defaultValue)
  const [local, setLocal] = useState(initial)
  const raw = value == null ? local ?? initial : String(value)
  const selected = options.find((option) => option.value === raw)
  useEffect(() => {
    if (value != null) return
    const owner = button.current?.form
    const reset = () => setLocal(initial)
    owner?.addEventListener('reset', reset)
    return () => owner?.removeEventListener('reset', reset)
  }, [initial, form, value])
  const visibleLabel = (option: (typeof options)[number]) => renderOption ? renderOption(option.value, option.label) : option.label
  return <>
    <Select value={selected ? encode(selected.value) : ''} disabled={disabled || !options.length} onValueChange={(next) => {
      const decoded = next.slice(2)
      if (value == null) setLocal(decoded)
      onValueChange?.(decoded)
    }}>
      <SelectTrigger ref={button} form={form} icon={icon} aria-required={required || undefined} {...trigger}><SelectValue placeholder="—"><span className="block min-w-0 flex-1 truncate">{selected && visibleLabel(selected)}</span></SelectValue></SelectTrigger>
      <SelectContent>{options.map((option) => <SelectItem key={option.value} value={encode(option.value)} disabled={option.disabled}>{visibleLabel(option)}</SelectItem>)}</SelectContent>
    </Select>
    {(name || required) && <select
      aria-hidden="true" tabIndex={-1} className="sr-only" name={name} form={form}
      disabled={disabled} required={required} value={selected?.value ?? ''}
      onChange={(event) => {
        if (value == null) setLocal(event.target.value)
        onValueChange?.(event.target.value)
      }}
      onInvalid={(event) => { event.preventDefault(); button.current?.focus() }}
    >
      {!options.some((option) => option.value === '') && !selected && <option value="" disabled />}
      {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
    </select>}
  </>
}

export { Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectField }
