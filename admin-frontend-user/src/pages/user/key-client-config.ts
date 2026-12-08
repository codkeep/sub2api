import type { KeyGroup } from '@/types'
import { codexProviderAuth, codexProviderHeader, GATEWAY_API_KEY_ENV, GATEWAY_PROVIDER_ID, GROK_CC_SWITCH_MODEL, OPENAI_CC_SWITCH_CODEX_MODEL, tomlString } from './cc-switch.ts'
import { grokBuildModelIds, openCodeModelCatalogs } from './key-client-models.ts'

export type Client = 'claude' | 'gemini' | 'codex' | 'codex-ws' | 'grok' | 'opencode' | 'systemone'
export type Shell = 'unix' | 'powershell' | 'cmd'
export type CodexAuth = 'environment' | 'inline' | 'legacy'
export type CatalogMode = 'none' | 'remote' | 'file'
export type Language = 'cURL' | 'Python' | 'TypeScript'
type File = { path: string; content: string }
export const clientLabels: Record<Client, string> = { claude: 'Claude Code', gemini: 'Gemini CLI', codex: 'Codex CLI', 'codex-ws': 'Codex CLI (WebSocket)', grok: 'Grok Build', opencode: 'OpenCode', systemone: 'SystemOne' }
const SHELL_LABELS: Record<Shell, string> = { unix: 'macOS / Linux', cmd: 'Command Prompt', powershell: 'PowerShell' }
export const shellLabels = SHELL_LABELS
const defaultModels: Record<string, string> = { anthropic: 'claude-sonnet-4-6', openai: OPENAI_CC_SWITCH_CODEX_MODEL, gemini: 'gemini-2.5-pro', antigravity: 'claude-sonnet-4-6', deepseek: 'deepseek-v4-pro', grok: GROK_CC_SWITCH_MODEL, composite: OPENAI_CC_SWITCH_CODEX_MODEL, kimi: 'kimi-k2.5', zhipu: 'glm-4.7', minimax: 'MiniMax-M3', opencode_go: 'glm-5.3' }
export const modelForGroup = (platform: string) => defaultModels[platform] ?? 'YOUR_MODEL_ID'

export function setupClients(group?: KeyGroup): Client[] {
  if (group?.claude_code_only) return ['claude']
  switch (group?.platform) {
    case 'openai': return ['codex', 'codex-ws', ...(group.allow_messages_dispatch ? ['claude' as const] : []), 'opencode']
    case 'gemini': return ['gemini', 'codex', 'opencode']
    case 'antigravity': return ['claude', 'gemini', 'codex', 'opencode']
    case 'grok': return ['grok', 'claude', 'codex', 'opencode']
    case 'typesafe': return ['systemone']
    default: return ['claude', 'codex', 'opencode']
  }
}

const quoteSh = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`
const quotePs = (value: string) => `'${value.replace(/'/g, "''")}'`
function environment(shell: Shell, values: Record<string, string>): File {
  return { path: SHELL_LABELS[shell], content: Object.entries(values).map(([name, value]) => shell === 'powershell' ? `$env:${name} = ${quotePs(value)}` : shell === 'cmd' ? `set "${name}=${value}"` : `export ${name}=${quoteSh(value)}`).join('\n') }
}
function configPath(shell: Shell, folder: string, file: string) {
  return shell === 'unix' ? `~/${folder}/${file}` : `%USERPROFILE%\\${folder}\\${file}`
}
const routedCodexNames: Record<string, string> = { gemini: 'Gemini', antigravity: 'Antigravity', grok: 'Grok', deepseek: 'DeepSeek', kimi: 'Kimi', zhipu: 'Zhipu', minimax: 'MiniMax', opencode_go: 'OpenCode Go', ollama_cloud: 'Ollama Cloud', composite: 'Composite' }
const codexModelPath = '~/.codex/codex-models.json'
export const codexModelsEndpoint = (root: string) => `${root}/v1/models`
// Downloads use the gateway identity; live Codex clients negotiate their own versions.
export const codexManifestEndpoint = (root: string) => `${codexModelsEndpoint(root)}?format=codex`
const json = (value: unknown) => JSON.stringify(value, null, 2)

