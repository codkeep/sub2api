import { GroupLabel, groupOptionRenderer } from '@/components/common/GroupLabel'
import { SelectField as Select } from '@/components/ui/select'
import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ArrowDownUp, Box, Coins, Globe2, Info, Layers3, RefreshCw, Search, Tag, X, type LucideIcon } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import MarkdownDocument from '@/components/common/MarkdownDocument'
import { PageHeader } from '@/components/common/PageHeader'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { Pagination } from '@/components/common/Pagination'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatLocale } from '@/i18n'
import { formatMultiplier, formatNumber, formatRate } from '@/lib/number-format'
import { usePublicSettingsQuery } from '@/services/query-hooks'
import type { PublicSettings } from '@/types'
import { billingLabel, billingMode, groupRate, type PlazaGroup, type PlazaModel, type PlazaResponse } from './model-plaza-pricing'
import { entryKey, ModelCatalogTable, ModelGroupTable } from './ModelCatalogTable'
import { PlazaPricingDialog, type PlazaSelection } from './PlazaPricingDialog'
import { count, QueryResult, Section } from './shared'
import { useModelPlaza } from './use-model-plaza'
import '@/styles/model-catalog.css'

const knownModes = ['token', 'per_request', 'image', 'video']
const emptyGroups: PlazaGroup[] = []
type Results = { group: PlazaGroup; models: PlazaModel[] }[]
type Sort = 'default' | 'name' | 'cost'

function matchSort(sort: Sort, a: PlazaModel, b: PlazaModel) {
  if (sort === 'name') return a.name.localeCompare(b.name)
  const aToken = billingMode(a) === 'token'
  const bToken = billingMode(b) === 'token'
  if (aToken !== bToken) return aToken ? -1 : 1
  if (sort === 'cost') {
    const difference = (a.pricing?.input_price ?? Infinity) - (b.pricing?.input_price ?? Infinity)
    return difference || a.name.localeCompare(b.name)
  }
  const difference = (b.official_pricing?.output_price ?? -Infinity) - (a.official_pricing?.output_price ?? -Infinity)
  return difference || b.name.localeCompare(a.name)
}

function Facet({ icon: Icon, label, value, onChange, children, renderOption, active = !!value }: { icon: LucideIcon; label: string; value: string; onChange: (value: string) => void; children: ReactNode; renderOption?: ComponentProps<typeof Select>['renderOption']; active?: boolean }) {
  return <Select className="model-facet" data-active={active || undefined} icon={<Icon aria-hidden="true" />} aria-label={label} value={value} onValueChange={onChange} renderOption={renderOption}>{children}</Select>
}

function CatalogList({ entries, settings, sort, showReference, onSelect }: { entries: Results; settings: PublicSettings; sort: Sort; showReference: boolean; onSelect: (row: PlazaSelection) => void }) {
  const { text } = usePortalPreferences()
  const [page, setPage] = useState(1)
  const pageSize = 30
  const models = useMemo(() => {
    const all = entries.flatMap(({ group, models }) => models.map((model) => ({ group, model })))
    if (sort !== 'default') all.sort((a, b) => matchSort(sort, a.model, b.model))
    return all
  }, [entries, sort])
  const pages = Math.ceil(models.length / pageSize)
  const current = Math.min(page, Math.max(1, pages))
  return <div className="model-catalog-results">
    <ModelCatalogTable entries={models.slice((current - 1) * pageSize, current * pageSize)} settings={settings} includeGroup showReference={showReference} onSelect={onSelect} />
    <Pagination label={text('models.modelPages')} page={current} pages={pages} total={models.length} pageSize={pageSize} onChange={setPage} />
  </div>
}

