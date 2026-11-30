import { useI18n } from 'vue-i18n'
import type { QualityStatus } from '@/api/admin/accountQuality'
export function useQualityUI() {
  const { locale } = useI18n()
  const l = (zh: string, en: string) => (locale.value === 'zh' ? zh : en)
  const date = (value?: string | null) =>
    value ? new Date(value).toLocaleString(locale.value === 'zh' ? 'zh-CN' : 'en') : '—'
  const status = (s: QualityStatus | '') =>
    ({
      queued: l('排队中', 'Queued'),
      running: l('监测中', 'Running'),
      completed: l('已产出 · 待人工判断', 'Output ready · review'),
      failed: l('失败', 'Failed'),
      skipped: l('已跳过', 'Skipped'),
      '': l('尚未监测', 'Not monitored yet'),
    })[s]
  const error = (e: unknown) =>
    typeof e === 'object' && e && 'message' in e
      ? String(e.message)
      : l('操作失败，请稍后重试。', 'Request failed. Please retry.')
  return { l, date, status, error }
}
