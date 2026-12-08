import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { monitorProviderIcons } from './monitor-probe-icons'

const providers = {
  openai: ['OpenAI', 'from-emerald-50 to-emerald-100 text-emerald-600 dark:from-emerald-500/10 dark:to-emerald-500/20 dark:text-emerald-300', 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'],
  anthropic: ['Anthropic', 'from-orange-50 to-amber-100 text-orange-600 dark:from-orange-500/10 dark:to-amber-500/20 dark:text-orange-300', 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'],
  gemini: ['Gemini', 'from-sky-50 to-indigo-100 text-sky-600 dark:from-sky-500/10 dark:to-indigo-500/20 dark:text-sky-300', 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'],
  grok: ['Grok', 'from-zinc-50 to-neutral-200 text-zinc-700 dark:from-zinc-500/10 dark:to-neutral-500/20 dark:text-zinc-200', 'bg-zinc-100 text-zinc-700 dark:bg-zinc-500/15 dark:text-zinc-300'],
  antigravity: ['Antigravity', 'from-purple-50 to-purple-100 text-purple-600 dark:from-purple-500/10 dark:to-purple-500/20 dark:text-purple-300', 'bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300'],
  kimi: ['Kimi', 'from-pink-50 to-pink-100 text-pink-600 dark:from-pink-500/10 dark:to-pink-500/20 dark:text-pink-300', 'bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300'],
  zhipu: ['Zhipu GLM', 'from-indigo-50 to-indigo-100 text-indigo-600 dark:from-indigo-500/10 dark:to-indigo-500/20 dark:text-indigo-300', 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'],
  deepseek: ['DeepSeek', 'from-teal-50 to-teal-100 text-teal-600 dark:from-teal-500/10 dark:to-teal-500/20 dark:text-teal-300', 'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300'],
  minimax: ['MiniMax', 'from-rose-50 to-rose-100 text-muted-foreground dark:from-rose-500/10 dark:to-rose-500/20', 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'],
  opencode_go: ['OpenCode', 'from-amber-50 to-amber-100 text-amber-700 dark:from-amber-500/10 dark:to-amber-500/20 dark:text-amber-300', 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'],
  ollama_cloud: ['Ollama Cloud', 'from-zinc-50 to-neutral-200 text-zinc-700 dark:from-zinc-500/10 dark:to-neutral-500/20 dark:text-zinc-200', 'bg-zinc-100 text-zinc-700 dark:bg-zinc-500/15 dark:text-zinc-300'],
} as const

export function MonitorProbeProvider({ provider, name, group, model }: { provider: string; name: string; group: string; model: string }) {
  const { text } = usePortalPreferences()
  const [providerName, iconTone, badgeTone] = Object.hasOwn(providers, provider) ? providers[provider as keyof typeof providers] : [
    provider, 'from-card to-muted text-muted-foreground', 'bg-muted text-muted-foreground',
  ]
  const label = provider === 'zhipu' ? text('monitor.probe.provider.zhipu') : providerName || '-'
  const icon = Object.hasOwn(monitorProviderIcons, provider) ? monitorProviderIcons[provider] : undefined
  const caption = model === 'quota' ? text('monitor.probe.quota.label') : model
  return <>
    <span aria-hidden="true" className={cn('monitor-probe-icon grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br', iconTone)}>
      {icon ? <svg className="size-5" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd">{icon.paths.map((path, index) => <path key={index} d={path} />)}</svg>
        : <span className="text-[10px] font-bold">{(provider || '?').charAt(0).toUpperCase()}</span>}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-base font-semibold">{name}</span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
        <Badge variant="secondary" className={cn('shrink-0 border-0 px-1.5 text-[10px] leading-[15px]', badgeTone)}>{label}</Badge>
        <span className="truncate font-mono text-xs text-muted-foreground">{caption}</span>
        {group && <Badge variant="secondary" className="block max-w-[42%] shrink-0 truncate border-0 bg-muted px-1.5 text-[10px] leading-[15px] text-muted-foreground">{group}</Badge>}
      </span>
    </span>
  </>
}
