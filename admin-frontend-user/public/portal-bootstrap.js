/* global document, window, navigator, MutationObserver */
// Apply the same appearance preferences as app-store.ts before the first paint.
(() => {
  const root = document.documentElement
  let theme
  let locale
  try {
    theme = window.localStorage.getItem('theme')
    locale = window.localStorage.getItem('sub2api_locale')
  } catch {
    // Browser storage may be disabled; use system defaults.
  }
  const dark = theme === 'dark' || (theme !== 'light' && window.matchMedia?.('(prefers-color-scheme: dark)').matches === true)
  root.classList.toggle('dark', dark)
  root.lang = locale === 'zh' || locale === 'en' ? locale : (navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en')

  const zh = root.lang === 'zh'
  const fallback = zh ? '用户门户' : 'User Portal'
  function applyStartupBrand() {
    const label = document.querySelector('[data-startup-site-name]')
    if (!label) return false
    // The Go server can inject this after the early theme script in <head>.
    const configured = window.__APP_CONFIG__?.site_name
    const injected = typeof configured === 'string' ? configured.trim() : undefined
    let name = injected
    try {
      const storage = window.sessionStorage
      const key = 'portal.site-name.v1'
      if (injected === undefined) name = storage.getItem(key)?.trim()
      else if (injected) storage.setItem(key, injected)
      else storage.removeItem(key)
    } catch { /* Optional branding cache. */ }
    name ||= fallback
    label.textContent = name
    document.title = `${name} · ${zh ? 'AI API 网关' : 'AI API Gateway'}`
    return true
  }
  if (!applyStartupBrand()) {
    // Apply as soon as the startup markup exists, without waiting for React's scripts.
    const observer = new MutationObserver(() => { if (applyStartupBrand()) observer.disconnect() })
    observer.observe(root, { childList: true, subtree: true })
    document.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true })
  }
})()
