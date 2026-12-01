<template>
  <BaseDialog :show="show" :title="l('选择 API 密钥', 'Choose an API key')" width="wide" :z-index="60" @close="emit('close')">
    <div class="space-y-3">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {{ l('仅显示有效且已关联分组的密钥。点击列表中的密钥即可选用。', 'Only active keys assigned to a group are shown. Select a key from the list to use it.') }}
      </p>
      <div class="relative">
        <Icon name="search" size="sm" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="search"
          type="search"
          maxlength="160"
          class="input pl-9"
          :placeholder="l('搜索密钥名称、分组或密钥 ID', 'Search by key name, group, or key ID')"
          :aria-label="l('搜索 API 密钥', 'Search API keys')"
        />
      </div>
      <div class="overflow-hidden rounded-xl border border-gray-200 dark:border-dark-600">
        <div class="relative">
          <div v-if="keys.length && !loadError" ref="scrollPanel" :inert="loading" class="max-h-80 overflow-auto overscroll-contain sm:max-h-96">
            <table class="w-full table-fixed text-left text-sm">
              <thead class="sticky top-0 z-10 bg-gray-50 text-xs text-gray-500 dark:bg-dark-800 dark:text-gray-400">
                <tr>
                  <th scope="col" class="w-[36%] px-3 py-2 font-medium">{{ l('名称', 'Name') }}</th>
                  <th scope="col" class="w-20 px-3 py-2 font-medium sm:w-24">{{ l('密钥 ID', 'Key ID') }}</th>
                  <th scope="col" class="px-3 py-2 font-medium">{{ l('分组', 'Group') }}</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-200 dark:divide-dark-700">
                <tr
                  v-for="key in keys"
                  :key="key.id"
                  class="cursor-pointer hover:bg-gray-50 focus-within:bg-gray-50 dark:hover:bg-dark-700 dark:focus-within:bg-dark-700"
                  :class="isSelected(key) ? 'bg-primary-50 dark:bg-primary-900/20' : ''"
                  @click="emit('pick', key)"
                >
                  <td class="p-0">
                    <button
                      type="button"
                      class="flex w-full items-center gap-1.5 px-3 py-2.5 text-left font-medium text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-white"
                      :aria-label="`${key.name} · #${key.id} · ${key.group_name}`"
                      :aria-current="isSelected(key) ? true : undefined"
                      @click.stop="emit('pick', key)"
                    >
                      <Icon v-if="isSelected(key)" name="check" size="sm" class="shrink-0 text-primary-600 dark:text-primary-400" aria-hidden="true" />
                      <span class="min-w-0 [overflow-wrap:anywhere]">{{ key.name }}</span>
                    </button>
                  </td>
                  <td class="px-3 py-2 font-mono text-xs text-gray-500 [overflow-wrap:anywhere] dark:text-gray-400">#{{ key.id }}</td>
                  <td class="px-3 py-2">
                    <GroupBadge :name="key.group_name" :show-rate="false" :truncate="false" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else-if="loadError" class="space-y-3 px-4 py-8 text-center">
            <p role="alert" class="text-sm text-red-600 dark:text-red-400">{{ loadError }}</p>
            <button type="button" class="btn btn-secondary btn-sm" @click="loadKeys">{{ l('重试', 'Retry') }}</button>
          </div>
          <p v-else-if="!loading" role="status" class="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
            {{ query ? l('没有匹配的密钥，请更换搜索条件。', 'No matching keys. Try a different search.') : l('暂无可用密钥。请先创建有效密钥并关联分组。', 'No eligible keys. Create an active API key and assign it to a group first.') }}
          </p>
          <p
            v-if="loading"
            role="status"
            class="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400"
            :class="keys.length ? 'absolute inset-0 z-20 grid place-items-center bg-white/90 dark:bg-dark-800/90' : ''"
          >
            {{ l('正在读取密钥…', 'Loading API keys…') }}
          </p>
        </div>
        <Pagination v-if="total > pageSize" :page="page" :total="total" :page-size="pageSize" :show-page-size-selector="false" @update:page="changePage" />
      </div>
    </div>
    <template #footer>
      <button type="button" class="btn btn-secondary" @click="emit('close')">{{ l('取消', 'Cancel') }}</button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { accountQuality as api, type QualityAPIKey } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import GroupBadge from '@/components/common/GroupBadge.vue'
import Pagination from '@/components/common/Pagination.vue'
import Icon from '@/components/icons/Icon.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ show: boolean; selectedKey?: QualityAPIKey }>()
const emit = defineEmits<{ close: []; pick: [key: QualityAPIKey] }>()
const { l, error } = useQualityUI()
const searchInput = ref<HTMLInputElement>()
const scrollPanel = ref<HTMLElement>()
const search = ref('')
const query = computed(() => search.value.trim().replace(/^#(?=\d+$)/, ''))
const keys = shallowRef<QualityAPIKey[]>([])
const page = ref(1), pageSize = ref(20), total = ref(0)
const loading = ref(false), loadError = ref('')
let request: AbortController | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined

function isSelected(key: QualityAPIKey) {
  return props.selectedKey?.id === key.id && props.selectedKey.group_id === key.group_id
}

function cancelPending() {
  clearTimeout(searchTimer)
  searchTimer = undefined
  request?.abort()
  request = undefined
}

async function loadKeys() {
  if (!props.show) return
  cancelPending()
  const controller = new AbortController()
  request = controller
  loading.value = true
  loadError.value = ''
  try {
    const result = await api.keys(page.value, query.value, controller.signal)
    if (controller.signal.aborted) return
    total.value = result.total
    pageSize.value = result.page_size
    const lastPage = Math.max(1, Math.ceil(result.total / result.page_size))
    if (page.value > lastPage) {
      changePage(lastPage)
      return
    }
    keys.value = result.items
    if (scrollPanel.value) scrollPanel.value.scrollTop = 0
  } catch (e) {
    if (!controller.signal.aborted) loadError.value = error(e)
  } finally {
    if (request === controller) {
      request = undefined
      loading.value = false
    }
  }
}

function changePage(nextPage: number) {
  page.value = nextPage
  void loadKeys()
}

watch(query, () => {
  if (!props.show) return
  cancelPending()
  page.value = 1
  total.value = 0
  loading.value = true
  loadError.value = ''
  searchTimer = setTimeout(() => { void loadKeys() }, 250)
})

watch(() => props.show, (show) => {
  if (show) {
    void loadKeys()
    // Let BaseDialog handle its initial focus before focusing the search field.
    void nextTick(() => { if (props.show) searchInput.value?.focus() })
  } else {
    cancelPending()
    search.value = ''
    page.value = 1
    total.value = 0
    keys.value = []
    loading.value = false
    loadError.value = ''
  }
}, { flush: 'post' })

onBeforeUnmount(cancelPending)
</script>
