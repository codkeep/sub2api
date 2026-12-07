import { GroupLabel } from '@/components/common/GroupLabel'
import { ArrowUpRight, Box, Clock3, Copy, Layers3 } from 'lucide-react'
import { toast } from 'sonner'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { formatLocale } from '@/i18n'
import { formatMultiplier } from '@/lib/number-format'
import type { PublicSettings } from '@/types'
import { baseUnitPrice, billingLabel, billingMode, groupRate, modelRate, plazaPriceFormatter, resolvePlazaTier, tokenScale, unitSuffix, type PlazaGroup, type PlazaModel } from './model-plaza-pricing'
import { peakDescription, type PlazaSelection } from './PlazaPricingDialog'
import { Table } from './shared'

export const entryKey = (model: PlazaModel) => `${model.platform}:${model.name}`

type Row = PlazaSelection & {
  format: ReturnType<typeof plazaPriceFormatter>
  mode: string
  rate: number
  firstTokenTier: boolean
  hasUnitTiers: boolean
  prices: ReturnType<typeof resolvePlazaTier> | null | undefined
}

type DisplayOptions = { showReference: boolean; onSelect: (row: PlazaSelection) => void }

function modelRow({ group, model }: PlazaSelection, format: Row['format']): Row {
  const mode = billingMode(model)
  const tiers = model.pricing?.intervals ?? []
  const firstTier = mode === 'token' ? tiers.reduce<typeof tiers[number] | undefined>((first, tier) => !first || tier.min_tokens < first.min_tokens ? tier : first, undefined) : undefined
  return {
    group, model, format, mode, rate: modelRate(group, model),
    firstTokenTier: !!firstTier,
    hasUnitTiers: mode !== 'token' && tiers.some((tier) => tier.per_request_price != null),
    prices: firstTier && model.pricing ? resolvePlazaTier(firstTier, model.pricing) : model.pricing,
  }
}

function Price({ children }: { children: string }) {
  return <span className="model-price" data-missing={children === '—' || undefined}>{children}</span>
}

