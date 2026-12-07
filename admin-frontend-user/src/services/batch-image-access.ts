import { api } from './api'
import { usePanelQuery } from './query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import type { ApiKey } from '@/types'

async function eligibleKeys(signal: AbortSignal): Promise<ApiKey[]> {
  const eligible: ApiKey[] = []
  let page = 1
  while (!signal.aborted) {
    const data = await api.keys({ page, page_size: 100, status: 'active', sort_by: 'created_at', sort_order: 'desc' }, signal)
    const items = data.items ?? []
    eligible.push(...items.filter((key) => key.status === 'active' && key.group?.platform === 'gemini' && key.group.allow_batch_image_generation === true))
    if (!items.length || page >= data.pages) break
    page++
  }
  return eligible
}

export function useBatchImageAccess() {
  const runMode = useAuthStore((state) => state.runMode)
  const query = usePanelQuery('keys', ['batch-image-access'], eligibleKeys, { enabled: runMode !== 'simple', staleTime: 90_000 })
  return { query, allowed: runMode !== 'simple' && Boolean(query.data?.length) }
}
