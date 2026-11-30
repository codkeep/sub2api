<template>
  <AppLayout>
    <main class="space-y-5">
      <header class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="text-xl font-semibold">{{ l('账户质量监控', 'Account quality monitor') }}</h2>
          <p class="mt-1 text-sm text-gray-500">
            {{
              l(
                '向账户管理中可调度的 ChatGPT 登录账号发送同一模板，按实际产出人工判断模型质量。',
                'Probe schedulable ChatGPT sign-in accounts with the same template and review their actual output.',
              )
            }}
          </p>
        </div>
        <button class="btn btn-primary" :disabled="!settings" @click="settingsOpen = true">
          {{ l('监控设置与模板', 'Schedule & templates') }}
        </button>
      </header>
      <section
        v-if="settings"
        class="grid gap-3 rounded-xl border p-4 text-sm dark:border-dark-700 sm:grid-cols-3"
      >
        <div>
          <span class="muted">{{ l('定时监测', 'Schedule') }}</span
          ><strong>{{
            settings.enabled ? `${settings.daily_at} · ${settings.zone}` : l('未开启', 'Off')
          }}</strong
          ><small v-if="settings.enabled" class="block"
            >{{ l('下次（本地时间）', 'Next (local time)') }} {{ date(settings.next_at) }}</small
          >
        </div>
        <div>
          <span class="muted">{{ l('当前模板 / 模型', 'Active template / model') }}</span
          ><strong>{{ activeName }}</strong
          ><small class="block">{{ settings.model }}</small>
        </div>
        <div>
          <span class="muted">{{ l('每个账号的历史记录', 'History per account') }}</span
          ><strong>{{ settings.keep_count }}</strong>
        </div>
      </section>
      <form class="flex flex-wrap items-center gap-3" @submit.prevent="applyFilter">
        <input
          v-model.trim="query"
          type="search"
          class="input max-w-xs"
          :placeholder="l('按账号名称或 ID 搜索', 'Search by account name or ID')"
        /><button class="btn btn-secondary">{{ l('搜索', 'Search') }}</button
        ><label class="flex items-center gap-2 text-sm"
          ><input v-model="all" type="checkbox" @change="applyFilter" />{{
            l('包含暂不可调度账号', 'Include unavailable accounts')
          }}</label
        ><button type="button" class="btn btn-secondary ml-auto" @click="reload">
          {{ l('刷新', 'Refresh') }}
        </button>
      </form>
      <p v-if="message" role="alert" class="text-sm text-red-600">{{ message }}</p>
      <div class="overflow-x-auto rounded-xl border dark:border-dark-700">
        <table class="w-full text-left text-sm">
          <thead class="bg-gray-50 dark:bg-dark-800">
            <tr>
              <th>{{ l('账户', 'Account') }}</th>
              <th>{{ l('调度状态', 'Scheduling') }}</th>
              <th>{{ l('最近监测', 'Latest probe') }}</th>
              <th>{{ l('操作', 'Actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in accounts" :key="a.id" class="border-t dark:border-dark-700">
              <td>
                <strong>{{ a.name }}</strong
                ><small class="muted">#{{ a.id }}</small>
              </td>
              <td>
                <span
                  :class="
                    a.demoted_until
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  "
                  >{{
                    a.demoted_until ? l('已降级', 'Demoted') : l('正常优先级', 'Normal priority')
                  }}</span
                ><small class="muted"
                  >{{ l('优先级', 'Priority') }} {{ a.priority
                  }}{{ a.demoted_until ? ` → ${a.priority + 1000}` : '' }}</small
                ><small v-if="a.demoted_until" class="block"
                  >{{ l('恢复', 'Restores') }} {{ date(a.demoted_until) }}</small
                ><small v-if="!a.eligible" class="block">{{
                  l('当前不可调度', 'Currently unavailable')
                }}</small>
              </td>
              <td>
                <button v-if="a.latest_id" class="text-left underline" @click="history = a">
                  {{ status(a.latest_status) }}</button
                ><span v-else>{{ status('') }}</span
                ><small v-if="a.latest_at" class="muted">{{ date(a.latest_at) }}</small>
              </td>
              <td>
                <div class="flex flex-wrap gap-2">
                  <button
                    class="link"
                    :disabled="
                      !a.eligible || pending.has(a.id) || ['queued', 'running'].includes(a.latest_status)
                    "
                    @click="run(a)"
                  >
                    {{ l('立即监测', 'Run now') }}</button
                  ><button class="link" @click="history = a">{{ l('历史结果', 'History') }}</button
                  ><button class="link" :disabled="pending.has(a.id)" @click="openDemotion(a)">
                    {{ a.demoted_until ? l('调整降级', 'Adjust demotion') : l('降级', 'Demote') }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!accounts.length">
              <td colspan="4" class="py-8 text-center text-gray-500">
                {{
                  loading
                    ? l('正在读取…', 'Loading…')
                    : l('没有符合条件的 ChatGPT 登录账号。', 'No matching ChatGPT sign-in accounts.')
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="flex items-center gap-3 text-sm">
        <span>{{ l('账户数', 'Accounts') }}: {{ total }}</span
        ><button class="link ml-auto" :disabled="page <= 1" @click="move(-1)">
          {{ l('上一页', 'Previous') }}</button
        >{{ page }} / {{ pages
        }}<button class="link" :disabled="page >= pages" @click="move(1)">
          {{ l('下一页', 'Next') }}
        </button>
      </div>
    </main>
    <QualitySettingsDialog
      v-if="settingsOpen && settings"
      :settings="settings"
      @close="settingsOpen = false"
      @saved="saved"
    />
    <QualityHistoryDialog v-if="history" :key="history.id" :account="history" @close="history = null" />
    <BaseDialog
      :show="!!target"
      :title="l('调整账号调度优先级', 'Adjust scheduling priority')"
      @close="target = null"
      ><form id="quality-demotion" class="space-y-3" @submit.prevent="demote(false)">
        <strong>{{ target?.name }}</strong>
        <p class="text-sm">
          {{
            l(
              '降级期间调度优先级数值临时加 1000（越大越靠后）。不封禁账户，也不中断已建立的会话。到期恢复当时的基础优先级。',
              'Temporarily add 1000 to scheduling priority (larger means lower priority). Existing sessions are not interrupted. On expiry the current base priority takes effect.',
            )
          }}
        </p>
        <label
          >{{ l('从现在起持续多少分钟（1–43200）', 'Duration from now in minutes (1–43200)')
          }}<input v-model.number="minutes" class="input" type="number" required min="1" max="43200"
        /></label>
      </form>
      <template #footer
        ><button
          v-if="target?.demoted_until"
          class="btn btn-secondary"
          :disabled="pending.has(target.id)"
          @click="demote(true)"
        >
          {{ l('立即恢复', 'Restore now') }}</button
        ><button
          class="btn btn-primary"
          type="submit"
          form="quality-demotion"
          :disabled="!target || pending.has(target.id)"
        >
          {{ l('确认降级', 'Confirm demotion') }}
        </button></template
      ></BaseDialog
    >
  </AppLayout>
</template>
<script setup lang="ts">
import { ref, computed, reactive, onMounted, onBeforeUnmount } from 'vue'
import AppLayout from '@/components/layout/AppLayout.vue'
import BaseDialog from '@/components/common/BaseDialog.vue'
import QualitySettingsDialog from '@/components/admin/account-quality/QualitySettingsDialog.vue'
import QualityHistoryDialog from '@/components/admin/account-quality/QualityHistoryDialog.vue'
import { useQualityUI } from '@/components/admin/account-quality/qualityUI'
import {
  accountQuality as api,
  type QualitySettings,
  type QualityAccount,
} from '@/api/admin/accountQuality'
import { useAppStore } from '@/stores'
const { l, status, date, error } = useQualityUI(),
  app = useAppStore()
const settings = ref<QualitySettings | null>(null),
  settingsOpen = ref(false),
  history = ref<QualityAccount | null>(null),
  target = ref<QualityAccount | null>(null)
const accounts = ref<QualityAccount[]>([]),
  page = ref(1),
  pages = ref(1),
  total = ref(0),
  query = ref(''),
  search = ref(''),
  all = ref(false),
  minutes = ref(60),
  message = ref(''),
  loading = ref(false),
  pending = reactive(new Set<number>())
const activeName = computed(
  () => settings.value?.templates.find((t) => t.id === settings.value?.active_template)?.name,
)
let generation = 0,
  configGeneration = 0,
  alive = true,
  lastSettings = 0,
  timer: ReturnType<typeof setInterval>
async function list() {
  const seq = ++generation
  loading.value = true
  try {
    const r = await api.accounts(page.value, search.value, all.value)
    if (!alive || seq !== generation) return
    pages.value = Math.max(1, r.pages)
    if (page.value > pages.value) {
      page.value = pages.value
      return void list()
    }
    accounts.value = r.items
    total.value = r.total
    message.value = ''
  } catch (e) {
    if (alive && seq === generation) message.value = error(e)
  } finally {
    if (seq === generation) loading.value = false
  }
}
async function config() {
  const seq = ++configGeneration
  try {
    const v = await api.settings()
    if (alive && seq === configGeneration) {
      settings.value = v
      lastSettings = Date.now()
    }
  } catch (e) {
    if (alive) app.showError(error(e))
  }
}
function reload() {
  void list()
  void config()
}
function applyFilter() {
  page.value = 1
  search.value = query.value
  void list()
}
function move(by: number) {
  page.value += by
  void list()
}
function saved(v: QualitySettings) {
  configGeneration++
  settings.value = v
  settingsOpen.value = false
  lastSettings = Date.now()
  app.showSuccess(l('监控设置已保存', 'Monitor settings saved'))
  void list()
}
function openDemotion(a: QualityAccount) {
  target.value = a
  minutes.value = 60
}
async function mutate(a: QualityAccount, action: () => Promise<unknown>, ok: string) {
  if (pending.has(a.id)) return
  pending.add(a.id)
  try {
    await action()
    app.showSuccess(ok)
    await list()
  } catch (e) {
    app.showError(error(e))
    void list()
  } finally {
    pending.delete(a.id)
  }
}
function run(a: QualityAccount) {
  void mutate(a, () => api.run(a.id), l('已加入监测队列', 'Probe queued'))
}
function demote(restore: boolean) {
  const a = target.value
  if (!a) return
  const m = restore ? 0 : minutes.value
  void mutate(
    a,
    async () => {
      await api.demote(a.id, m)
      target.value = null
    },
    restore
      ? l('已恢复基础优先级', 'Base priority restored')
      : l('已设置临时降级', 'Temporary demotion applied'),
  )
}
onMounted(() => {
  reload()
  timer = setInterval(() => {
    if (document.hidden) return
    if (!loading.value) void list()
    if (!settingsOpen.value && Date.now() - lastSettings > 60000) void config()
  }, 15000)
})
onBeforeUnmount(() => {
  alive = false
  generation++
  configGeneration++
  clearInterval(timer)
})
</script>
<style scoped>
th,
td {
  @apply px-4 py-3;
}
.muted {
  @apply block text-xs text-gray-500 dark:text-gray-400;
}
.link {
  @apply text-primary-600 hover:underline disabled:cursor-not-allowed disabled:opacity-45 dark:text-primary-400;
}
</style>
