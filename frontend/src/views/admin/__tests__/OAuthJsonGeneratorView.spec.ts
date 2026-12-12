import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import OAuthJsonGeneratorView from '@/views/admin/OAuthJsonGeneratorView.vue'
import type { OAuthJSONRowResult } from '@/api/admin/oauthJson'

const mocks = vi.hoisted(() => ({
  generateRow: vi.fn(),
  getAllWithCount: vi.fn(),
  saveAs: vi.fn()
}))

vi.mock('@/api/admin/oauthJson', () => ({ default: { generateRow: mocks.generateRow } }))
vi.mock('@/api/admin/proxies', () => ({ default: { getAllWithCount: mocks.getAllWithCount } }))
vi.mock('file-saver', () => ({ saveAs: mocks.saveAs }))
vi.mock('vue-i18n', async () => {
  const actual = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string, params?: Record<string, unknown>) =>
        params ? `${key}:${Object.values(params).join('|')}` : key
    })
  }
})

function mountView() {
  return mount(OAuthJsonGeneratorView, {
    global: {
      stubs: {
        AppLayout: { template: '<div><slot /></div>' },
        Icon: true,
        BaseDialog: {
          props: ['show'],
          template: '<div v-if="show"><slot /><slot name="footer" /></div>'
        },
        ProxySelector: {
          props: ['modelValue', 'proxies'],
          emits: ['update:modelValue'],
          template: '<button type="button" @click="$emit(\'update:modelValue\', 12)">proxy</button>'
        }
      }
    }
  })
}

const success = {
  filename: 'first@example.test.json',
  data: { type: 'sub2api-data', accounts: [{ credentials: { access_token: 'fixture-output-token' } }] }
}

