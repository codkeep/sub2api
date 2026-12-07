import { Check } from 'lucide-react'
import { BrandLink } from './PublicLayout'
import { usePortalPreferences } from './portal'

export function PortalFlowHeader({ current, quickstart = false }: { current: 'key' | 'payment'; quickstart?: boolean }) {
  const { text } = usePortalPreferences()
  const steps = quickstart
    ? [{ id: 'account', label: text('flowHeader.account') }, { id: 'key', label: text('flowHeader.apiKey') }, { id: 'payment', label: text('flowHeader.addFunds') }, { id: 'finish', label: text('flowHeader.finish') }]
    : [{ id: 'account', label: text('flowHeader.account') }, { id: 'payment', label: text('flowHeader.payment') }, { id: 'finish', label: text('flowHeader.finish') }]
  const active = steps.findIndex(({ id }) => id === current)
  return <header className="portal-flow-header">
    <div className="mx-auto w-fit max-w-full"><BrandLink to={quickstart ? '/dashboard' : '/purchase'} /></div>
    <ol className="portal-flow-steps" aria-label={quickstart ? text('flowHeader.quickstartSteps') : text('flowHeader.checkoutSteps')}>
      {steps.map(({ id, label }, index) => <li key={id} data-done={index < active} aria-current={index === active ? 'step' : undefined}>
        <span className="portal-step" aria-hidden="true">{index < active ? <Check className="size-3" /> : index + 1}</span>
        <span>{label}</span>
        {index < active && <span className="sr-only">{text('flowHeader.complete')}</span>}
      </li>)}
    </ol>
  </header>
}
