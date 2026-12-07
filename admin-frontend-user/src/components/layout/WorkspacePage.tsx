import type { ReactNode } from 'react'

export function WorkspacePage({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  // Keep the accessible heading outside the content's spacing layout.
  return <>
    <h1 className="sr-only">{title}</h1>
    {className ? <div className={className}>{children}</div> : children}
  </>
}
