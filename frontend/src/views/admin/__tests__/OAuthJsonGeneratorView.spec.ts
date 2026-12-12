import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import OAuthJsonGeneratorView from '@/views/admin/OAuthJsonGeneratorView.vue'

const mocks = vi.hoisted(() => ({
  generateBatch: vi.fn(),
  getAllWithCount: vi.fn(),
  extractApiErrorMessage: vi.fn((_error: unknown, fallback: string) => fallback)
}))

vi.mock('@/api/admin/oauthJson', () => ({
  default: { generateBatch: mocks.generateBatch }
}))
vi.mock('@/api/admin/proxies', () => ({
  default: { getAllWithCount: mocks.getAllWithCount }
}))
vi.mock('@/utils/apiError', () => ({ extractApiErrorMessage: mocks.extractApiErrorMessage }))
vi.mock('vue-i18n', async () => {
  const actual = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string, params?: Record<string, unknown>) => {
        if (!params) return key
        return `${key}:${Object.values(params).join('|')}`
      }
    })
  }
})

const AppLayoutStub = { template: '<div><slot /></div>' }
const IconStub = { template: '<span />' }
const TotpStepUpDialogStub = { template: '<div />' }
const ProxySelectorStub = {
  props: ['modelValue', 'proxies'],
  emits: ['update:modelValue'],
  template: '<button type="button" data-test="proxy-selector-stub" @click="$emit(\'update:modelValue\', 12)">proxy</button>'
}

function mountView() {
  return mount(OAuthJsonGeneratorView, {
    global: {
      stubs: {
        AppLayout: AppLayoutStub,
        Icon: IconStub,
        TotpStepUpDialog: TotpStepUpDialogStub,
        ProxySelector: ProxySelectorStub
      }
    }
  })
}

describe('OAuthJsonGeneratorView', () => {
  const createObjectURL = vi.fn(() => 'blob:oauth-json-result')
  const revokeObjectURL = vi.fn()
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  beforeEach(() => {
    mocks.generateBatch.mockReset()
    mocks.getAllWithCount.mockReset()
    mocks.getAllWithCount.mockResolvedValue([])
    mocks.extractApiErrorMessage.mockClear()
    createObjectURL.mockClear()
    revokeObjectURL.mockClear()
    anchorClick.mockClear()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('reports invalid line numbers locally without sending credentials', async () => {
    const wrapper = mountView()
    await wrapper.get('[data-test="credential-input"]').setValue(
      'valid@example.test----example-pass----EXAMPLESECRET\nmissing-fields----example-pass'
    )
    await wrapper.get('form').trigger('submit')

    expect(mocks.generateBatch).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="validation-error"]').text()).toContain('2')
    expect(wrapper.get<HTMLInputElement>('[data-test="credential-input"]').element.value).toContain('missing-fields')
  })

  it('sends the untouched input, downloads the blob, shows header totals, and clears credentials', async () => {
    const blob = new Blob(['generated'], { type: 'application/zip' })
    mocks.generateBatch.mockResolvedValue({
      blob,
      filename: 'oauth-result.zip',
      contentType: 'application/zip',
      total: 2,
      succeeded: 1,
      failed: 1
    })
    const wrapper = mountView()
    const input = 'first@example.test----example-pass----EXAMPLESECRETA\r\nsecond@example.test----example-pass-2----EXAMPLESECRETB'

    await flushPromises()
    await wrapper.get('[data-test="proxy-selector"]').trigger('click')
    await wrapper.get('[data-test="credential-input"]').setValue(input)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(mocks.generateBatch).toHaveBeenCalledWith({ input: input.replace(/\r\n/g, '\n'), proxy_id: 12 })
    expect(createObjectURL).toHaveBeenCalledWith(blob)
    expect(anchorClick).toHaveBeenCalled()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:oauth-json-result')
    expect(wrapper.get<HTMLInputElement>('[data-test="credential-input"]').element.value).toBe('')
    expect(wrapper.get('[data-test="result-summary"]').text()).toContain('2')
    expect(wrapper.get('[data-test="result-summary"]').text()).toContain('1')
    expect(wrapper.html()).not.toContain('EXAMPLESECRETA')
    expect(wrapper.find('[data-test="request-error"]').exists()).toBe(false)
  })

  it('clears credentials after a failed request without attempting a download', async () => {
    mocks.generateBatch.mockRejectedValue(new Error('request failed'))
    const wrapper = mountView()

    await wrapper.get('[data-test="credential-input"]').setValue(
      'user@example.test----example-pass----EXAMPLESECRET'
    )
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get<HTMLInputElement>('[data-test="credential-input"]').element.value).toBe('')
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="request-error"]').text()).toContain('admin.oauthJson.errors.generateFailed')
  })
})
