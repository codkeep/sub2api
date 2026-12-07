import { ArrowLeft, LayoutDashboard } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { usePortalPreferences } from '@/components/layout/portal'
import { useAuthStore } from '@/stores/auth-store'

export default function NotFoundPage() {
  const { text } = usePortalPreferences()
  const authenticated = useAuthStore((state) => state.status === 'authenticated')
  return (
    <main className="mx-auto flex min-h-[55dvh] max-w-xl flex-col items-start justify-center gap-5 px-6 py-12">
      <span className="rounded-md border bg-card px-2.5 py-1 font-mono text-sm text-muted-foreground">404</span>
      <h1 className="text-4xl font-semibold tracking-tight">{text('notFound.pageNotFound')}</h1>
      <p className="text-base leading-7 text-muted-foreground">{text('notFound.checkTheAddressOrReturnTo')}</p>
      <div className="flex flex-wrap gap-3">
        <Button asChild><Link to="/home"><ArrowLeft aria-hidden="true" />{text('notFound.backToHome')}</Link></Button>
        {authenticated && <Button asChild variant="outline"><Link to="/dashboard"><LayoutDashboard aria-hidden="true" />{text('notFound.openConsole')}</Link></Button>}
      </div>
    </main>
  )
}
