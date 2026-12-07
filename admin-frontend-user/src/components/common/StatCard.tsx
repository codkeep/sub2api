import type { ReactNode } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export function StatCard({ title, value, detail, icon }: { title: string; value: ReactNode; detail?: ReactNode; icon?: ReactNode }) {
  return <Card>
    <CardHeader className="flex-row items-center justify-between gap-2 p-5 pb-2">
      <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      {icon && <span aria-hidden="true" className="text-muted-foreground">{icon}</span>}
    </CardHeader>
    <CardContent className="space-y-1 p-5 pt-0">
      <p className="break-words text-2xl font-semibold tabular-nums">{value}</p>
      {detail != null && <p className="text-xs text-muted-foreground">{detail}</p>}
    </CardContent>
  </Card>
}