function deferredRow() {
  let resolve!: (value: OAuthJSONRowResult) => void
  const promise = new Promise<OAuthJSONRowResult>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

let wrapper: ReturnType<typeof mountView>

beforeEach(async () => {
  vi.resetAllMocks()
  mocks.getAllWithCount.mockResolvedValue([])
  wrapper = mountView()
  await flushPromises()
})

afterEach(() => wrapper.unmount())

describe('OAuthJsonGeneratorView', () => {
  it('reports invalid line numbers without submitting the batch', async () => {
    await wrapper.get('[data-test="credential-input"]').setValue(
      'valid@example.test----example-pass----EXAMPLESECRET\nmissing-fields----example-pass'
    )
    await wrapper.get('form').trigger('submit')

    expect(mocks.generateRow).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="validation-error"]').text()).toContain('2')
  })

  it('updates individual rows as requests finish and only downloads on request', async () => {
    const first = deferredRow()
    const second = deferredRow()
    mocks.generateRow.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const firstInput = 'first@example.test----example-pass----EXAMPLESECRETA'
    const secondInput = 'second@example.test----example-pass-2----EXAMPLESECRETB'

    await wrapper.get('[data-test="proxy-selector"]').trigger('click')
    await wrapper.get('[data-test="credential-input"]').setValue(`${firstInput}\r\n\r\n${secondInput}`)
    await wrapper.get('form').trigger('submit')

    const rows = wrapper.findAll('[data-test="result-row"]')
    expect(rows[0].text()).toContain('admin.oauthJson.result.processing')
    expect(rows[1].text()).toContain('admin.oauthJson.result.queued')
    expect(rows[1].get('td').text()).toBe('3')
    expect(mocks.generateRow).toHaveBeenCalledTimes(1)
    expect(mocks.generateRow).toHaveBeenNthCalledWith(1, { input: firstInput, proxy_id: 12 }, expect.any(AbortSignal))
    expect(wrapper.get<HTMLTextAreaElement>('[data-test="credential-input"]').element.value).toBe('')

    first.resolve({ successes: [success], failures: [] })
    await flushPromises()
    expect(rows[0].text()).toContain('admin.oauthJson.result.succeeded')
    expect(rows[1].text()).toContain('admin.oauthJson.result.processing')
    expect(wrapper.text()).not.toContain('fixture-output-token')
    expect(mocks.saveAs).not.toHaveBeenCalled()

    await rows[0].get('[data-test="preview-json"]').trigger('click')
    expect(wrapper.get('[data-test="json-content"]').text()).toContain('fixture-output-token')
    await rows[0].get('[data-test="download-json"]').trigger('click')
    expect(mocks.saveAs).toHaveBeenCalledWith(expect.any(Blob), success.filename)

    second.resolve({ successes: [], failures: [{ code: 'FAILED', message: 'Account login failed' }] })
    await flushPromises()
    expect(rows[1].text()).toContain('Account login failed')
    expect(rows[1].find('[data-test="download-json"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="result-summary"]').text()).toContain('2|2|1|1')
    expect(mocks.saveAs).toHaveBeenCalledTimes(1)
    expect(wrapper.html()).not.toContain('EXAMPLESECRET')
  })

  it.each([
    ['OPENAI_BATCH_OAUTH_CLOUDFLARE_CHALLENGE', 'cloudflareChallenge'],
    ['OPENAI_BATCH_OAUTH_HTTP_ERROR', 'httpRejected'],
    ['OPENAI_BATCH_OAUTH_SESSION_INIT_FAILED', 'sessionInitFailed'],
    ['OPENAI_BATCH_OAUTH_RATE_LIMITED', 'rateLimited']
  ])('renders the fixed HTTP message for %s without exposing upstream details', async (code, key) => {
    mocks.generateRow.mockResolvedValue({
      successes: [],
      failures: [{ code, message: 'password-canary TOTP-canary Cookie-canary token-canary' }]
    })
    await wrapper.get('[data-test="credential-input"]').setValue('first@example.test----example-pass----EXAMPLESECRET')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const row = wrapper.get('[data-test="result-row"]')
    expect(row.text()).toContain(`admin.oauthJson.errors.${key}`)
    expect(row.text()).toContain('admin.oauthJson.result.failed')
    expect(row.find('[data-test="download-json"]').exists()).toBe(false)
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('canary')
    expect(wrapper.html()).not.toContain('EXAMPLESECRET')
    expect(wrapper.get('table').classes()).toContain('min-w-[640px]')
    expect(mocks.generateRow).toHaveBeenCalledTimes(1)
    expect(mocks.saveAs).not.toHaveBeenCalled()
  })

  it('supports the exact legacy challenge message and continues HTTP processing', async () => {
    mocks.generateRow
      .mockResolvedValueOnce({ successes: [], failures: [{ code: 'OPENAI_BATCH_OAUTH_LOGIN_FAILED', message: 'OpenAI HTTP session was challenged by Cloudflare' }] })
      .mockResolvedValueOnce({ successes: [success], failures: [] })
    await wrapper.get('[data-test="credential-input"]').setValue(
      'first@example.test----example-pass----EXAMPLESECRET\nsecond@example.test----example-pass----EXAMPLESECRET'
    )
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const rows = wrapper.findAll('[data-test="result-row"]')
    expect(rows[0].text()).toContain('admin.oauthJson.errors.cloudflareChallenge')
    expect(rows[1].text()).toContain('admin.oauthJson.result.succeeded')
    expect(wrapper.get('[data-test="result-summary"]').text()).toContain('2|2|1|1')
    expect(mocks.generateRow).toHaveBeenCalledTimes(2)
    expect(wrapper.find('a').exists()).toBe(false)
  })

  it('localizes classified request errors before displaying a queue-stopping failure', async () => {
    mocks.generateRow.mockRejectedValue({ status: 429, reason: 'OPENAI_BATCH_OAUTH_RATE_LIMITED', message: 'token-canary' })
    await wrapper.get('[data-test="credential-input"]').setValue(
      'first@example.test----example-pass----EXAMPLESECRET\nsecond@example.test----example-pass----EXAMPLESECRET'
    )
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-test="request-error"]').text()).toBe('admin.oauthJson.errors.rateLimited')
    expect(wrapper.html()).not.toContain('token-canary')
    expect(mocks.generateRow).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[data-test="result-row"]')[1].text()).toContain('admin.oauthJson.result.stopped')
  })

  it('stops the queue on a permission error', async () => {
    mocks.generateRow.mockRejectedValue({ status: 403, message: 'Admin access required' })
    await wrapper.get('[data-test="credential-input"]').setValue(
      'first@example.test----example-pass----EXAMPLESECRET\nsecond@example.test----example-pass----EXAMPLESECRET'
    )
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mocks.generateRow).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[data-test="result-row"]')[1].text()).toContain('admin.oauthJson.result.stopped')
    expect(wrapper.get('[data-test="request-error"]').text()).toContain('Admin access required')
    expect(mocks.saveAs).not.toHaveBeenCalled()
  })
})
