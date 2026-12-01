import { useI18n } from 'vue-i18n'
import type { QualityResult, QualityRun, QualityStatus, QualityTask } from '@/api/admin/accountQuality'

export const qualityResultBadge: Record<QualityStatus, string> = {
  queued: 'badge-gray',
  running: 'badge-primary',
  completed: 'badge-success',
  failed: 'badge-danger',
  skipped: 'badge-gray',
}

export function useQualityUI() {
  const { locale } = useI18n()
  const l = (zh: string, en: string) => (locale.value === 'zh' ? zh : en)
  const date = (value?: string | null) =>
    value ? new Date(value).toLocaleString(locale.value === 'zh' ? 'zh-CN' : 'en') : '—'
  const durationMs = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 1000))
    if (seconds === 0) return l('<1 秒', '<1 s')
    if (seconds < 60) return l(`${seconds} 秒`, `${seconds} s`)
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return l(`${minutes} 分 ${seconds % 60} 秒`, `${minutes} m ${seconds % 60} s`)
    const hours = Math.floor(minutes / 60)
    return l(`${hours} 小时 ${minutes % 60} 分`, `${hours} h ${minutes % 60} m`)
  }
  const duration = (started?: string | null, finished?: string | null) =>
    started && finished ? durationMs(Date.parse(finished) - Date.parse(started)) : '—'
  const resultDuration = (r: QualityResult) => r.elapsed_ms > 0 ? durationMs(r.elapsed_ms) : duration(r.started_at, r.finished_at)
  const effort = (v: string) => {
    const labels: Record<string, string> = { none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: 'Ultra' }
    return v ? l(labels[v] && labels[v] !== v ? `${labels[v]}（${v}）` : v, v) : l('默认', 'Default')
  }
  const schedule = (v: Pick<QualityTask, 'period' | 'daily_at' | 'zone' | 'every'>) => {
    if (v.period === 'daily') return l(`每天 ${v.daily_at}（${v.zone}）`, `Daily at ${v.daily_at} (${v.zone})`)
    if (v.period === 'hourly') return l(`每 ${v.every} 小时`, `Every ${v.every} h`)
    return l(`每 ${v.every} 分钟`, `Every ${v.every} min`)
  }
  const status = (s: QualityStatus) => ({
    queued: l('排队中', 'Queued'),
    running: l('监测中', 'Running'),
    completed: l('已产出 · 待核对', 'Output ready · review'),
    failed: l('失败', 'Failed'),
    skipped: l('已跳过', 'Skipped'),
  })[s]
  const runState = (r: QualityRun) => {
    if (!r.id) return { label: l('尚未监测', 'No runs yet'), badge: 'badge-gray' }
    if (!r.finished_at) return r.started_at
      ? { label: status('running'), badge: 'badge-primary' }
      : { label: status('queued'), badge: 'badge-gray' }
    if (!r.total_count) return { label: l('无可调度账号', 'No schedulable accounts'), badge: 'badge-gray' }
    if (r.failed_count) return { label: l('已结束 · 有失败', 'Ended · failures'), badge: 'badge-warning' }
    return { label: l('已结束', 'Ended'), badge: r.completed_count ? 'badge-success' : 'badge-gray' }
  }
  const runStatus = (r: QualityRun) => {
    if (!r.id) return l('尚未监测', 'Not monitored yet')
    if (!r.finished_at) return r.started_at ? status('running') : status('queued')
    if (!r.total_count) return l('无可调度账号', 'No schedulable accounts')
    const skipped = r.done_count - r.completed_count - r.failed_count
    return l(`${r.completed_count} 产出 · ${r.failed_count} 失败 · ${skipped} 跳过`, `${r.completed_count} ready · ${r.failed_count} failed · ${skipped} skipped`)
  }
  const error = (e: unknown) =>
    typeof e === 'object' && e && 'message' in e
      ? String(e.message)
      : l('操作失败，请稍后重试。', 'Request failed. Please retry.')
  return { l, date, duration, durationMs, resultDuration, effort, schedule, status, runState, runStatus, error }
}
