import { useId } from 'react'
import { usePortalPreferences } from './portal'

/** Decorative gateway diagram, drawn in the account entry palette. */
function GatewayDiagram() {
  const id = useId()
  const grid = `${id}-grid`
  const fade = `${id}-fade`
  const mask = `${id}-mask`
  return (
    <svg className="auth-entry-diagram" viewBox="0 0 560 322" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={grid} width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="var(--auth-diagram-grid)" />
        </pattern>
        <radialGradient id={fade}>
          <stop offset="35%" stopColor="white" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id={mask}><rect width="560" height="322" fill={`url(#${fade})`} /></mask>
      </defs>
      <rect width="560" height="322" fill={`url(#${grid})`} mask={`url(#${mask})`} />
      <g stroke="var(--auth-diagram-line)" strokeWidth="1.5">
        <path d="M128 83h37a18 18 0 0 1 18 18v14a18 18 0 0 0 18 18h20M128 239h37a18 18 0 0 0 18-18v-14a18 18 0 0 1 18-18h20M100 161h121" />
        <path d="M339 133h20a18 18 0 0 0 18-18v-14a18 18 0 0 1 18-18h37M339 189h20a18 18 0 0 1 18 18v14a18 18 0 0 0 18 18h37M339 161h121" />
        <path d="M280 57v45m0 118v45" />
        <circle cx="280" cy="54" r="3" fill="var(--auth-diagram-tile)" />
        <circle cx="280" cy="268" r="3" fill="var(--auth-diagram-tile)" />
        <rect x="207" y="88" width="146" height="146" rx="31" strokeDasharray="3 6" />
      </g>
      <g fill="var(--auth-diagram-tile)" stroke="var(--auth-diagram-line)">
        <rect x="88" y="63" width="40" height="40" rx="11" />
        <rect x="60" y="141" width="40" height="40" rx="11" />
        <rect x="88" y="219" width="40" height="40" rx="11" />
        <rect x="432" y="63" width="40" height="40" rx="11" />
        <rect x="460" y="141" width="40" height="40" rx="11" />
        <rect x="432" y="219" width="40" height="40" rx="11" />
      </g>
      <g stroke="var(--auth-diagram-ink)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="m105 78-5 5 5 5m6-10 5 5-5 5M74 157h12m-12 4h8m-8 4h10M103 234l5-3 5 3v10l-5 3-5-3z" />
        <path d="M445 87v-4m7 4V76m7 11v-7M474 161l4 4 8-8M445 236h14m-14 6h10" />
      </g>
      <rect x="221" y="102" width="118" height="118" rx="23" fill="var(--auth-diagram-tile)" stroke="var(--auth-diagram-line)" />
      <rect x="233" y="114" width="94" height="94" rx="16" fill="var(--auth-diagram-core)" />
      <g stroke="var(--auth-diagram-accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m280 138 27 13-27 13-27-13 27-13Z" fill="var(--auth-diagram-tile)" />
        <path d="m253 161 27 13 27-13m-54 10 27 13 27-13" />
        <path d="M200 161h12m136 0h12" />
      </g>
      <g fill="var(--auth-diagram-accent)">
        <circle cx="151" cy="83" r="3" /><circle cx="412" cy="239" r="3" />
        <circle cx="166" cy="161" r="3" /><circle cx="394" cy="161" r="3" />
      </g>
    </svg>
  )
}

export function AuthEntryStory() {
  const { text } = usePortalPreferences()
  const titleId = useId()
  return (
    <aside className="auth-entry-story" aria-labelledby={titleId}>
      <div className="auth-entry-story-copy">
        <p className="auth-entry-kicker">{text('auth.layout.workspaceLabel')}</p>
        <h2 id={titleId}>{text('auth.layout.workspaceTitle')}</h2>
        <p className="auth-entry-story-description">{text('auth.layout.workspaceDescription')}</p>
      </div>
      <GatewayDiagram />
    </aside>
  )
}
