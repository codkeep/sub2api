<template>
  <AppLayout>
    <div class="mx-auto max-w-6xl space-y-6">
      <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section class="card overflow-hidden" aria-labelledby="oauth-json-input-title">
          <div class="border-b border-gray-200 px-5 py-4 dark:border-dark-700 sm:px-6">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h2 id="oauth-json-input-title" class="text-base font-semibold text-gray-950 dark:text-white">
                {{ t('admin.oauthJson.inputLabel') }}
              </h2>
              <span class="rounded-md bg-gray-100 px-2.5 py-1 text-xs font-medium tabular-nums text-gray-600 dark:bg-dark-800 dark:text-dark-300">
                {{ t('admin.oauthJson.accountCount', { count: accountLineCount }) }}
              </span>
            </div>
          </div>

          <form class="space-y-5 p-5 sm:p-6" @submit.prevent="handleGenerate">
            <div>
              <textarea
                v-model="rawInput"
                data-test="credential-input"
                class="input min-h-[300px] resize-y font-mono text-sm leading-6"
                :placeholder="t('admin.oauthJson.inputPlaceholder')"
                :aria-describedby="validationError ? 'oauth-json-input-error oauth-json-input-hint' : 'oauth-json-input-hint'"
                :aria-invalid="Boolean(validationError)"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :disabled="loading"
                @input="validationError = ''"
              ></textarea>
              <p id="oauth-json-input-hint" class="mt-2 text-xs leading-5 text-gray-500 dark:text-dark-400">
                {{ t('admin.oauthJson.inputHint') }}
              </p>
              <p
                v-if="validationError"
                id="oauth-json-input-error"
                data-test="validation-error"
                role="alert"
                class="mt-2 text-sm font-medium text-red-600 dark:text-red-400"
              >
                {{ validationError }}
              </p>
            </div>

            <div class="max-w-xl">
              <label class="input-label">{{ t('admin.oauthJson.proxyLabel') }}</label>
              <ProxySelector
                v-model="selectedProxyId"
                data-test="proxy-selector"
                :proxies="proxies"
                :disabled="loading || proxiesLoading"
              />
              <p class="mt-2 text-xs leading-5 text-gray-500 dark:text-dark-400">
                {{ proxiesLoading ? t('common.loading') : t('admin.oauthJson.proxyHint') }}
              </p>
              <p v-if="proxyLoadError" role="alert" class="mt-2 text-sm text-red-600 dark:text-red-400">
                {{ proxyLoadError }}
              </p>
            </div>

            <div class="flex flex-wrap items-center gap-3 border-t border-gray-200 pt-5 dark:border-dark-700">
              <button
                type="submit"
                data-test="generate-button"
                class="btn btn-primary min-w-40"
                :disabled="loading || proxiesLoading"
              >
                <span v-if="loading" class="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"></span>
                {{ loading ? t('admin.oauthJson.generating') : t('admin.oauthJson.generate') }}
              </button>
              <p v-if="loading" role="status" class="text-sm text-gray-500 dark:text-dark-400">
                {{ t('admin.oauthJson.longRunning') }}
              </p>
            </div>
          </form>
        </section>

        <aside class="card h-fit p-5 sm:p-6" aria-labelledby="oauth-json-privacy-title">
          <div class="mb-5 flex h-10 w-10 items-center justify-center rounded-lg bg-primary-50 text-primary-700 dark:bg-primary-950/40 dark:text-primary-300">
            <Icon name="shield" size="md" />
          </div>
          <h2 id="oauth-json-privacy-title" class="text-base font-semibold text-gray-950 dark:text-white">
            {{ t('admin.oauthJson.privacyTitle') }}
          </h2>
          <ol class="mt-4 space-y-4">
            <li v-for="(item, index) in privacyItems" :key="index" class="grid grid-cols-[24px_1fr] gap-3 text-sm leading-6 text-gray-600 dark:text-dark-300">
              <span class="flex h-6 w-6 items-center justify-center rounded-full border border-gray-300 text-xs font-semibold text-gray-500 dark:border-dark-600 dark:text-dark-300">
                {{ index + 1 }}
              </span>
              <span>{{ item }}</span>
            </li>
          </ol>
        </aside>
      </div>

      <section v-if="rows.length" class="card" aria-labelledby="oauth-json-results-title">
        <div class="border-b border-gray-200 px-5 py-4 dark:border-dark-700 sm:px-6">
          <h2 id="oauth-json-results-title" class="font-semibold text-gray-950 dark:text-white">
            {{ t('admin.oauthJson.result.title') }}
          </h2>
          <p data-test="result-summary" role="status" class="mt-1 text-sm tabular-nums text-gray-600 dark:text-dark-300">
            {{ t('admin.oauthJson.result.progress', { done: succeeded + failed, total: rows.length, succeeded, failed }) }}
          </p>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[640px] text-left text-sm">
            <thead class="text-gray-500 dark:text-dark-300">
              <tr>
                <th scope="col" class="px-4 py-3 font-medium">{{ t('admin.oauthJson.result.line') }}</th>
                <th scope="col" class="px-4 py-3 font-medium">{{ t('admin.oauthJson.result.account') }}</th>
                <th scope="col" class="px-4 py-3 font-medium">{{ t('common.status') }}</th>
                <th scope="col" class="px-4 py-3 font-medium">{{ t('common.actions') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-200 border-t border-gray-200 dark:divide-dark-700 dark:border-dark-700">
              <tr v-for="row in rows" :key="row.line" data-test="result-row" class="align-top">
                <td class="px-4 py-3 tabular-nums text-gray-500 dark:text-dark-300">{{ row.line }}</td>
                <td class="max-w-xs break-all px-4 py-3 text-gray-950 dark:text-white">{{ row.email }}</td>
                <td class="min-w-32 px-4 py-3">
                  <span :class="statusClasses[row.status]" class="font-medium">{{ statusLabels[row.status] }}</span>
                  <p v-if="row.error" class="mt-1 text-xs text-gray-600 dark:text-dark-300">{{ row.error }}</p>
                </td>
                <td class="px-4 py-2">
                  <div v-if="row.result" class="flex flex-wrap gap-2">
                    <button type="button" class="btn btn-secondary btn-sm" data-test="preview-json" @click="preview = row.result">
                      {{ t('admin.oauthJson.result.preview') }}
                    </button>
                    <button type="button" class="btn btn-secondary btn-sm" data-test="download-json" @click="downloadResult(row.result)">
                      {{ t('admin.oauthJson.result.download') }}
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div
        v-if="requestError"
        data-test="request-error"
        role="alert"
        class="rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm font-medium text-red-700 dark:border-red-900/70 dark:bg-red-950/30 dark:text-red-300"
      >
        {{ requestError }}
      </div>
    </div>
    <BaseDialog :show="preview !== null" :title="t('admin.oauthJson.result.preview')" width="wide" @close="preview = null">
      <template v-if="preview">
        <p class="mb-3 text-sm text-gray-600 dark:text-dark-300">{{ t('admin.oauthJson.result.sensitive') }}</p>
        <pre tabindex="0" data-test="json-content" class="max-h-[55vh] overflow-auto rounded-lg bg-gray-100 p-4 text-xs dark:bg-dark-800">{{ prettyJSON(preview) }}</pre>
      </template>
      <template #footer>
        <button v-if="preview" type="button" class="btn btn-primary" @click="downloadResult(preview)">
          {{ t('admin.oauthJson.result.download') }}
        </button>
      </template>
    </BaseDialog>
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { saveAs } from 'file-saver'
import AppLayout from '@/components/layout/AppLayout.vue'
import BaseDialog from '@/components/common/BaseDialog.vue'
import ProxySelector from '@/components/common/ProxySelector.vue'
import Icon from '@/components/icons/Icon.vue'
import oauthJsonAPI, { type OAuthJSONAccountResult } from '@/api/admin/oauthJson'
import proxiesAPI from '@/api/admin/proxies'
import type { Proxy } from '@/types'
import { extractApiErrorMessage } from '@/utils/apiError'
import { oauthJsonErrorMessage } from '@/utils/oauthJsonErrors'

type RowStatus = 'queued' | 'processing' | 'succeeded' | 'failed' | 'stopped'

interface ResultRow {
  line: number
  email: string
  status: RowStatus
  result?: OAuthJSONAccountResult
  error?: string
}

const statusClasses: Record<RowStatus, string> = {
  queued: 'text-gray-500 dark:text-dark-300',
  processing: 'text-primary-700 dark:text-primary-300',
  succeeded: 'text-emerald-700 dark:text-emerald-400',
  failed: 'text-red-700 dark:text-red-400',
  stopped: 'text-gray-500 dark:text-dark-300'
}

const { t } = useI18n()
const rawInput = ref('')
const proxies = ref<Proxy[]>([])
const selectedProxyId = ref<number | null>(null)
const proxiesLoading = ref(false)
const proxyLoadError = ref('')
const loading = ref(false)
const validationError = ref('')
const requestError = ref('')
const rows = ref<ResultRow[]>([])
const preview = ref<OAuthJSONAccountResult | null>(null)
let activeRun: AbortController | null = null

const accountLineCount = computed(() => rawInput.value.split(/\r?\n/).filter((line) => line.trim() !== '').length)
const privacyItems = computed(() => [
  t('admin.oauthJson.privacyItems.transient'),
  t('admin.oauthJson.privacyItems.server'),
  t('admin.oauthJson.privacyItems.download')
])
const statusLabels = computed(() => ({
  queued: t('admin.oauthJson.result.queued'),
  processing: t('admin.oauthJson.result.processing'),
  succeeded: t('admin.oauthJson.result.succeeded'),
  failed: t('admin.oauthJson.result.failed'),
  stopped: t('admin.oauthJson.result.stopped')
}))
const succeeded = computed(() => rows.value.filter((row) => row.status === 'succeeded').length)
const failed = computed(() => rows.value.filter((row) => row.status === 'failed').length)

async function loadProxies() {
  proxiesLoading.value = true
  proxyLoadError.value = ''
  try {
    proxies.value = await proxiesAPI.getAllWithCount()
  } catch (error) {
    proxyLoadError.value = extractApiErrorMessage(error, t('admin.oauthJson.errors.proxyLoadFailed'))
  } finally {
    proxiesLoading.value = false
  }
}

onMounted(loadProxies)
onBeforeUnmount(() => activeRun?.abort())

function parseInput() {
  const entries = rawInput.value.split(/\r?\n/)
    .map((input, index) => ({ input: input.trim(), line: index + 1 }))
    .filter(({ input }) => input !== '')
  if (!entries.length) {
    validationError.value = t('admin.oauthJson.validation.empty')
    return null
  }
  if (entries.length > 50 || new TextEncoder().encode(rawInput.value).length > 256 * 1024) {
    validationError.value = t('admin.oauthJson.validation.limit')
    return null
  }
  const invalidLines = entries.filter(({ input }) => {
    const fields = input.split('----')
    return fields.length !== 3 || !fields[0].trim().includes('@') || fields.some((field) => !field.trim())
  })
  if (invalidLines.length) {
    validationError.value = t('admin.oauthJson.validation.invalidLines', { lines: invalidLines.map(({ line }) => line).join(', ') })
    return null
  }
  return entries
}

function prettyJSON(result: OAuthJSONAccountResult) {
  return JSON.stringify(result.data, null, 2) + '\n'
}

function downloadResult(result: OAuthJSONAccountResult) {
  const filename = Array.from(result.filename.replace(/[\\/:*?"<>|]/g, '_'))
    .filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    .join('')
  saveAs(new Blob([prettyJSON(result)], { type: 'application/json;charset=utf-8' }), filename || 'openai-oauth.json')
}

async function handleGenerate() {
  if (loading.value || proxiesLoading.value) return

  validationError.value = ''
  requestError.value = ''
  const entries = parseInput()
  if (!entries) return

  const controller = new AbortController()
  activeRun = controller
  const proxyID = selectedProxyId.value
  preview.value = null
  rows.value = entries.map(({ input, line }) => ({ line, email: input.split('----', 1)[0].trim(), status: 'queued' }))
  rawInput.value = ''
  loading.value = true
  const fallback = t('admin.oauthJson.errors.generateFailed')
  try {
    for (const [index, entry] of entries.entries()) {
      if (controller.signal.aborted) break
      const row = rows.value[index]
      row.status = 'processing'
      try {
        const result = await oauthJsonAPI.generateRow({
          input: entry.input,
          ...(proxyID !== null ? { proxy_id: proxyID } : {})
        }, controller.signal)
        if (controller.signal.aborted) break
        const success = result.successes[0]
        if (success) {
          row.result = success
          row.status = 'succeeded'
        } else {
          row.status = 'failed'
          row.error = oauthJsonErrorMessage(result.failures[0], t, fallback)
        }
      } catch (error) {
        if (controller.signal.aborted) break
        row.status = 'failed'
        row.error = oauthJsonErrorMessage(error, t, fallback)
        const status = (error as { status?: number } | null)?.status
        if (status === 0 || status === 401 || status === 403 || status === 423 || status === 429 || (status !== undefined && status >= 500)) {
          requestError.value = row.error
          break
        }
      } finally {
        entry.input = ''
      }
    }
  } finally {
    for (const entry of entries) entry.input = ''
    for (const row of rows.value) {
      if (row.status === 'queued' || row.status === 'processing') row.status = 'stopped'
    }
    activeRun = null
    loading.value = false
  }
}
</script>
