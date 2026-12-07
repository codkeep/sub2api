// The Go server already provides one settings-injected HTML fallback. Select
// one of its two inert Vite entries without changing either router's basename.
const adminPath = /^\/admin(?:\/|$)/i
const authEntry = /^\/(?:login|register|email-verify|forgot-password|reset-password)$/i
const authCallback = /^\/auth\/(?:callback|(?:linuxdo|wechat|dingtalk|oidc)\/callback|dingtalk\/email-completion|wechat\/payment\/callback)$/i
const paymentReturn = /^\/payment\/(?:qrcode|result|stripe|stripe-popup|airwallex)$/i
const tabKey = 'sub2api.frontend-entry'

export function selectFrontend(url, previous) {
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (adminPath.test(path) || path === '/setup') return 'legacy'
  if (authEntry.test(path) || authCallback.test(path)) {
    const redirect = url.searchParams.get('redirect')
    const callbackRedirect = authCallback.test(path) && new URLSearchParams(url.hash.slice(1)).get('redirect')
    if ([redirect, callbackRedirect].some(target => target && adminPath.test(target))) return 'legacy'
  }
  // Keep the originating UI for callbacks shared by both apps. Visiting an
  // ordinary user URL always starts the portal, even in a former admin tab.
  if (previous === 'legacy' && (authCallback.test(path) || paymentReturn.test(path))) return 'legacy'
  return 'portal'
}

export async function isSetupRequired(appConfig, request = fetch) {
  if (appConfig) return false // Normal server mode injected public settings.
  try {
    const response = await request('/setup/status', { cache: 'no-store', signal: AbortSignal.timeout(2500) })
    return response.ok && (await response.json()).data?.needs_setup === true
  } catch {
    return false // Keep both entries accessible if the probe fails.
  }
}

function rememberFrontend(url) {
  let previous
  try { previous = sessionStorage.getItem(tabKey) } catch { /* Optional tab affinity. */ }
  const entry = selectFrontend(url, previous)
  try { sessionStorage.setItem(tabKey, entry) } catch { /* Optional tab affinity. */ }
  return entry
}

function appendResource(resource, parent) {
  return new Promise(resolve => {
    resource.addEventListener('load', resolve, { once: true })
    resource.addEventListener('error', resolve, { once: true })
    parent.append(resource)
  })
}

async function start() {
  const url = new URL(location.href)
  if (url.pathname !== '/setup' && !window.__APP_CONFIG__ && await isSetupRequired(window.__APP_CONFIG__)) {
    location.replace('/setup')
    return
  }

  const entry = rememberFrontend(url)
  const header = document.getElementById(`release-${entry}-head`).content.cloneNode(true)
  const body = document.getElementById(`release-${entry}-body`).content.cloneNode(true)
  const scripts = [...header.querySelectorAll('script')]
  scripts.forEach(script => script.remove())

  const styles = [...header.querySelectorAll('link[rel="stylesheet"]')]
  const applied = styles.map(style => appendResource(style, document.head))
  document.head.append(header)
  document.body.append(body)

  const nonce = document.getElementById('release-entry').nonce
  for (const template of scripts) {
    // Scripts parsed inside templates do not execute. Re-create only the
    // selected app's external scripts, with the existing per-request nonce.
    const script = document.createElement('script')
    for (const { name, value } of template.attributes) script.setAttribute(name, value)
    if (nonce && nonce !== '__CSP_NONCE_VALUE__') script.nonce = nonce
    if (script.type === 'module') {
      await Promise.all(applied)
    }
    await appendResource(script, document.head)
  }
}

if (typeof document !== 'undefined') void start()
