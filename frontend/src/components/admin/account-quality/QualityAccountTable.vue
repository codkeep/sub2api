<template>
  <div class="min-w-0 rounded-xl border border-gray-200 dark:border-dark-700">
    <div v-if="$slots.toolbar" class="rounded-t-xl border-b border-gray-200 bg-gray-50/80 p-3 dark:border-dark-700 dark:bg-dark-900/35">
      <slot name="toolbar" />
    </div>
    <div ref="viewport" class="quality-account-scroll rounded-xl" role="region" tabindex="0" :aria-label="l('监测账号列表', 'Monitored accounts')">
      <table class="w-full text-left text-sm" :class="$slots.actions ? 'min-w-[43rem]' : 'min-w-[34rem]'">
        <thead class="sticky top-0 z-10 bg-gray-50 text-xs text-gray-600 shadow-[0_1px_0_rgb(148_163_184/0.2)] dark:bg-dark-800 dark:text-dark-200">
          <tr>
            <th scope="col" class="px-3 py-2.5">{{ l('监测账号', 'Account') }}</th>
            <th scope="col" class="px-2 py-2.5">{{ l('平台 / 类型 / 订阅', 'Platform / type / plan') }}</th>
            <th scope="col" class="px-2 py-2.5">{{ l('状态', 'Status') }}</th>
            <th scope="col" class="px-2 py-2.5">{{ l('容量', 'Capacity') }}</th>
            <th v-if="$slots.actions" scope="col" class="px-3 py-2.5">{{ l('操作', 'Actions') }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-gray-100 dark:divide-dark-700">
          <tr v-for="account in rows" :key="account.id" class="hover:bg-gray-50 dark:hover:bg-dark-700/40" :class="selected?.has(account.id) && 'bg-primary-50/50 dark:bg-primary-950/20'">
            <td class="px-3 py-2.5">
              <component :is="selected ? 'label' : 'div'" class="flex items-center gap-2.5" :class="selected && 'cursor-pointer'">
                <input v-if="selected" type="checkbox" class="h-4 w-4 shrink-0 rounded border-gray-300 text-primary-600 focus:ring-primary-500 dark:border-dark-500 dark:bg-dark-800" :checked="selected.has(account.id)" :disabled="disabled" @change="$emit('toggle', account.id)" />
                <span class="min-w-0">
                  <span class="block max-w-52 truncate font-medium text-gray-900 dark:text-gray-100" :title="account.name">{{ account.name }}</span>
                  <span class="font-mono text-xs text-gray-500 dark:text-dark-300">#{{ account.id }}</span>
                </span>
              </component>
            </td>
            <QualityAccountMetaCells :account="account" :now="now" :current="capacity[account.id]" :show-priority="!!$slots.actions" />
            <td v-if="$slots.actions" class="px-3 py-2.5"><slot name="actions" :account="account" /></td>
          </tr>
        </tbody>
      </table>
      <p v-if="!rows.length" role="status" class="px-4 py-7 text-center text-sm text-gray-500 dark:text-dark-300">{{ emptyText }}</p>
    </div>
    <div v-if="$slots.footer" class="rounded-b-xl border-t border-gray-200 px-3 py-2 dark:border-dark-700"><slot name="footer" /></div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { QualityAccount } from '@/api/admin/accountQuality'
import QualityAccountMetaCells from './QualityAccountMetaCells.vue'
import { useQualityUI } from './qualityUI'

defineProps<{ rows: QualityAccount[]; now: number; capacity: Record<number, number | undefined>; emptyText: string; selected?: ReadonlySet<number>; disabled?: boolean }>()
defineEmits<{ toggle: [id: number] }>()
defineSlots<{ toolbar?: () => unknown; actions?: (scope: { account: QualityAccount }) => unknown; footer?: () => unknown }>()
const { l } = useQualityUI()
const viewport = ref<HTMLElement>()
defineExpose({ resetScroll: () => { if (viewport.value) viewport.value.scrollTop = 0 } })
</script>
