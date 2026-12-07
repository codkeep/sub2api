import { useSyncExternalStore } from 'react'

const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
const matches = () => query?.matches ?? false
const subscribe = (listener: () => void) => {
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, matches, () => false)
}
