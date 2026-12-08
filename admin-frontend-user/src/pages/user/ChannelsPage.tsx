import { useMemo, useRef, useState } from 'react'
import { Clock3, Globe2, Layers3, RefreshCw, Search, ShieldCheck } from 'lucide-react'

import { GroupLabel } from '@/components/common/GroupLabel'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatRate } from '@/lib/number-format'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/services/api'
import { usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import type { Channel, ChannelGroup, ChannelModel, ChannelPlatform } from '@/types'
import '@/styles/available-channels.css'

import { ChannelPricingDialog, type PricingSelection } from './ChannelPricingDialog'
import { monitorProviderIcons } from './monitor-probe-icons'
import { QueryResult } from './shared'

const platformNames = new Map([
  ['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['gemini', 'Gemini'], ['antigravity', 'Antigravity'],
  ['grok', 'Grok'], ['kimi', 'Kimi'], ['zhipu', 'Zhipu GLM'], ['deepseek', 'DeepSeek'], ['minimax', 'MiniMax'],
  ['opencode_go', 'OpenCode Go'], ['ollama_cloud', 'Ollama Cloud'], ['typesafe', 'TypeSafe'], ['command_code', 'Command Code'], ['cline', 'Cline'],
])

function platformLabel(platform: string) {
  return platformNames.get(platform.toLowerCase()) ?? platform
}

function matchChannels(items: Channel[], term: string) {
  if (!term) return items
  const matches = (value?: string | null) => Boolean(value?.toLowerCase().includes(term))
  return items.flatMap((item) => {
    if (matches(item.name) || matches(item.description)) return [item]
    const platforms = item.platforms.filter((section) =>
      matches(section.platform) || matches(platformLabel(section.platform)) ||
      section.groups.some((group) => matches(group.name)) || section.supported_models.some((model) => matches(model.name)),
    )
    return platforms.length ? [{ ...item, platforms }] : []
  })
}

type OpenPricing = (section: ChannelPlatform, model: ChannelModel, trigger: HTMLButtonElement) => void

export function ChannelsPage() {
  const { text } = usePortalPreferences()
  const channels = usePanelQuery('channels', [], api.availableChannels)
  const rates = usePanelQuery('group-rates', [], api.groupRates)
  const settings = usePublicSettingsQuery()
  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState<PricingSelection | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const pricingTrigger = useRef<HTMLButtonElement>(null)
  const term = search.trim().toLowerCase()
  const visible = useMemo(() => matchChannels(channels.data ?? [], term).filter((item) => item.platforms.length > 0), [channels.data, term])
  const busy = channels.isFetching || rates.isFetching
  const columnKeys = ['channel', 'description', 'platform', 'accessGroups', 'supportedModels'] as const
  const openPricing: OpenPricing = (section, model, trigger) => {
    pricingTrigger.current = trigger
    setSelection({ section, model })
  }
  const groupProps = { rates: rates.data ?? undefined, utcOffset: settings.data?.server_utc_offset }

  return <WorkspacePage title={text('channels.availableChannels')} className="portal-channels space-y-5">
    <div className="flex items-center justify-between gap-2">
      <div className="relative min-w-0 max-w-sm flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input ref={searchInput} className="pl-9" aria-label={text('channels.searchChannelsGroupsOrModels')} placeholder={text('channels.searchChannelsGroupsOrModels')} value={search} onChange={(event) => setSearch(event.target.value)} type="search" />
      </div>
      <Button variant="outline" className="shrink-0" disabled={busy} onClick={() => { void channels.refetch(); void rates.refetch() }}>
        <RefreshCw className={busy ? 'motion-safe:animate-spin' : undefined} aria-hidden="true" />{text('common.refresh')}
      </Button>
    </div>
    {rates.error && <p role="status" className="portal-callout rounded-lg p-3 text-xs">{text('channels.personalRatesCouldNotBeRefreshed')}</p>}
    <QueryResult query={channels}>{() => visible.length ? <>
      <div className="portal-table-scroll portal-channel-table">
        <table className="portal-data-table table-fixed text-left" aria-label={text('channels.availableChannels')}>
          <colgroup>{columnKeys.map((key) => <col data-column={key} key={key} />)}</colgroup>
          <thead><tr>{columnKeys.map((key) => <th key={key} scope="col">{text(`channels.${key}`)}</th>)}</tr></thead>
          {visible.map((channel, index) => <tbody key={`${channel.name}-${index}`}>
            {channel.platforms.map((section, sectionIndex) => <tr key={section.platform}>
              {sectionIndex === 0 && <>
                <th rowSpan={channel.platforms.length} scope="rowgroup" className="portal-channel-name">{channel.name}</th>
                <td rowSpan={channel.platforms.length}><p className="portal-channel-description">{channel.description || '—'}</p></td>
              </>}
              <th scope="row"><PlatformLabel platform={section.platform} /></th>
              <td><Groups groups={section.groups} {...groupProps} /></td>
              <td><Models section={section} onOpen={openPricing} /></td>
            </tr>)}
          </tbody>)}
        </table>
      </div>
      <div className="portal-channel-cards">{visible.map((channel, index) => <article className="portal-list-card portal-channel-card" key={`${channel.name}-${index}`}>
        <header className="portal-channel-card-identity">
          <h2 className="portal-channel-name">{channel.name}</h2>
          {channel.description && <p className="portal-channel-description">{channel.description}</p>}
        </header>
        {channel.platforms.map((section) => <section key={section.platform} className="portal-channel-card-section">
          <h3><PlatformLabel platform={section.platform} /></h3>
          <dl className="portal-channel-card-fields">
            <div><dt>{text('channels.accessGroups')}</dt><dd><Groups groups={section.groups} {...groupProps} /></dd></div>
            <div><dt>{text('channels.supportedModels')}</dt><dd><Models section={section} onOpen={openPricing} /></dd></div>
          </dl>
        </section>)}
      </article>)}</div>
    </> : <PageState empty={term ? text('channels.noChannelsMatchYourSearch') : text('channels.noChannelsAreAvailableToThis')} />}</QueryResult>
    {selection && <ChannelPricingDialog
      selection={selection}
      settings={settings.data}
      onClose={() => setSelection(null)}
      returnFocus={() => pricingTrigger.current?.getClientRects().length ? pricingTrigger.current : searchInput.current}
    />}
  </WorkspacePage>
}

function PlatformLabel({ platform }: { platform: string }) {
  const key = platform.toLowerCase()
  const icon = Object.hasOwn(monitorProviderIcons, key) ? monitorProviderIcons[key] : undefined
  return <span className="portal-channel-provider">
    <span className="portal-channel-provider-icon" aria-hidden="true">
      {icon ? <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd">{icon.paths.map((path, index) => <path key={index} d={path} />)}</svg> : <Layers3 />}
    </span>
    <span>{platformLabel(platform) || '—'}</span>
  </span>
}

function Groups({ groups, rates, utcOffset }: { groups: ChannelGroup[]; rates?: Record<number, number>; utcOffset?: string }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  if (!groups.length) return <span className="portal-channel-empty">—</span>
  return <div className="portal-channel-groups">
    {[true, false].map((exclusive) => {
      const matching = groups.filter((group) => !!group.is_exclusive === exclusive)
      if (!matching.length) return null
      const Icon = exclusive ? ShieldCheck : Globe2
      return <div key={String(exclusive)} className="portal-channel-group-panel flex flex-col gap-2 rounded-md p-2">
        <p className="portal-channel-group-category" data-exclusive={exclusive || undefined}>
          <Icon aria-hidden="true" />{exclusive ? text('channels.exclusive') : text('channels.public')}
        </p>
        <ul className="portal-channel-group-list" role="list">{matching.map((group) => {
          const personal = rates?.[group.id]
          const subscription = group.subscription_type === 'subscription'
          const rateHint = personal == null ? text('channels.defaultRate') : text('channels.personalRateDefault', { rate: formatRate(group.rate_multiplier, numberLocale) })
          return <li key={group.id} className="portal-channel-group-item">
            <div className="portal-channel-group-line">
              <GroupLabel group={group} variant="text" className="portal-channel-group-name">{group.name}</GroupLabel>
              <Badge variant="secondary" className="portal-channel-group-billing" data-subscription={subscription || undefined}>
                <span>{text(subscription ? 'channels.subscription' : 'channels.balance')}</span>
                <span className="portal-channel-rate" data-personal={personal != null || undefined} title={rateHint}>
                  {/* ×{personal ?? group.rate_multiplier} */}
                  {personal != null && <span aria-hidden="true">{text('channels.personal')}</span>}
                  <span className="sr-only"> {rateHint}</span>
                </span>
              </Badge>
              <div className="text-[11px] text-slate-400 dark:text-muted-foreground">× {formatRate(personal ?? group.rate_multiplier, numberLocale)} 倍率</div>
            </div>
            {group.peak_rate_enabled && group.peak_start && group.peak_end && <p className="portal-channel-peak" title={text('channels.peakHoursUseTheServerTime')}>
              <Clock3 aria-hidden="true" /><span>{text('channels.peak')} {group.peak_start}–{group.peak_end} {formatMultiplier(group.peak_rate_multiplier ?? 1, numberLocale)}{utcOffset ? ` (UTC${utcOffset})` : ''}</span>
            </p>}
          </li>
        })}</ul>
      </div>
    })}
  </div>
}

function Models({ section, onOpen }: { section: ChannelPlatform; onOpen: OpenPricing }) {
  const { text } = usePortalPreferences()
  if (!section.supported_models.length) return <span className="portal-channel-empty">{text('channels.noModelsListed')}</span>
  return <ul className="portal-channel-models" role="list">{section.supported_models.map((model) => {
    const label = text('channels.viewPricingFor', { model: model.name })
    return <li key={`${model.platform}/${model.name}`}>
      <Button
        variant="ghost"
        size="sm"
        className="portal-channel-model min-w-0 max-w-full justify-start whitespace-normal rounded-md text-left"
        data-priced={!!model.pricing || undefined}
        aria-haspopup="dialog"
        aria-label={label}
        title={model.pricing ? label : text('channels.pricing.thisChannelHasNotPublishedPricing')}
        onClick={(event) => onOpen(section, model, event.currentTarget)}
      >
        <span>{model.name}</span>
      </Button>
    </li>
  })}</ul>
}

export default ChannelsPage