function ModelCatalog({ data, settings, authenticated, refresh }: { data: PlazaResponse; settings: PublicSettings; authenticated: boolean; refresh?: ReactNode }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const [params, setParams] = useSearchParams()
  const [platformValue, setPlatform] = useState('')
  const [groupValue, setGroup] = useState('')
  const [rateValue, setRate] = useState('')
  const [modeValue, setMode] = useState('')
  const [sort, setSort] = useState<Sort>('default')
  const [grouped, setGrouped] = useState(true)
  const [showReference, setShowReference] = useState(false)
  const [selected, setSelected] = useState<{ group: number; model: string } | null>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const search = String(params.get('q') ?? '')
  const term = search.trim().toLowerCase()
  const groups = data.groups ?? emptyGroups
  const { facets, platforms, rates, modes } = useMemo(() => {
    const facetModes = new Set<string>()
    const facets = groups.map((group) => {
      const platforms = new Set([group.platform].filter(Boolean))
      for (const model of group.models) {
        if (model.platform) platforms.add(model.platform)
        if (model.pricing) facetModes.add(billingMode(model))
      }
      return { group, id: String(group.id), rate: String(groupRate(group)), platforms }
    })
    return {
      facets,
      platforms: [...new Set(facets.flatMap(({ platforms }) => [...platforms]))].sort(),
      rates: [...new Set(facets.map(({ rate }) => rate))].sort((a, b) => Number(a) - Number(b)),
      modes: [...knownModes, ...[...facetModes].filter((item) => !knownModes.includes(item))].filter((item) => facetModes.has(item)),
    }
  }, [groups])
  const mode = modes.includes(modeValue) ? modeValue : ''
  const billingModes = ['', ...modes]
  // As in the legacy catalog, a facet only disables incompatible values in the other dimensions.
  const { platform, activeGroup, groupId, rate, options, results, counts, total } = useMemo(() => {
    const platform = platforms.includes(platformValue) ? platformValue : ''
    const activeGroup = facets.find(({ id }) => id === groupValue)
    const groupId = activeGroup?.id ?? ''
    const rate = rates.includes(rateValue) ? rateValue : ''
    const options = { platform: new Set<string>(), group: new Set<string>(), rate: new Set<string>() }
    const results: Results = []
    const counts = new Map<string, number>()
    let total = 0
    for (const facet of facets) {
      const matchesGroup = !groupId || facet.id === groupId
      const matchesRate = !rate || facet.rate === rate
      const matchesPlatform = !platform || facet.platforms.has(platform)
      if (matchesGroup && matchesRate) for (const item of facet.platforms) options.platform.add(item)
      if (matchesPlatform && matchesRate) options.group.add(facet.id)
      if (matchesPlatform && matchesGroup) options.rate.add(facet.rate)
      if (!matchesGroup || !matchesRate || !matchesPlatform) continue
      const { group } = facet
      const groupMatchesTerm = [group.name, group.platform].some((value) => value?.toLowerCase().includes(term))
      const models = group.models.filter((model) => (!platform || group.platform === platform || model.platform === platform)
        && (!term || groupMatchesTerm || [model.name, model.platform].some((value) => value?.toLowerCase().includes(term))))
      if (models.length || (!term && !group.models.length)) results.push({ group, models })
      total += models.length
      for (const model of models) {
        if (!model.pricing) continue
        const type = billingMode(model)
        counts.set(type, (counts.get(type) ?? 0) + 1)
      }
    }
    results.sort((a, b) => groupRate(a.group) - groupRate(b.group) || a.group.name.localeCompare(b.group.name))
    return { platform, activeGroup, groupId, rate, options, results, counts, total }
  }, [facets, platforms, rates, groupValue, platformValue, rateValue, term])
  const visible = useMemo(() => results.flatMap(({ group, models }) => {
    const matching = mode ? models.filter((model) => model.pricing && billingMode(model) === mode) : [...models]
    return matching.length || !mode ? [{ group, models: matching.sort((a, b) => matchSort(sort, a, b)) }] : []
  }), [results, mode, sort])
  const selectedGroup = selected && groups.find((group) => group.id === selected.group)
  const selectedModel = selectedGroup && selectedGroup.models.find((model) => entryKey(model) === selected.model)
  const selection = selectedGroup && selectedModel ? { group: selectedGroup, model: selectedModel } : null
  const choose = ({ group, model }: PlazaSelection) => setSelected({ group: group.id, model: entryKey(model) })
  const resultCount = mode ? (counts.get(mode) ?? 0) : total

  function setSearch(value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set('q', value)
    else next.delete('q')
    setParams(next, { replace: true, preventScrollReset: true })
  }
  function resetFilters() {
    setSearch(''); setPlatform(''); setGroup(''); setRate(''); setMode('')
    searchField.current?.focus()
  }
  const activeFilters = [
    { id: 'q', label: text('models.search', { search }), active: !!term, clear: () => setSearch('') },
    { id: 'platform', label: platform, active: !!platform, clear: () => setPlatform('') },
    { id: 'group', label: activeGroup?.group.name ?? '', active: !!groupId, clear: () => setGroup('') },
    { id: 'rate', label: text('models.groupRate', { rate: formatRate(Number(rate), numberLocale) }), active: !!rate, clear: () => setRate('') },
    { id: 'mode', label: billingLabel(mode, text), active: !!mode, clear: () => setMode('') },
  ].filter((filter) => filter.active)
  const canGroup = visible.length > 0 && (grouped || !resultCount)
  const groupViewLabel = text('models.groupView')
  const referenceLabel = text('models.officialReference')

  return <Tabs value={mode} onValueChange={setMode} activationMode="manual" className="model-catalog-content">
    {data.description?.trim() && <div className="model-catalog-copy rounded-lg border bg-card px-4 py-3"><MarkdownDocument source={data.description} /></div>}
    {!authenticated && <p className="model-catalog-note"><Info aria-hidden="true" />{text('models.onlyPublicGroupsAndDefaultPrices')}</p>}
    <section className="model-catalog-toolbar" aria-label={text('models.modelFiltersAndDisplay')}>
      <div className="model-facets">
        <div className="model-search">
          <Search aria-hidden="true" />
          <Input ref={searchField} aria-label={text('models.searchModels')} placeholder={text('models.searchModelsPlatformsOrGroups')} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search && <Button type="button" variant="ghost" size="icon" className="model-icon-action" aria-label={text('models.clearSearch')} onClick={() => { setSearch(''); searchField.current?.focus() }}><X aria-hidden="true" /></Button>}
        </div>
        <Facet icon={Globe2} label={text('models.platform')} value={platform} onChange={setPlatform}><option value="">{text('models.allPlatforms')}</option>{platforms.map((item) => <option key={item} disabled={platform !== item && !options.platform.has(item)}>{item}</option>)}</Facet>
        <Facet icon={Layers3} label={text('models.accessGroup')} value={groupId} onChange={setGroup} renderOption={groupOptionRenderer(groups)}><option value="">{text('models.allGroups')}</option>{facets.map(({ id, group }) => <option key={id} value={id} disabled={groupId !== id && !options.group.has(id)}>{group.name}</option>)}</Facet>
        <Facet icon={Coins} label={text('models.groupRate2')} value={rate} onChange={setRate}><option value="">{text('models.allRates')}</option>{rates.map((item) => <option key={item} value={item} disabled={rate !== item && !options.rate.has(item)}>{formatMultiplier(Number(item), numberLocale)}</option>)}</Facet>
        <Facet icon={ArrowDownUp} label={text('models.sortModels')} value={sort} active={sort !== 'default'} onChange={(value) => { if (value === 'name' || value === 'cost' || value === 'default') setSort(value) }}><option value="default">{text('models.defaultOrder')}</option><option value="name">{text('models.name')}</option><option value="cost">{text('models.baseInputPrice')}</option></Facet>
      </div>
      <TabsList aria-label={text('models.billingMode')} actions={
        <div className="model-view-toggles" role="group" aria-label={text('models.catalogDisplay')}>
          <button type="button" className="model-toggle" aria-label={groupViewLabel} title={groupViewLabel} aria-pressed={grouped} onClick={() => setGrouped((value) => !value)}><Layers3 aria-hidden="true" /><span className="model-action-label">{groupViewLabel}</span></button>
          <button type="button" className="model-toggle" aria-label={referenceLabel} title={referenceLabel} aria-pressed={showReference} onClick={() => setShowReference(!showReference)}><Tag aria-hidden="true" /><span className="model-action-label">{referenceLabel}</span></button>
          {refresh}
        </div>
      }>
        {billingModes.map((item) => <TabsTrigger key={item} value={item} icon={!item && <Box />} count={count(item ? counts.get(item) ?? 0 : total)}>
          {item ? billingLabel(item, text) : text('models.allModels')}
        </TabsTrigger>)}
      </TabsList>
      {activeFilters.length > 0 && <div className="model-applied-filters" role="group" aria-label={text('models.activeFilters')}>
        <span>{text('models.filteredBy')}</span>
        {activeFilters.map(({ id, label, clear }) => <button key={id} type="button" className="model-filter-chip" title={label} aria-label={text('models.removeFilter', { label })} onClick={() => { clear(); searchField.current?.focus() }}><span>{id === 'group' && activeGroup ? <GroupLabel group={activeGroup.group} variant="text">{label}</GroupLabel> : label}</span><X aria-hidden="true" /></button>)}
        {activeFilters.length > 1 && <button type="button" className="model-clear-all" onClick={resetFilters}>{text('models.clearAll')}</button>}
      </div>}
      <div className="model-catalog-summary">
        <p role="status" aria-atomic="true" className="model-result-count">{text(resultCount === 1 ? 'models.resultCountOne' : 'models.resultCountOther', { count: formatNumber(resultCount, numberLocale) })}</p>
        <p className="model-catalog-note"><Info aria-hidden="true" />{text('models.standardRatesShownTokenPricesAre')}</p>
      </div>
    </section>
    {billingModes.map((item) => <TabsContent key={item} value={item}>
      {item === mode && (canGroup ? <div className="model-group-list">{visible.map(({ group, models }) => <ModelGroupTable key={group.id} group={group} models={models} settings={settings} showReference={showReference} onSelect={choose} />)}</div>
        : resultCount > 0 ? <CatalogList key={JSON.stringify([term, platform, groupId, rate, mode, sort])} entries={visible} settings={settings} sort={sort} showReference={showReference} onSelect={choose} />
        : <PageState empty={activeFilters.length ? text('models.noModelsMatchTheseFilters') : text('models.noModelsAvailable')} action={activeFilters.length > 0 && <Button size="sm" variant="outline" onClick={resetFilters}>{text('models.clearFilters')}</Button>} />)}
    </TabsContent>)}
    {selection && <PlazaPricingDialog key={`${selection.group.id}/${entryKey(selection.model)}`} selection={selection} settings={settings} onClose={() => setSelected(null)} />}
  </Tabs>
}

