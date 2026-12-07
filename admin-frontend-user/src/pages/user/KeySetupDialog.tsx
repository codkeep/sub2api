import { Braces, ChevronLeft, ChevronRight, CircleAlert, Copy, Download, ExternalLink, Eye, EyeOff, Sparkles, SquareTerminal, Terminal } from 'lucide-react'
import { useDeferredValue, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { errorMessage, safeWebUrl, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { PortalDialog } from '@/components/common/PortalDialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api } from '@/services/api'
import { buildGatewayUrl } from '@/services/request'
import { usePanelQuery } from '@/services/query-hooks'
import type { ApiKey } from '@/types'
import { buildCcSwitchImportDeeplink, CC_SWITCH_USAGE_SCRIPT, GATEWAY_API_KEY_ENV, type CcSwitchClientType } from './cc-switch'
import { apiExample, clientLabels, codexManifestEndpoint, modelForGroup, setupClients, setupFiles, shellLabels, type CatalogMode, type Client, type CodexAuth, type Language, type Shell } from './key-client-config'
import { count, Field, Select } from './shared'

const languages: Language[] = ['cURL', 'Python', 'TypeScript']
const clientIcons = { claude: Terminal, gemini: Sparkles, codex: SquareTerminal, 'codex-ws': SquareTerminal, grok: Terminal, opencode: SquareTerminal, systemone: Braces }
const operatingSystems = ['unix', 'windows'] as const
type OperatingSystem = typeof operatingSystems[number]
type WindowsShell = Exclude<Shell, 'unix'>
type ApiKeyAuth = Exclude<CodexAuth, 'legacy'>
type Model = { slug: string; default_reasoning_level?: unknown; supported_reasoning_levels?: unknown }
const knownEfforts = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

function setupGateway(setting?: string) {
  const base = new URL(safeWebUrl(setting, true) ?? safeWebUrl(buildGatewayUrl('/v1'), true) ?? '/v1', window.location.origin)
  return `${base.origin}${base.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/i, '')}`
}

function catalogReasoning(model?: Model) {
  const available = Array.isArray(model?.supported_reasoning_levels) ? model.supported_reasoning_levels.flatMap((item: unknown) => item && typeof item === 'object' && 'effort' in item && typeof item.effort === 'string' ? [item.effort] : []) : []
  const preferred = model?.default_reasoning_level
  if (preferred === 'none') return undefined
  if (typeof preferred === 'string' && knownEfforts.has(preferred) && available.includes(preferred)) return preferred
  return available.find((effort) => knownEfforts.has(effort))
}

function CodeBlock({ value, copy, label }: { value: string; copy: (value: string) => void; label: string }) {
  return <div className="relative rounded-lg bg-card"><pre className="portal-inset max-h-64 overflow-auto p-3 pr-10 text-xs leading-5"><code>{value}</code></pre><Button variant="ghost" size="icon" className="absolute right-2 top-1.5 size-7" onClick={() => copy(value)} aria-label={label}><Copy /></Button></div>
}

function SystemIcon({ system }: { system: OperatingSystem }) {
  return <svg className="size-3.5 shrink-0" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
    {system === 'windows'
      ? <path d="M3 12V6.75l6-1.32v6.48L3 12zm17-9v8.75l-10 .15V5.21L20 3zM3 13l6 .09v6.81l-6-1.15V13zm7 .25l10 .15V21l-10-1.91v-5.84z" />
      : <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.75 3.08.81 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.08zM12 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.57-2.33 4.5-3.74 4.25z" />}
  </svg>
}

function ConfigurationFile({ path, content, copy }: { path: string; content: string; copy: (value: string) => void }) {
  const { text } = usePortalPreferences()
  return <div className="min-w-0 overflow-hidden rounded-lg bg-card">
    <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-secondary/60 py-1.5 pl-3 pr-2">
      <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{path}</code>
      <Button variant="secondary" size="sm" className="h-7 shrink-0 gap-1.5 rounded-md px-2 text-xs [&_svg]:size-3.5" onClick={() => copy(content)} aria-label={text('keys.setup.copy', { path })}>
        <Copy aria-hidden="true" />{text('keys.setup.copyAction')}
      </Button>
    </div>
    <pre tabIndex={0} aria-label={path} className="overflow-x-auto overscroll-x-contain p-3 text-xs leading-5 focus-visible:-outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"><code>{content}</code></pre>
  </div>
}

function ClientSetup({ selected, root, name, copy }: { selected: ApiKey; root: string; name: string; copy: (value: string) => void }) {
  const { text } = usePortalPreferences()
  const clients = setupClients(selected.group)
  const platform = selected.group?.platform || 'anthropic'
  const [client, setClient] = useState<Client>(clients[0])
  const [system, setSystem] = useState<OperatingSystem>('unix')
  const [windowsShell, setWindowsShell] = useState<WindowsShell>('powershell')
  const [authMode, setAuthMode] = useState<'api-key' | 'legacy'>('api-key')
  const [apiKeyAuth, setApiKeyAuth] = useState<ApiKeyAuth>('environment')
  const authChoice = useId()
  const [catalog, setCatalog] = useState<CatalogMode>('none')
  const [manifest, setManifest] = useState<{ content: string; models: Model[] }>()
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [chosenModel, setChosenModel] = useState('')
  const [includeKey, setIncludeKey] = useState(false)
  const [importAttempted, setImportAttempted] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const codex = client === 'codex' || client === 'codex-ws'
  const openAiCodex = codex && platform === 'openai'
  const shell = system === 'unix' ? 'unix' : windowsShell
  const auth = authMode === 'legacy' ? 'legacy' : apiKeyAuth
  const available = manifest?.models ?? []
  const preferred = modelForGroup(platform)
  const model = codex ? chosenModel || available.find(({ slug }) => slug === preferred)?.slug || available[0]?.slug || preferred : client === 'gemini' ? 'gemini-2.0-flash' : preferred
  const reasoning = codex ? catalogReasoning(available.find((item) => item.slug === model)) : undefined
  const files = setupFiles({ root, siteName: name, platform, client, shell, key: includeKey ? selected.key : 'YOUR_API_KEY', model, reasoning, auth, catalog: catalog === 'file' && !manifest ? 'none' : codex ? catalog : 'none' })
  const codexConfig = codex ? files.find(({ path }) => /[\\/]config\.toml$/.test(path)) : undefined
  const displayFiles = codexConfig ? [codexConfig, ...files.filter((file) => file !== codexConfig)] : files
  const ccType: CcSwitchClientType | undefined = platform === 'openai' && !selected.group?.claude_code_only
    ? client === 'codex-ws' ? 'codex-websocket' : client === 'codex' ? 'codex-http' : undefined
    : platform === 'antigravity' ? client === 'gemini' ? 'gemini' : client === 'claude' ? 'claude' : undefined
    : platform === 'gemini' && client === 'gemini' ? 'gemini'
    : platform === 'grok' && client === 'grok' ? 'claude'
    : client === 'claude' && !['openai', 'gemini', 'grok', 'typesafe'].includes(platform) ? 'claude' : undefined

  useEffect(() => () => controller.current?.abort(), [])
  async function loadCatalog() {
    if (controller.current) return
    const request = new AbortController()
    controller.current = request; setCatalogBusy(true); setCatalogError('')
    try {
      const response = await fetch(codexManifestEndpoint(root), { headers: { Authorization: `Bearer ${selected.key}`, Accept: 'application/json' }, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: request.signal })
      if (!response.ok) throw new Error(String(response.status))
      const body: unknown = await response.json()
      if (!body || typeof body !== 'object' || !('models' in body) || !Array.isArray(body.models)) throw new Error('Invalid catalog')
      const models: Model[] = body.models.filter((item: unknown): item is Model => !!item && typeof item === 'object' && 'slug' in item && typeof item.slug === 'string' && item.slug.trim() !== '')
      if (!request.signal.aborted) { setManifest({ content: JSON.stringify(body, null, 2), models }); setChosenModel((previous) => models.some(({ slug }) => slug === previous) ? previous : '') }
    } catch { if (!request.signal.aborted) setCatalogError(text('keys.setup.couldNotLoadTheCatalogFor')) }
    finally { if (controller.current === request) { controller.current = null; if (!request.signal.aborted) setCatalogBusy(false) } }
  }
  function downloadCatalog() {
    if (!manifest) return
    const url = URL.createObjectURL(new Blob([manifest.content], { type: 'application/json' }))
    const link = document.createElement('a'); link.href = url; link.download = 'codex-models.json'; link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
  }
  function importClient() {
    if (!ccType) return
    setImportAttempted(true)
    try { window.location.assign(buildCcSwitchImportDeeplink({ baseUrl: root, platform, clientType: ccType, providerName: name, apiKey: selected.key, usageScript: CC_SWITCH_USAGE_SCRIPT })) }
    catch { toast.error(text('keys.setup.couldNotOpenCcSwitchUse')) }
  }

  const manualConfiguration = <>
    {client !== 'opencode' && system === 'windows' && <Field label={text('keys.setup.windowsTerminal')}>
      <Select className="h-8 [&>span]:min-w-0 sm:max-w-xs" value={windowsShell} onValueChange={(next) => setWindowsShell(next as WindowsShell)}>
        <option value="powershell">{shellLabels.powershell}</option>
        <option value="cmd">{shellLabels.cmd}</option>
      </Select>
    </Field>}
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
      <p className="text-xs font-medium text-foreground">{text('keys.setup.manualConfiguration')}</p>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input className="portal-key-check shrink-0" type="checkbox" checked={includeKey} onChange={(event) => setIncludeKey(event.target.checked)} />{text('keys.setup.includeSecretInConfig')}
      </label>
    </div>
    {codexConfig && <p className="flex items-start gap-1.5 text-xs leading-5 text-amber-700 dark:text-amber-300">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{text('keys.setup.keepCodexConfigAtStart')}
    </p>}
    {(client === 'opencode' || client === 'grok') && <p className="text-xs leading-5 text-muted-foreground">{text('keys.setup.theListedModelsAreExamplesAccess')}</p>}
    <div className="space-y-3">{displayFiles.map(({ path, content }) => <ConfigurationFile key={path} path={path} content={content} copy={copy} />)}</div>
  </>

  return <Tabs value={client} onValueChange={(next) => { setClient(next as Client); setImportAttempted(false) }} className="space-y-3">
    <TabsList density="compact" aria-label={text('keys.setup.developerTool')}>
      {clients.map((value) => {
        const Icon = clientIcons[value]
        return <TabsTrigger key={value} value={value} icon={<Icon />}>{clientLabels[value]}</TabsTrigger>
      })}
    </TabsList>
    {clients.map((value) => <TabsContent key={value} value={value} className="space-y-3">
      {client === value && <>
        {openAiCodex && <fieldset className="min-w-0 space-y-2 rounded-lg border border-border/80 bg-card p-3">
          <legend className="sr-only">{text('keys.setup.codexAuthentication')}</legend>
          <div>
            <p className="text-sm font-medium" aria-hidden="true">{text('keys.setup.codexAuthentication')}</p>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{text('keys.setup.codexAuthenticationDescription')}</p>
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-secondary p-1">
            {(['legacy', 'api-key'] as const).map((mode) => <label key={mode} className="relative flex min-w-0 cursor-pointer">
              <input className="peer sr-only" type="radio" name={authChoice} value={mode} checked={authMode === mode} onChange={() => setAuthMode(mode)} />
              <span className="flex min-h-8 min-w-0 flex-1 flex-wrap content-center items-center justify-center gap-x-1 rounded-md px-2 py-1 text-center text-xs font-medium text-muted-foreground [overflow-wrap:anywhere] motion-safe:transition-colors peer-checked:bg-background peer-checked:text-brand peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring">
                {text(mode === 'legacy' ? 'keys.setup.codexCompatibilityMode' : 'keys.setup.codexApiKeyMode')}
                {mode === 'api-key' && <span className="whitespace-nowrap text-[.6875rem]">{text('keys.setup.codexAuthRecommended')}</span>}
              </span>
            </label>)}
          </div>
          {authMode === 'api-key' && <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{text('keys.setup.apiKeySource')}</span>
            <Select className="h-8 text-xs [&>span]:min-w-0 sm:w-64" value={apiKeyAuth} onValueChange={(next) => setApiKeyAuth(next as ApiKeyAuth)}>
              <option value="environment">{text('keys.setup.environmentVariableRecommended')}</option>
              <option value="inline">{text('keys.setup.providerKeyWithNativeImageConfiguration')}</option>
            </Select>
          </label>}
        </fieldset>}
        {client === 'opencode' ? <div className="space-y-2.5">{manualConfiguration}</div> : <Tabs value={system} onValueChange={(next) => setSystem(next as OperatingSystem)} className="space-y-3">
          <TabsList density="compact" aria-label={text('keys.setup.operatingSystemTerminal')}>
            {operatingSystems.map((item) => <TabsTrigger key={item} value={item} icon={<SystemIcon system={item} />}>
              {item === 'unix' ? shellLabels.unix : 'Windows'}
            </TabsTrigger>)}
          </TabsList>
          {operatingSystems.map((item) => <TabsContent key={item} value={item} className="space-y-2.5">{item === system && manualConfiguration}</TabsContent>)}
        </Tabs>}
        {codex && <div className="space-y-2 rounded-lg border bg-card p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={text('keys.setup.codexCatalog')}><Select className="[&>span]:min-w-0" value={catalog} onValueChange={(next) => setCatalog(next as CatalogMode)}><option value="none">{text('keys.setup.noCatalogOverride')}</option><option value="remote">{text('keys.setup.remoteCatalog')}</option><option value="file">{text('keys.setup.localCatalogFile')}</option></Select></Field>
            {available.length > 0 && <Field label={text('keys.setup.modelInTheGeneratedConfig')}><Select className="[&>span]:min-w-0" value={model} onValueChange={(next) => setChosenModel(next)}>{available.map(({ slug }, index) => <option key={`${slug}-${index}`} value={slug}>{slug}</option>)}</Select></Field>}
          </div>
          <div className="flex flex-wrap items-center gap-2"><Button variant="outline" size="sm" disabled={catalogBusy} onClick={() => void loadCatalog()}>{catalogBusy ? text('keys.setup.loading') : manifest ? text('keys.setup.refreshModels') : text('keys.setup.loadAvailableModels')}</Button>{catalog === 'file' && manifest && <Button variant="outline" size="sm" onClick={downloadCatalog}><Download /> codex-models.json</Button>}</div>
          {catalog === 'file' && <p className="text-xs text-muted-foreground">{text('keys.setup.loadAndDownloadTheCatalogThen')}</p>}
          {catalogError && <p role="alert" className="text-xs text-destructive">{catalogError}</p>}
        </div>}
        {ccType && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"><p className="min-w-0 flex-1 basis-3/5 text-xs text-muted-foreground">{text('keys.setup.importPassesThisKeyToThe')}</p><Button variant="outline" size="sm" onClick={importClient}><ExternalLink />{text('keys.setup.importToCcSwitch')}</Button>{importAttempted && <p role="status" className="basis-full text-xs text-muted-foreground">{text('keys.setup.ifTheAppDoesNotOpen')}</p>}</div>}
      </>}
    </TabsContent>)}
  </Tabs>
}

export function KeySetupDialog({ initialKey, keyId, onClose, onCreate }: { initialKey?: ApiKey; keyId?: number; onClose: () => void; onCreate: () => void }) {
  const { text } = usePortalPreferences()
  const { settings, name } = useSiteBrand()
  const [language, setLanguage] = useState<Language>('cURL')
  const [revealed, setRevealed] = useState<number>()
  const [picked, setPicked] = useState(initialKey)
  const [showPicker, setShowPicker] = useState(false)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const term = useDeferredValue(search.trim())
  const fixedKey = initialKey != null || keyId != null
  const focusId = initialKey ? 0 : keyId ?? 0
  const focusKey = usePanelQuery('keys', ['setup-detail', focusId], (signal) => api.key(focusId, signal), { enabled: focusId > 0, staleTime: 15_000, gcTime: 0 })
  const pickerOpen = !fixedKey || showPicker || focusKey.isError
  const available = usePanelQuery('keys', ['setup-picker', page, term], (signal) => api.keys({ page, page_size: 20, status: 'active', search: term || undefined, sort_by: 'last_used_at', sort_order: 'desc' }, signal), { staleTime: 15_000, gcTime: 0, enabled: pickerOpen && term === search.trim() })
  const rows = available.data?.items ?? []
  const preferred = picked ?? focusKey.data
  const selected = rows.find(({ id }) => id === preferred?.id) ?? preferred ?? (!fixedKey && !term && page === 1 ? rows[0] : undefined)
  const root = setupGateway(settings?.api_base_url)
  const snippet = apiExample(root, selected?.group, language)
  const visible = selected != null && revealed === selected.id
  const maskedKey = selected && selected.key.length > 14 ? `${selected.key.slice(0, 5)}${'•'.repeat(14)}${selected.key.slice(-4)}` : '••••••••••••••••'
  const choices = selected && !rows.some(({ id }) => id === selected.id) ? [selected, ...rows] : rows
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success(text('keys.setup.copiedToClipboard')) }
    catch { toast.error(text('keys.setup.clipboardUnavailable')) }
  }
  return <PortalDialog wide title={text('keys.setup.apiConnectionSetup')}
    description={text('keys.setup.selectAKeyCopyTheGateway')} onClose={onClose}>
    {(close) => <div className="space-y-5">
      {focusId > 0 && focusKey.isPending && <p className="text-xs text-muted-foreground" role="status">{text('keys.setup.loadingKey')}</p>}
      {focusKey.isError && !picked && <p className="text-xs text-destructive" role="alert">{text('keys.setup.thePreviouslySelectedKeyCouldNot')}</p>}
      {pickerOpen && (available.isPending || !!available.error || !!choices.length || !!search || page > 1) && <div className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-2"><Field label={text('keys.setup.findAnActiveKey')}><Input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); setPicked(selected); setRevealed(undefined) }} type="search" placeholder={text('keys.setup.searchByName')} /></Field>
          <Field label={text('keys.setup.useKey')}><Select value={selected?.id ?? ''} disabled={!choices.length} onValueChange={(next) => { const choice = choices.find((key) => key.id === Number(next)); if (choice) { setRevealed(undefined); setPicked(choice) } }}><option value="" disabled>{text('keys.setup.select')}</option>{choices.map((key) => <option key={key.id} value={key.id}>{key.name}</option>)}</Select></Field></div>
        {available.isError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">{errorMessage(available.error, text('keys.setup.couldNotLoadKeys'))}<Button variant="outline" size="sm" onClick={() => void available.refetch()}>{text('common.retry')}</Button></div>
          : available.isFetching || term !== search.trim() ? <p role="status" className="text-xs text-muted-foreground">{text('keys.setup.loadingKeys')}</p>
          : !rows.length ? <p className="text-xs text-muted-foreground">{text('keys.setup.noMatchingActiveKeys')}</p> : null}
        {(page > 1 || (available.data?.pages ?? 0) > 1) && <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground"><Button size="icon" variant="ghost" className="size-7" aria-label={text('keys.setup.previousPage')} disabled={page <= 1 || available.isFetching} onClick={() => { setPicked(selected); setPage(page - 1) }}><ChevronLeft /></Button><span>{count(page)} / {count(available.data?.pages || undefined)}</span><Button size="icon" variant="ghost" className="size-7" aria-label={text('keys.setup.nextPage')} disabled={available.isFetching || page >= (available.data?.pages ?? page)} onClick={() => { setPicked(selected); setPage(page + 1) }}><ChevronRight /></Button></div>}
      </div>}
      <div className="portal-callout flex flex-wrap items-center gap-3 rounded-xl p-3"><Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><div className="min-w-32 flex-1"><p className="text-sm font-semibold">{text('keys.setup.useWithYourCodingAgent')}</p><p className="text-xs text-muted-foreground">{text('keys.setup.copyInstructionsForClaudeCodeCodex')}</p></div><Button variant="secondary" size="sm" onClick={() => void copy(`${text('keys.setup.setUpApiAccessForThis', { keyEnv: GATEWAY_API_KEY_ENV })}\n\n${apiExample(root, selected?.group, 'cURL').code}`)}><Copy />{text('keys.setup.copyInstructions')}</Button></div>
      <div className="space-y-2">
        <dl className="divide-y overflow-hidden rounded-xl bg-card px-3 text-xs">
          {selected && <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2 py-2.5 sm:grid-cols-[5rem_minmax(0,1fr)]"><dt className="text-muted-foreground">API Key</dt><dd className="flex min-w-0 items-center gap-1"><code className="min-w-0 flex-1 overflow-auto whitespace-nowrap">{visible ? selected.key : maskedKey}</code><Button variant="ghost" size="icon" className="size-7" onClick={() => setRevealed(visible ? undefined : selected.id)} aria-label={visible ? text('keys.setup.hideKey') : text('keys.setup.revealKey')}>{visible ? <EyeOff /> : <Eye />}</Button><Button variant="ghost" size="icon" className="size-7" onClick={() => void copy(selected.key)} aria-label={text('keys.setup.copyKey')}><Copy /></Button></dd></div>}
          <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2 py-2.5 sm:grid-cols-[5rem_minmax(0,1fr)]"><dt className="text-muted-foreground">Base URL</dt><dd className="flex min-w-0 items-center gap-1"><code className="min-w-0 flex-1 overflow-auto whitespace-nowrap">{snippet.base}</code><Button variant="ghost" size="icon" className="size-7" onClick={() => void copy(snippet.base)} aria-label={text('keys.setup.copyBaseUrl')}><Copy /></Button></dd></div>
        </dl>
        {selected && <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground"><p>{selected.status === 'active' ? text('keys.setup.thisKeyIsSavedToYour') : text('keys.setup.thisKeyIsNotActiveCheck')}</p>{fixedKey && !focusKey.isError && <Button variant="ghost" size="sm" aria-expanded={pickerOpen} onClick={() => { setPicked(selected); setRevealed(undefined); setShowPicker((value) => !value) }}>{pickerOpen ? text('keys.setup.hideKeyPicker') : text('keys.setup.useAnotherKey')}</Button>}</div>}
      </div>
      <Tabs defaultValue="cli" className="space-y-3">
        <TabsList aria-label={text('keys.setup.connectionSetup')}>
          <TabsTrigger value="cli">{text('keys.setup.clientSetup')}</TabsTrigger>
          <TabsTrigger value="api">{text('keys.setup.codeExample')}</TabsTrigger>
        </TabsList>
        <TabsContent value="cli">
          {selected ? <ClientSetup key={`${selected.id}:${root}`} selected={selected} root={root} name={name} copy={(value) => void copy(value)} />
            : <p className="rounded-lg bg-card p-3 text-sm text-muted-foreground">{text((focusId > 0 && focusKey.isPending) || (pickerOpen && available.isFetching) ? 'keys.setup.loadingKeys' : 'keys.setup.selectKeyForClientSetup')}</p>}
        </TabsContent>
        <TabsContent value="api">
          <Tabs value={language} onValueChange={(next) => setLanguage(next as Language)} className="space-y-2.5">
            <TabsList density="compact" aria-label={text('keys.setup.exampleLanguage')}>
              {languages.map((item) => <TabsTrigger key={item} value={item}>{item}</TabsTrigger>)}
            </TabsList>
            {languages.map((item) => <TabsContent key={item} value={item} className="space-y-2.5">
              {item === language && <>
                <CodeBlock value={snippet.code} label={text('keys.setup.copyExample')} copy={(value) => void copy(value)} />
                <p className="text-xs leading-5 text-muted-foreground">{text('keys.setup.theExampleReadsYourKeyFrom', { keyEnv: GATEWAY_API_KEY_ENV })}</p>
              </>}
            </TabsContent>)}
          </Tabs>
        </TabsContent>
      </Tabs>
      <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
        {!selected && !search && available.isSuccess && !available.data.total && <Button variant="outline" onClick={onCreate}>{text('keys.setup.createApiKey')}</Button>}
        <Button onClick={close}>{text('keys.setup.done')}</Button>
      </div>
    </div>}
  </PortalDialog>
}
