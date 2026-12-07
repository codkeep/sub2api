// This cosmetic cache is shared with public/portal-bootstrap.js. It contains no session data.
const siteNameKey = 'portal.site-name.v1'

const readName = (value: unknown) => typeof value === 'string' ? value.trim() : ''

let cachedSiteName = ''
let observedSiteName: string | undefined
try {
  if (typeof window !== 'undefined') cachedSiteName = readName(window.sessionStorage.getItem(siteNameKey))
} catch { /* The branding cache is optional. */ }

export function resolveSiteName(configured: unknown, fallback: string, injectedPlaceholder = false) {
  // After an API response, changing language must not restore the original HTML's snapshot.
  if (injectedPlaceholder && observedSiteName !== undefined) return observedSiteName || fallback
  // An explicit empty setting overrides previously cached branding.
  return (typeof configured === 'string' ? readName(configured) : cachedSiteName) || fallback
}

export function rememberSiteName(configured: unknown) {
  if (typeof configured !== 'string') return
  const name = readName(configured)
  observedSiteName = name
  if (cachedSiteName === name) return
  cachedSiteName = name
  try {
    if (name) window.sessionStorage.setItem(siteNameKey, name)
    else window.sessionStorage.removeItem(siteNameKey)
  } catch { /* The current page continues to use the live name. */ }
}
