import { useTranslation } from '@/i18n/react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useEffect, useMemo } from 'react'
import { safeWebUrl } from '@/components/layout/portal'
import { API_BASE_URL } from '@/services/request'

type Heading = { id: string; text: string; level: number }

function pageAsset(src: string, slug?: string) {
  const web = safeWebUrl(src, true)
  if (web || !slug) return web
  if (/^(?:[a-z][a-z0-9+.-]*:|[/?#])/i.test(src) || src.includes('\\')) return undefined
  const [file, suffix = ''] = src.split(/([?#].*)/, 2)
  const parts = file.split('/').filter((part) => part && part !== '.')
  try {
    const decoded = parts.map((part) => decodeURIComponent(part))
    if (!decoded.length || decoded.some((part) => part === '..' || part === '.' || /[\\/]/.test(part))) return undefined
    return `${API_BASE_URL}/pages/${encodeURIComponent(slug)}/images/${decoded.map(encodeURIComponent).join('/')}${suffix}`
  } catch { return undefined }
}

function render(source: string, slug: string | undefined, anchorPrefix: string) {
  const fragment = DOMPurify.sanitize(marked.parse(source, { async: false }), {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['iframe', 'form', 'input', 'button', 'video', 'audio', 'style', 'link', 'base', 'object', 'embed'],
    FORBID_ATTR: ['id', 'name', 'style', 'srcset', 'target', 'ping', 'download'],
  })
  const wrapper = document.createElement('div')
  if (fragment) wrapper.append(fragment)
  const headings: Heading[] = []
  const anchors = new Map<string, string>()
  for (const heading of wrapper.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const title = heading.textContent?.trim() ?? ''
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
    heading.id = `${anchorPrefix}-${headings.length + 1}`
    if (slug && !anchors.has(slug)) anchors.set(slug, heading.id)
    const level = Number(heading.tagName.slice(1))
    headings.push({ id: heading.id, text: title, level })
  }
  for (const link of wrapper.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')?.trim() ?? ''
    if (href.startsWith('#')) {
      let target: string | undefined
      try { target = anchors.get(decodeURIComponent(href.slice(1))) } catch { /* Invalid anchor. */ }
      if (target) link.setAttribute('href', `#${target}`)
      else link.removeAttribute('href')
    } else if (!safeWebUrl(href, true) && !/^mailto:/i.test(href)) {
      link.removeAttribute('href')
    }
    link.setAttribute('rel', 'noopener noreferrer')
  }
  for (const image of wrapper.querySelectorAll('img')) {
    const src = pageAsset(image.getAttribute('src')?.trim() ?? '', slug)
    if (!src) { image.remove(); continue }
    image.setAttribute('src', src)
    image.setAttribute('loading', 'lazy')
    image.setAttribute('referrerpolicy', 'no-referrer')
  }
  return { html: wrapper.innerHTML, headings }
}

export default function MarkdownDocument({ source, slug, anchorPrefix = 'portal-doc', embedded = false }: { source: string; slug?: string; anchorPrefix?: string; embedded?: boolean }) {
  const text = useTranslation()
  const { html, headings } = useMemo(() => render(source, slug, anchorPrefix), [source, slug, anchorPrefix])
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (headings.some((heading) => heading.id === id)) document.getElementById(id)?.scrollIntoView()
  }, [headings])
  return <>
    {!embedded && headings.filter((heading) => heading.level <= 4).length > 1 && <nav aria-label={text('document.contentsLabel')} className="portal-callout mb-6 rounded-lg px-4 py-3 text-sm"><p className="mb-1 font-medium">{text('document.contents')}</p><ul className="space-y-1">{headings.filter((heading) => heading.level <= 4).map((heading) => <li key={heading.id} style={{ paddingInlineStart: Math.max(heading.level - 2, 0) * 12 }}><a className="text-muted-foreground hover:text-foreground hover:underline" href={`#${heading.id}`}>{heading.text}</a></li>)}</ul></nav>}
    <div className="portal-markdown" dangerouslySetInnerHTML={{ __html: html }} />
  </>
}