export function ModelPlazaPage({ workspace = false }: { workspace?: boolean }) {
  const { text } = usePortalPreferences()
  const { pathname, search, hash } = useLocation()
  const settings = usePublicSettingsQuery()
  const config = settings.data
  const enabled = config?.model_plaza_enabled === true
  const { context, status: authStatus, hasUser, canLoad, models } = useModelPlaza(enabled, config?.model_plaza_require_auth)
  const requireLogin = enabled && authStatus === 'anonymous' && config?.model_plaza_require_auth === true
  const title = text('models.models')
  const refreshLabel = text('common.refresh')
  const refresh = canLoad && <Button variant="outline" size="sm" className="model-catalog-refresh" aria-label={refreshLabel} title={refreshLabel} onClick={() => void models.refetch()} disabled={models.isFetching}>
    <RefreshCw aria-hidden="true" /><span className="model-action-label">{refreshLabel}</span>
  </Button>
  const catalog = <>
    {!config ? <QueryResult query={settings}>{() => null}</QueryResult> : !enabled ? <PageState empty={text('models.theModelCatalogIsNotEnabled')} /> : authStatus === 'initializing' ? <PageState loading /> : requireLogin
      ? <Section title={text('models.signInToViewModels')}><Button asChild><Link to={`/login?${new URLSearchParams({ redirect: pathname + search + hash })}`}>{text('models.signIn')}</Link></Button></Section>
      : <QueryResult query={models}>{(data) => <ModelCatalog key={`${context.epoch}/${context.userId ?? ''}`} data={data} settings={config} authenticated={hasUser} refresh={refresh} />}</QueryResult>}
  </>
  if (workspace) return <WorkspacePage title={title} className="model-catalog">{catalog}</WorkspacePage>
  return <div className="portal-main model-catalog">
    <PageHeader title={title} description={text('models.browseAvailableModelsAccessGroupsAnd')} />
    {catalog}
  </div>
}
export default ModelPlazaPage
