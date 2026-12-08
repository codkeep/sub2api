import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'
import { URL } from 'node:url'
import { getTranslator, supportedLocales } from '../src/i18n/index.ts'
import { buildCcSwitchImportDeeplink, CC_SWITCH_USAGE_SCRIPT } from '../src/pages/user/cc-switch.ts'
import { apiExample, codexManifestEndpoint, setupFiles } from '../src/pages/user/key-client-config.ts'

const root = 'https://gateway.example/proxy'
const siteName = '星海 "API" \\ A+\n[other]\x7f🌊'
const fakeKey = 'fixture-key-not-a-credential'
const setup = (overrides = {}) => setupFiles({
  root, siteName, platform: 'openai', client: 'codex', shell: 'unix', key: 'YOUR_API_KEY',
  model: 'example-model', auth: 'environment', catalog: 'none', ...overrides,
})
const tomlName = (content) => JSON.parse(content.match(/^name = (.+)$/m)[1])

test('manual Codex files share a stable provider ID and environment variable across shells', () => {
  for (const [shell, command] of [
    ['unix', "export GATEWAY_API_KEY='YOUR_API_KEY'"],
    ['powershell', "$env:GATEWAY_API_KEY = 'YOUR_API_KEY'"],
    ['cmd', 'set "GATEWAY_API_KEY=YOUR_API_KEY"'],
  ]) {
    const [env, config] = setup({ shell })
    assert.equal(env.content, command)
    assert.match(config.content, /^model_provider = "portal"$/m)
    assert.match(config.content, /^\[model_providers\.portal\]$/m)
    assert.equal(tomlName(config.content), siteName)
    assert.match(config.content, /^env_key = "GATEWAY_API_KEY"$/m)
    assert.doesNotMatch(config.content, /YOUR_API_KEY|experimental_bearer_token|^\[other\]/m)
  }
  const [, routed] = setup({ platform: 'gemini' })
  assert.equal(tomlName(routed.content), `${siteName} · Gemini`)
})

test('explicit Codex auth modes keep their client-defined fields', () => {
  const [inline] = setup({ client: 'codex-ws', auth: 'inline', key: fakeKey })
  assert.match(inline.content, /^supports_websockets = true$/m)
  assert.match(inline.content, /^experimental_bearer_token = "fixture-key-not-a-credential"$/m)
  assert.match(inline.content, /^http_headers = \{ "x-openai-actor-authorization" = "local-image-extension" \}$/m)
  assert.doesNotMatch(inline.content, /env_key/)
  const [legacy, auth] = setup({ auth: 'legacy', key: fakeKey })
  assert.match(legacy.content, /^requires_openai_auth = true$/m)
  assert.deepEqual(JSON.parse(auth.content), { OPENAI_API_KEY: fakeKey })
})

test('OpenCode names follow the site without changing the platform routes; Grok keeps its native env key', () => {
  const [generic] = setup({ client: 'opencode', platform: 'custom' })
  const genericProvider = JSON.parse(generic.content).provider
  assert.deepEqual(Object.keys(genericProvider), ['portal'])
  assert.equal(genericProvider.portal.name, siteName)
  assert.equal(genericProvider.portal.options.apiKey, 'YOUR_API_KEY')
  const [claude, gemini] = setup({ client: 'opencode', platform: 'antigravity' })
  const claudeProvider = JSON.parse(claude.content).provider['antigravity-claude']
  const geminiProvider = JSON.parse(gemini.content).provider['antigravity-gemini']
  assert.equal(claudeProvider.name, `${siteName} · Antigravity (Claude)`)
  assert.equal(geminiProvider.name, `${siteName} · Antigravity (Gemini)`)
  assert.equal(geminiProvider.options.baseURL, `${root}/antigravity/v1beta`)
  const [secret, config] = setup({ client: 'grok', platform: 'grok' })
  assert.match(secret.content, /^export XAI_API_KEY='YOUR_API_KEY'$/m)
  assert.match(config.content, /^# 星海 .* · Grok Build · Responses$/m)
  assert.doesNotMatch(config.content, /^\[other\]/m)
})

test('CC Switch encodes the same branded provider in its URL and embedded Codex config', () => {
  for (const clientType of ['codex-http', 'codex-websocket']) {
    const url = new URL(buildCcSwitchImportDeeplink({ baseUrl: root, platform: 'openai', clientType, providerName: siteName, apiKey: fakeKey, usageScript: CC_SWITCH_USAGE_SCRIPT }))
    assert.equal(`${url.protocol}//${url.host}${url.pathname}`, 'ccswitch://v1/import')
    const params = url.searchParams
    assert.equal(params.get('resource'), 'provider')
    assert.equal(params.get('app'), 'codex')
    assert.equal(params.get('name'), siteName)
    assert.equal(params.get('apiKey'), fakeKey)
    assert.equal(params.get('endpoint'), root)
    assert.equal(Buffer.from(params.get('usageScript'), 'base64').toString('utf8'), CC_SWITCH_USAGE_SCRIPT)
    const { config } = JSON.parse(Buffer.from(params.get('config'), 'base64').toString('utf8'))
    assert.match(config, /^model_provider = "portal"$/m)
    assert.match(config, /^\[model_providers\.portal\]$/m)
    assert.equal(tomlName(config), siteName)
    assert.ok(config.includes(`supports_websockets = ${clientType === 'codex-websocket'}\n`))
    assert.match(config, /^experimental_bearer_token = "fixture-key-not-a-credential"$/m)
  }
})

test('Codex download uses the gateway identity and Ollama Cloud settings keep the managed provider', () => {
  assert.equal(codexManifestEndpoint(root), `${root}/v1/models?format=codex`)
  const [secret, config] = setup({ platform: 'ollama_cloud', catalog: 'remote', model: 'gpt-oss:120b' })
  assert.match(secret.content, /^export GATEWAY_API_KEY=/m)
  assert.equal(tomlName(config.content), `${siteName} · Ollama Cloud`)
  assert.ok(config.content.includes(`model_catalog_url = ${JSON.stringify(`${root}/v1/models`)}`))
})

test('API examples reference only the shared environment variable and preserve provider headers', () => {
  for (const [platform, header, prefix] of [
    ['openai', 'Authorization', 'Bearer '], ['anthropic', 'x-api-key', ''], ['gemini', 'x-goog-api-key', ''],
  ]) {
    assert.ok(apiExample(root, { platform }, 'cURL').code.includes(`-H "${header}: ${prefix}$GATEWAY_API_KEY"`))
    assert.ok(apiExample(root, { platform }, 'Python').code.includes(`"${header}": "${prefix}" + os.environ["GATEWAY_API_KEY"]`))
    assert.ok(apiExample(root, { platform }, 'TypeScript').code.includes(`'${header}': "${prefix}" + process.env.GATEWAY_API_KEY!`))
  }
})

test('both locales use the same environment variable in the setup and batch instructions', () => {
  for (const locale of supportedLocales) {
    const text = getTranslator(locale)
    for (const key of [
      'keys.setup.setUpApiAccessForThis', 'keys.setup.theExampleReadsYourKeyFrom',
      'batchImage.guide.gatherFullPromptsFromTheConversation',
    ]) {
      const message = text(key, { keyEnv: 'GATEWAY_API_KEY' })
      assert.match(message, /\bGATEWAY_API_KEY\b/)
      assert.doesNotMatch(message, /SUB2API|\{keyEnv\}/)
    }
  }
})
