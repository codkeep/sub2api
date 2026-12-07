import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Bell, ChevronLeft, ChevronRight, Megaphone, Pause, Play, X } from 'lucide-react'
import MarkdownDocument from '@/components/common/MarkdownDocument'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { api } from '@/services/api'
import { useAnnouncementsQuery, usePanelMutation } from '@/services/query-hooks'
import { formatLocale } from '@/i18n'
import { formatNumber } from '@/lib/number-format'
import { useReducedMotion } from '@/lib/use-reduced-motion'
import { errorMessage, usePortalPreferences } from './portal'

const rotationMs = 6000
const palettes = ['violet', 'magenta', 'blue', 'teal'] as const
const subscribeVisibility = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const visible = () => document.visibilityState === 'visible'

export default function AnnouncementMenu() {
  const { locale, text } = usePortalPreferences()
  const announcements = useAnnouncementsQuery()
  const markRead = usePanelMutation(api.markAnnouncementRead, ['announcements'])
  const items = announcements.data ?? []
  const [open, setOpen] = useState(false)
  const [paused, setPaused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [slide, setSlide] = useState<{ id: number; previous: number; direction: 'next' | 'previous' }>()
  const body = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  const pageVisible = useSyncExternalStore(subscribeVisibility, visible, () => false)
  const current = items.find((entry) => entry.id === slide?.id) ?? items.find((entry) => !entry.read_at) ?? items[0]
  const index = current ? items.indexOf(current) : -1
  const previous = items.find((entry) => entry.id === slide?.previous)
  const multiple = items.length > 1
  const nextId = multiple ? items[(index + 1) % items.length].id : undefined
  const running = nextId != null && !open && !paused && !hovered && !focused && !reduceMotion && pageVisible
  const label = text('announcements.announcements')

  useEffect(() => {
    if (!running || nextId == null || current == null) return
    const id = current.id
    const timer = window.setTimeout(() => setSlide({ id: nextId, previous: id, direction: 'next' }), rotationMs)
    return () => window.clearTimeout(timer)
  }, [running, current, nextId])

  function move(offset: -1 | 1) {
    if (!current || !multiple) return
    setSlide({ id: items[(index + offset + items.length) % items.length].id, previous: current.id, direction: offset === 1 ? 'next' : 'previous' })
    markRead.reset()
    body.current?.scrollTo({ top: 0 })
  }

  const date = current?.created_at ? new Date(current.created_at) : null
  const title = current?.title || label
  return <Dialog open={open} onOpenChange={setOpen}>
    <div className="portal-announcement" data-palette={index >= 0 ? palettes[index % palettes.length] : undefined}
      data-direction={slide?.direction} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}>
      <DialogTrigger aria-label={current ? `${label}：${title}` : label} className="portal-announcement-trigger">
        {previous && previous.id !== current?.id && slide?.id === current?.id && <span key={`out:${previous.id}`} aria-hidden="true" className="portal-announcement-row" data-slide="out"><Megaphone /><span className="truncate">{previous.title}</span><ArrowRight /></span>}
        <span key={`in:${current?.id ?? 'empty'}`} className="portal-announcement-row" data-slide={slide?.id === current?.id && slide != null ? 'in' : undefined} aria-hidden="true">
          {current ? <Megaphone /> : <Bell />}
          <span className="truncate">{title}</span>
          {current && !current.read_at && <span className="portal-announcement-unread" />}
          <ArrowRight className="portal-announcement-arrow" />
        </span>
      </DialogTrigger>
      {multiple && <div className="portal-announcement-controls" role="group" aria-label={text('announcements.announcementRotationControls')}>
        <button type="button" aria-label={text('announcements.previousAnnouncement')} onClick={() => move(-1)}><ArrowUp aria-hidden="true" /></button>
        <button type="button" aria-label={text('announcements.nextAnnouncement')} onClick={() => move(1)}><ArrowDown aria-hidden="true" /></button>
        {!reduceMotion && <button type="button" aria-label={paused ? text('announcements.resumeRotation') : text('announcements.pauseRotation')} onClick={() => setPaused(!paused)}>{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</button>}
      </div>}
    </div>
    <DialogContent aria-describedby={undefined} className="portal-announcement-dialog">
      <header className="portal-announcement-heading">
        <span className="portal-announcement-mark"><Megaphone aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          {current && <p className="mb-0.5 text-xs font-medium text-muted-foreground">{label}</p>}
          <DialogTitle className="text-lg font-semibold leading-snug tracking-tight">{title}</DialogTitle>
          {date && Number.isFinite(date.getTime()) && <time className="mt-1 block text-xs text-muted-foreground" dateTime={current?.created_at}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date)}</time>}
        </div>
        <DialogClose asChild><Button type="button" variant="ghost" size="icon" aria-label={text('announcements.closeAnnouncements')}><X aria-hidden="true" /></Button></DialogClose>
      </header>
      <div ref={body} className="portal-announcement-body" role="region" aria-label={text('announcements.announcementContent')} tabIndex={0}>
        {announcements.isPending && <p role="status">{text('announcements.loadingAnnouncements')}</p>}
        {announcements.isError && !current && <div className="space-y-3"><p role="alert">{errorMessage(announcements.error, text('announcements.announcementsCouldNotBeLoaded'))}</p><Button size="sm" variant="outline" onClick={() => void announcements.refetch()} disabled={announcements.isFetching}>{text('common.retry')}</Button></div>}
        {announcements.isSuccess && !current && <p className="text-muted-foreground">{text('announcements.noAnnouncements')}</p>}
        {current && <MarkdownDocument source={current.content} anchorPrefix={`announcement-${current.id}`} embedded />}
        {markRead.isError && <p role="alert" className="mt-4 text-sm text-destructive">{errorMessage(markRead.error, text('announcements.theAnnouncementCouldNotBeMarked'))}</p>}
      </div>
      {!!current && (multiple || !current.read_at) && <footer className="portal-announcement-footer">
        {multiple && <div className="flex items-center gap-1" role="group" aria-label={label}>
          <Button type="button" variant="ghost" size="icon" onClick={() => move(-1)} aria-label={text('announcements.previousAnnouncement')}><ChevronLeft aria-hidden="true" /></Button>
          <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">{formatNumber(index + 1, formatLocale(locale))} / {formatNumber(items.length, formatLocale(locale))}</span>
          <Button type="button" variant="ghost" size="icon" onClick={() => move(1)} aria-label={text('announcements.nextAnnouncement')}><ChevronRight aria-hidden="true" /></Button>
        </div>}
        {!current.read_at && <Button type="button" size="sm" className="ml-auto" disabled={markRead.isPending} onClick={() => markRead.mutate(current.id)}>{text('announcements.markAsRead')}</Button>}
      </footer>}
    </DialogContent>
  </Dialog>
}
