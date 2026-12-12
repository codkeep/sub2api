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

      <section
        v-if="resultSummary"
        data-test="result-summary"
        aria-live="polite"
        class="card border-l-4 border-l-emerald-500 p-5 sm:p-6"
      >
        <h2 class="font-semibold text-gray-950 dark:text-white">{{ t('admin.oauthJson.result.title') }}</h2>
        <p class="mt-1 text-sm text-gray-500 dark:text-dark-400">{{ t('admin.oauthJson.result.downloaded', { filename: resultSummary.filename }) }}</p>
        <dl class="mt-5 grid grid-cols-3 divide-x divide-gray-200 dark:divide-dark-700">
          <div v-for="stat in resultStats" :key="stat.label" class="px-4 first:pl-0 last:pr-0">
            <dt class="text-xs font-medium text-gray-500 dark:text-dark-400">{{ stat.label }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums text-gray-950 dark:text-white">{{ stat.value }}</dd>
          </div>
        </dl>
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
    <TotpStepUpDialog :controller="stepUp" />
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AppLayout from '@/components/layout/AppLayout.vue'
import ProxySelector from '@/components/common/ProxySelector.vue'
import TotpStepUpDialog from '@/components/auth/TotpStepUpDialog.vue'
import Icon from '@/components/icons/Icon.vue'
import { isStepUpCancelled, useStepUp } from '@/composables/useStepUp'
import oauthJsonAPI, { type OAuthJSONGenerateResult } from '@/api/admin/oauthJson'
import proxiesAPI from '@/api/admin/proxies'
import type { Proxy } from '@/types'
import { extractApiErrorMessage } from '@/utils/apiError'

interface ResultSummary {
  filename: string
  total?: number
  succeeded?: number
  failed?: number
}

const { t } = useI18n()
const stepUp = useStepUp()
const rawInput = ref('')
const proxies = ref<Proxy[]>([])
const selectedProxyId = ref<number | null>(null)
const proxiesLoading = ref(false)
const proxyLoadError = ref('')
const loading = ref(false)
const validationError = ref('')
const requestError = ref('')
const resultSummary = ref<ResultSummary | null>(null)

const nonEmptyLines = computed(() => rawInput.value.split(/\r?\n/).filter((line) => line.trim() !== ''))
const accountLineCount = computed(() => nonEmptyLines.value.length)
const privacyItems = computed(() => [
  t('admin.oauthJson.privacyItems.transient'),
  t('admin.oauthJson.privacyItems.server'),
  t('admin.oauthJson.privacyItems.download')
])
const unavailableValue = computed(() => t('admin.oauthJson.result.unavailable'))
const resultStats = computed(() => [
  { label: t('admin.oauthJson.result.total'), value: resultSummary.value?.total ?? unavailableValue.value },
  { label: t('admin.oauthJson.result.succeeded'), value: resultSummary.value?.succeeded ?? unavailableValue.value },
  { label: t('admin.oauthJson.result.failed'), value: resultSummary.value?.failed ?? unavailableValue.value }
])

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

function validateInput(): boolean {
  if (nonEmptyLines.value.length === 0) {
    validationError.value = t('admin.oauthJson.validation.empty')
    return false
  }

  const invalidLineNumbers: number[] = []
  rawInput.value.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '') return
    const fields = line.split('----')
    if (fields.length !== 3 || fields.some((field) => field.trim() === '')) {
      invalidLineNumbers.push(index + 1)
    }
  })
  if (invalidLineNumbers.length > 0) {
    validationError.value = t('admin.oauthJson.validation.invalidLines', { lines: invalidLineNumbers.join(', ') })
    return false
  }
  return true
}

function downloadResult(result: OAuthJSONGenerateResult) {
  if (result.blob.size === 0) throw new Error(t('admin.oauthJson.errors.emptyDownload'))
  const objectURL = URL.createObjectURL(result.blob)
  const link = document.createElement('a')
  link.href = objectURL
  link.download = result.filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(objectURL)
}

async function handleGenerate() {
  if (loading.value) return

  validationError.value = ''
  requestError.value = ''
  resultSummary.value = null
  if (!validateInput()) return

  const input = rawInput.value
  loading.value = true
  try {
    const result = await stepUp.run(() => oauthJsonAPI.generateBatch({
      input,
      ...(selectedProxyId.value !== null ? { proxy_id: selectedProxyId.value } : {})
    }))
    downloadResult(result)
    resultSummary.value = {
      filename: result.filename,
      total: result.total,
      succeeded: result.succeeded,
      failed: result.failed
    }
  } catch (error) {
    if (!isStepUpCancelled(error)) {
      requestError.value = extractApiErrorMessage(error, t('admin.oauthJson.errors.generateFailed'))
    }
  } finally {
    rawInput.value = ''
    loading.value = false
  }
}
</script>