export function ModelCatalogTable({ entries, settings, includeGroup, showReference, onSelect }: DisplayOptions & { entries: PlazaSelection[]; settings: PublicSettings; includeGroup?: boolean }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const formats = new Map<number, Row['format']>()
  const rows = entries.map((entry) => {
    const { group } = entry
    const format = formats.get(group.id) ?? plazaPriceFormatter(settings, group, text, numberLocale)
    formats.set(group.id, format)
    return modelRow(entry, format)
  })
  async function copyModel(name: string) {
    try { await navigator.clipboard.writeText(name); toast.success(text('models.table.modelIdCopied')) }
    catch { toast.error(text('models.table.clipboardUnavailable')) }
  }
  const isToken = ({ mode }: Row) => mode === 'token'

  return <div className="model-catalog-table"><Table pinEdges label={text('models.table.modelCatalog')} rows={rows} rowKey={(row) => `${row.group.id}/${entryKey(row.model)}`} columns={[
    { id: 'model', label: text('models.table.model'), mobileTitle: true, render: (row) => {
      const { model, firstTokenTier, hasUnitTiers } = row
      const hasTimePricing = !!model.time_pricing?.periods?.length
      return <div className="model-row-name">
        <span className="model-row-icon" aria-hidden="true"><Box /></span>
        <div className="min-w-0">
          <button type="button" className="model-row-title" title={model.name} onClick={() => onSelect(row)}>{model.name}</button>
          {(firstTokenTier || hasUnitTiers || hasTimePricing) && <div className="model-row-meta">
            {firstTokenTier && <span>{text('models.table.firstTierShown')}</span>}
            {hasUnitTiers && <span>{text('models.table.tieredRates')}</span>}
            {hasTimePricing && <span><Clock3 aria-hidden="true" />{text('models.table.timeBased')}</span>}
          </div>}
        </div>
      </div>
    } },
    { id: 'platform', label: text('models.table.platform'), render: ({ model, group }) => <span className="model-platform">{model.platform || group.platform || '—'}</span> },
    ...(includeGroup ? [{ id: 'group', label: text('models.table.accessGroup'), render: ({ group }: Row) => <div className="model-row-group">
      <GroupLabel group={group} truncate>{group.name}</GroupLabel>
      <small>{formatMultiplier(groupRate(group), numberLocale)}{group.subscription_type === 'subscription' && ` · ${text('models.table.subscription')}`}{group.is_exclusive && ` · ${text('models.table.exclusive')}`}</small>
    </div> }] : []),
    { id: 'billing', label: text('models.table.billing'), render: ({ mode, model }) => <span className="model-tag" data-active={!!model.pricing}><span aria-hidden="true" />{model.pricing ? billingLabel(mode, text) : text('models.table.notListed')}</span> },
    { id: 'input', label: text('models.table.input'), align: 'right', showOnMobile: isToken, render: ({ mode, prices, rate, format }) => <Price>{mode === 'token' ? format(prices?.input_price, tokenScale, rate) : '—'}</Price> },
    { id: 'output', label: text('models.table.output'), align: 'right', showOnMobile: isToken, render: ({ mode, prices, rate, format }) => <Price>{mode === 'token' ? format(prices?.output_price, tokenScale, rate) : '—'}</Price> },
    { id: 'unit', label: text('models.table.unitPrice'), align: 'right', showOnMobile: (row) => !isToken(row), render: (row) => {
      const { mode, model, rate, hasUnitTiers, format } = row
      if (mode === 'token') return <Price>—</Price>
      if (hasUnitTiers) return <button type="button" className="model-inline-action" onClick={() => onSelect(row)}>{text('models.table.viewTiers')}</button>
      const value = format(baseUnitPrice(model), 1, rate)
      return <><Price>{value}</Price>{value !== '—' && <small className="model-unit"> {unitSuffix(mode, text)}</small>}</>
    } },
    ...(showReference ? [{ id: 'reference', label: <>{text('models.table.officialReference')} <small className="model-unit">USD</small><small className="model-unit model-reference-label">{text('models.table.inputOutput')}</small></>, align: 'right' as const, render: ({ model, format }: Row) => <div className="model-reference-price">
      <span>{format(model.official_pricing?.input_price, tokenScale, 1, true)}</span><span aria-hidden="true">/</span><span>{format(model.official_pricing?.output_price, tokenScale, 1, true)}</span><span className="sr-only">{text('models.table.inputOutput2')}</span>
    </div> }] : []),
    { id: 'actions', label: <span className="sr-only">{text('models.table.actions')}</span>, render: (row) => {
      const copy = text('models.table.copyModelId', { model: row.model.name })
      const detail = text('models.table.viewPricesFor', { model: row.model.name })
      return <div className="model-row-actions">
        <Button type="button" variant="ghost" size="icon" className="model-icon-action" title={copy} aria-label={copy} onClick={() => void copyModel(row.model.name)}><Copy aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon" className="model-icon-action" title={detail} aria-label={detail} onClick={() => onSelect(row)}><ArrowUpRight aria-hidden="true" /></Button>
      </div>
    } },
  ]} /></div>
}

export function ModelGroupTable({ group, models, settings, showReference, onSelect }: DisplayOptions & { group: PlazaGroup; models: PlazaModel[]; settings: PublicSettings }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const peak = peakDescription(group, settings, text, numberLocale)
  return <section className="model-catalog-group">
    <header className="model-catalog-group-header">
      <div className="model-group-heading">
        <span className="model-row-icon" aria-hidden="true"><Layers3 /></span>
        <div className="min-w-0"><h2><GroupLabel group={group} variant="text">{group.name}</GroupLabel></h2>{group.description && <p>{group.description}</p>}</div>
      </div>
      <div className="model-group-tags">
        {group.platform && <span className="model-platform">{group.platform}</span>}
        {group.is_exclusive && <span className="model-tag">{text('models.table.exclusive')}</span>}
        {group.subscription_type === 'subscription' && <span className="model-tag">{text('models.table.subscription')}</span>}
        <span className="model-tag" data-active="true">{group.user_rate_multiplier != null ? text('models.table.personalRate') : text('models.table.groupRate')} {formatMultiplier(groupRate(group), numberLocale)}</span>
      </div>
      {peak && <p className="model-group-note"><Clock3 aria-hidden="true" />{peak}</p>}
      {group.long_context_pricing_enabled === false && models.some((model) => (model.official_pricing?.intervals?.length ?? 0) > 1) && <p className="model-group-note">{text('models.table.longContextPricingTiersAreOff')}</p>}
    </header>
    {models.length ? <ModelCatalogTable entries={models.map((model) => ({ group, model }))} settings={settings} showReference={showReference} onSelect={onSelect} />
      : <p className="model-group-note px-4 py-3">{text('models.table.noModelsAreListedForThis')}</p>}
  </section>
}
