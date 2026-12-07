export interface GroupAppearance {
  platform?: string | null
  subscription_type?: string | null
}

// Match the legacy GroupBadge palette. Missing group metadata is neutral;
// an actual platform outside the palette keeps the legacy generic colors.
const platformTones = new Map<string, readonly [string, string]>([
  ['anthropic', ['amber', 'orange']],
  ['openai', ['green', 'emerald']],
  ['gemini', ['sky', 'blue']],
  ['antigravity', ['fuchsia', 'purple']],
  ['grok', ['zinc', 'zinc-subscription']],
  ['kimi', ['pink', 'pink']],
  ['zhipu', ['indigo', 'indigo']],
  ['deepseek', ['teal', 'teal']],
  ['minimax', ['rose', 'rose']],
  ['composite', ['cyan', 'cyan']],
])

export function groupTone(group?: GroupAppearance | null) {
  const platform = group?.platform?.trim().toLowerCase()
  if (!platform) return 'neutral'
  const subscription = group?.subscription_type === 'subscription'
  return platformTones.get(platform)?.[subscription ? 1 : 0] ?? (subscription ? 'violet' : 'emerald')
}

// Older error responses include only the group name, not its ID.
export function groupsByUniqueName<T extends { name: string }>(groups: readonly T[]) {
  const byName = new Map<string, T | undefined>()
  for (const group of groups) byName.set(group.name, byName.has(group.name) ? undefined : group)
  return byName
}