export function setupFiles({ root, siteName, platform, client, shell, key, model, reasoning, auth, catalog }: { root: string; siteName: string; platform: string; client: Client; shell: Shell; key: string; model: string; reasoning?: string; auth: CodexAuth; catalog: CatalogMode }): File[] {
  const api = `${root}/v1`
  const native = platform === 'antigravity' ? `${root}/antigravity` : root
  const providerName = (route?: string) => route ? `${siteName} · ${route}` : siteName
  switch (client) {
    case 'claude': {
      const env: Record<string, string> = { ANTHROPIC_BASE_URL: native, ANTHROPIC_AUTH_TOKEN: key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
      if (platform === 'grok') ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'].forEach((name) => { env[name] = model })
      return [environment(shell, env), { path: configPath(shell, '.claude', 'settings.json'), content: json({ $schema: 'https://json.schemastore.org/claude-code-settings.json', env }) }]
    }
    case 'gemini': return [environment(shell, { GOOGLE_GEMINI_BASE_URL: native, GEMINI_API_KEY: key, GEMINI_MODEL: model })]
    case 'codex': case 'codex-ws': {
      const files: File[] = []
      const effectiveAuth = platform === 'openai' ? auth : 'environment'
      const authSettings = effectiveAuth === 'inline' ? codexProviderAuth(key) : effectiveAuth === 'legacy' ? 'requires_openai_auth = true' : `requires_openai_auth = false\nenv_key = "${GATEWAY_API_KEY_ENV}"`
      if (effectiveAuth === 'environment') files.push(environment(shell, { [GATEWAY_API_KEY_ENV]: key }))
      const features = [catalog === 'remote' ? 'api_key_model_discovery = true' : '', effectiveAuth === 'inline' ? 'image_generation = true' : '', platform === 'openai' ? 'goals = true' : ''].filter(Boolean)
      files.push({ path: configPath(shell, '.codex', 'config.toml'), content: [
        `model_provider = "${GATEWAY_PROVIDER_ID}"`, `model = ${JSON.stringify(model)}`, `review_model = ${JSON.stringify(model)}`, ...(platform === 'openai' ? ['web_search = "live"'] : []), ...(reasoning ? [`model_reasoning_effort = ${JSON.stringify(reasoning)}`] : []), ...(catalog === 'file' ? [`model_catalog_json = "${codexModelPath}"`] : []),
        '', codexProviderHeader(providerName(routedCodexNames[platform])), `base_url = ${JSON.stringify(api)}`, 'wire_api = "responses"', `supports_websockets = ${client === 'codex-ws'}`, authSettings,
        ...(catalog === 'remote' ? [`model_catalog_url = ${JSON.stringify(codexModelsEndpoint(root))}`] : []), ...(features.length ? ['', '[features]', ...features] : []),
      ].join('\n') })
      if (effectiveAuth === 'legacy') files.push({ path: configPath(shell, '.codex', 'auth.json'), content: json({ OPENAI_API_KEY: key }) })
      return files
    }
    case 'grok': {
      const grokCatalog = openCodeModelCatalogs.grok
      const models = grokBuildModelIds.flatMap((id) => [
        `[model.${json(id)}]`, `model = ${json(id)}`, `name = ${json(grokCatalog[id].name)}`,
        'env_key = "XAI_API_KEY"', 'api_backend = "responses"', `context_window = ${grokCatalog[id].limit.context}`,
        'supports_backend_search = true', '',
      ])
      return [environment(shell, { GROK_MODELS_BASE_URL: api, XAI_API_KEY: key }), { path: configPath(shell, '.grok', 'config.toml'), content: [
        `# ${tomlString(siteName).slice(1, -1)} · Grok Build · Responses`, '[endpoints]', `models_base_url = ${json(api)}`, `models_list_url = ${json(`${api}/models`)}`,
        `xai_api_base_url = ${json(api)}`, `cli_chat_proxy_base_url = ${json(api)}`, '', '[auth]', 'preferred_method = "api_key"', '',
        ...models, '[models]', `default = ${json(model)}`, `web_search = ${json(GROK_CC_SWITCH_MODEL)}`, `image_description = ${json(GROK_CC_SWITCH_MODEL)}`,
        '', '[session]', 'auto_compact_threshold_percent = 80', '', '# Enable Imagine only if the group allows image or video generation.',
        '# [features]', '# image_gen = true', '# video_gen = true', '# image_gen_model_override = "grok-imagine-image-quality"', '# image_edit_model_override = "grok-imagine-edit"', '',
      ].join('\n') }]
    }
    case 'opencode': {
      const entry = (npm: string, route: string, baseURL: string, models: object) => ({ npm, name: providerName(route), options: { baseURL, apiKey: key }, models })
      const file = (provider: object, label = 'opencode.json', isOpenAI = false) => ({ path: label, content: json({
        $schema: 'https://opencode.ai/config.json', provider,
        ...(isOpenAI ? { agent: { build: { options: { store: false } }, plan: { options: { store: false } } } } : {}),
      }) })
      const models = openCodeModelCatalogs
      switch (platform) {
        case 'antigravity': return [
          file({ 'antigravity-claude': entry('@ai-sdk/anthropic', 'Antigravity (Claude)', `${native}/v1`, models['antigravity-claude']) }, 'opencode.json (Claude)'),
          file({ 'antigravity-gemini': entry('@ai-sdk/google', 'Antigravity (Gemini)', `${native}/v1beta`, models['antigravity-gemini']) }, 'opencode.json (Gemini)'),
        ]
        case 'gemini': return [file({ gemini: entry('@ai-sdk/google', 'Gemini', `${root}/v1beta`, models.gemini) })]
        case 'anthropic': return [file({ anthropic: entry('@ai-sdk/anthropic', 'Anthropic', api, models.anthropic) })]
        case 'grok': return [file({ grok: entry('@ai-sdk/openai-compatible', 'Grok', api, models.grok) })]
        case 'openai': return [file({ openai: entry('@ai-sdk/openai', 'OpenAI', api, models.openai) }, undefined, true)]
        default: return [file({ [GATEWAY_PROVIDER_ID]: entry('@ai-sdk/openai', '', api, { [model]: { name: model, options: { store: false } } }) })]
      }
    }
    case 'systemone': {
      const payload = json({ model: 'jev-latest', state: 'Text to evaluate', questions: { safety: { type: 'noul', instructions: 'Evaluate whether the text is unsafe' } } })
      const endpoint = `${api}/systemone`
      if (shell === 'powershell') return [{ path: SHELL_LABELS[shell], content: `$headers = @{ Authorization = ${quotePs(`Bearer ${key}`)} }\n$body = @'\n${payload}\n'@\nInvoke-RestMethod -Method Post -Uri ${quotePs(endpoint)} -Headers $headers -ContentType 'application/json' -Body $body` }]
      if (shell === 'cmd') return [{ path: SHELL_LABELS[shell], content: `curl "${endpoint}" -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" -d "${JSON.stringify(JSON.parse(payload)).replace(/"/g, '\\"')}"` }]
      return [{ path: SHELL_LABELS[shell], content: `curl ${quoteSh(endpoint)} -H ${quoteSh(`Authorization: Bearer ${key}`)} -H 'Content-Type: application/json' -d ${quoteSh(payload)}` }]
    }
  }
}

export function apiExample(root: string, group: KeyGroup | undefined, language: Language) {
  const platform = group?.platform ?? 'openai'
  const native = platform === 'antigravity' ? `${root}/antigravity` : root
  const messages = [{ role: 'user', content: 'Hello!' }]
  const model = 'YOUR_MODEL_ID'
  let endpoint = `${root}/v1/chat/completions`
  let bearer = true
  let customHeader: Record<string, string> = {}
  let payload: unknown = { model, messages }
  if (platform === 'typesafe') { endpoint = `${root}/v1/systemone`; payload = { model: 'jev-latest', state: 'Text to evaluate', questions: { safety: { type: 'noul', instructions: 'Evaluate whether the text is unsafe' } } } }
  else if (platform === 'gemini' && !group?.claude_code_only) { endpoint = `${native}/v1beta/models/${model}:generateContent`; bearer = false; payload = { contents: [{ parts: [{ text: 'Hello!' }] }] } }
  else if (platform === 'grok' && !group?.claude_code_only) { endpoint = `${root}/v1/responses`; payload = { model, input: 'Hello!' } }
  else if (['anthropic', 'antigravity'].includes(platform) || group?.claude_code_only) { endpoint = `${native}/v1/messages`; bearer = false; customHeader = { 'anthropic-version': '2023-06-01' }; payload = { model, max_tokens: 256, messages } }
  const authHeader = bearer ? 'Authorization' : platform === 'gemini' && !group?.claude_code_only ? 'x-goog-api-key' : 'x-api-key'
  const prefix = bearer ? 'Bearer ' : ''
  const headers = { 'Content-Type': 'application/json', ...customHeader }
  const body = JSON.stringify(payload)
  const displayBase = endpoint.includes('/v1beta/') ? `${native}/v1beta` : `${native}/v1`
  if (language === 'Python') return { base: displayBase, code: `import os\nimport requests\n\nresponse = requests.post(\n    ${JSON.stringify(endpoint)},\n    headers={**${JSON.stringify(headers)}, "${authHeader}": ${JSON.stringify(prefix)} + os.environ["${GATEWAY_API_KEY_ENV}"]},\n    data=${JSON.stringify(body)},\n    timeout=60,\n)\nresponse.raise_for_status()\nprint(response.json())` }
  if (language === 'TypeScript') return { base: displayBase, code: `const response = await fetch(${JSON.stringify(endpoint)}, {\n  method: 'POST',\n  headers: { ...${JSON.stringify(headers)}, '${authHeader}': ${JSON.stringify(prefix)} + process.env.${GATEWAY_API_KEY_ENV}! },\n  body: JSON.stringify(${json(payload)}),\n});\nif (!response.ok) throw new Error(String(response.status));\nconsole.log(await response.json());` }
  return { base: displayBase, code: [`curl ${quoteSh(endpoint)}`, `  -H "${authHeader}: ${prefix}$${GATEWAY_API_KEY_ENV}"`, ...Object.entries(headers).map(([name, value]) => `  -H ${quoteSh(`${name}: ${value}`)}`), `  -d ${quoteSh(body)}`].join(' \\\n') }
}
