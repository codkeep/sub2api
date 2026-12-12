import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ apiClient: { post } }))

import { generateBatch, generateRow } from '@/api/admin/oauthJson'

describe('admin OAuth JSON API', () => {
  beforeEach(() => post.mockReset())

  it('requests a structured account result using the active cancellation signal', async () => {
    const signal = new AbortController().signal
    const input = 'user@example.test----example-pass----EXAMPLESECRET'
    const result = { successes: [], failures: [{ code: 'FAILED', message: 'Login failed' }] }
    post.mockResolvedValue({ data: result })

    expect(await generateRow({ input, proxy_id: 12 }, signal)).toEqual(result)
    expect(post).toHaveBeenCalledWith(
      '/admin/openai/oauth-json',
      { input, proxy_id: 12, result_format: 'json' },
      { timeout: 0, signal }
    )
  })

  it.each([
    'OPENAI_BATCH_OAUTH_CLOUDFLARE_CHALLENGE',
    'OPENAI_BATCH_OAUTH_HTTP_ERROR',
    'OPENAI_BATCH_OAUTH_SESSION_INIT_FAILED',
    'OPENAI_BATCH_OAUTH_RATE_LIMITED'
  ])('preserves %s in the HTTP row result', async (code) => {
    const signal = new AbortController().signal
    const result = { successes: [], failures: [{ code, message: 'Fixed public error' }] }
    const request = { input: 'user@example.test----example-pass----EXAMPLESECRET', proxy_id: 12 }
    post.mockResolvedValue({ data: result })

    expect(await generateRow(request, signal)).toEqual(result)
    expect(post).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith('/admin/openai/oauth-json', { ...request, result_format: 'json' }, { timeout: 0, signal })
    expect(request).not.toHaveProperty('result_format')
  })

  it('posts the original batch input with no timeout and returns download metadata', async () => {
    const blob = new Blob(['generated'], { type: 'application/zip' })
    post.mockResolvedValue({
      data: blob,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="oauth-export.zip"',
        'x-oauth-json-total': '3',
        'x-oauth-json-succeeded': '2',
        'x-oauth-json-failed': '1'
      }
    })

    const input = 'first@example.test----example-pass----EXAMPLESECRETA\nsecond@example.test----example-pass-2----EXAMPLESECRETB'
    const result = await generateBatch({ input, proxy_id: 12 })

    expect(post).toHaveBeenCalledWith(
      '/admin/openai/oauth-json',
      { input, proxy_id: 12 },
      { responseType: 'blob', timeout: 0 }
    )
    expect(result).toMatchObject({
      blob,
      filename: 'oauth-export.zip',
      contentType: 'application/zip',
      total: 3,
      succeeded: 2,
      failed: 1
    })
  })

  it('omits an unset proxy and sanitizes a server filename to its basename', async () => {
    post.mockResolvedValue({
      data: new Blob(['{}'], { type: 'application/json' }),
      headers: {
        'content-type': 'application/json',
        'content-disposition': "attachment; filename*=UTF-8''..%2Fgenerated.json"
      }
    })

    const result = await generateBatch({ input: 'user@example.test----example-pass----EXAMPLESECRET' })

    expect(post).toHaveBeenCalledWith(
      '/admin/openai/oauth-json',
      { input: 'user@example.test----example-pass----EXAMPLESECRET' },
      { responseType: 'blob', timeout: 0 }
    )
    expect(result.filename).toBe('generated.json')
    expect(result.total).toBeUndefined()
  })
})
