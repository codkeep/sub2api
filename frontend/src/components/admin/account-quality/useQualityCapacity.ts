import { shallowRef, watch } from 'vue'
import { accountQuality as api, type QualityAccount } from '@/api/admin/accountQuality'

// Only load live concurrency for the current page. Ignore superseded responses.
export function useQualityCapacity(visible: () => readonly QualityAccount[]) {
  const capacity = shallowRef<Record<string, number>>({})
  watch(visible, (accounts, _, onCleanup) => {
    capacity.value = {}
    const ids = accounts.filter(account => account.available).map(account => account.id)
    if (!ids.length) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void api.capacity(ids, controller.signal).then(value => {
        if (!controller.signal.aborted) capacity.value = value
      }).catch(() => { /* capacity stays unknown */ })
    }, 150)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  }, { immediate: true })
  return capacity
}
