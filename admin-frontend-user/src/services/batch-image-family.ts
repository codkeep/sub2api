import { batchImageAPI, batchTerminal, type BatchImageItem, type BatchImageJob } from './batch-image'

export type BatchFamilyItem = { job: BatchImageJob; item: BatchImageItem; recovered: boolean }
export const batchRootId = (job: BatchImageJob) => job.parent_batch_id || job.id

// The public list has no parent filter. Scope by key and creation time, and stop
// at a defined limit rather than unconditionally traversing a user's job history.
export async function loadBatchFamily(key: string, opened: BatchImageJob, signal: AbortSignal) {
  const rootId = batchRootId(opened)
  const root = await batchImageAPI.get(key, rootId, signal)
  const from = new Date(root.created_at * 1000).toISOString()
  const to = new Date(Math.max(Date.now(), root.created_at * 1000 + 1000) + 1000).toISOString()
  const found = new Map<string, BatchImageJob>()
  const seen = new Set<string>()
  let complete = false
  for (let cursor = 0; cursor < 1500; cursor += 100) {
    const page = await batchImageAPI.list(key, { from, to }, 100, cursor, signal)
    let shifted = false
    for (const job of page.data) {
      if (seen.has(job.id)) shifted = true
      seen.add(job.id)
      if (job.parent_batch_id === root.id) found.set(job.id, job)
    }
    if (shifted) break
    if (!page.has_more) { complete = true; break }
  }
  if (opened.parent_batch_id && !found.has(opened.id)) complete = false

  const children = [...found.values()].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))
  if (children.length > 39) complete = false
  const jobs = [root, ...children.slice(0, 39)]
  const rows: BatchFamilyItem[] = []
  const rootItems = new Map<string, BatchImageItem>()
  const recovered = new Set<string>()
  const latestFailed = new Map<string, BatchImageItem>()
  const linkOriginal = (id: string) => rootItems.has(id) ? id : id.replace(/(?:_retry_[a-z0-9]+)+$/i, '')
  for (const job of jobs) {
    const result = await batchImageAPI.items(key, job.id, '', 500, 0, signal)
    if (result.has_more || result.data.length !== job.item_count) complete = false
    for (const item of result.data) {
      rows.push({ job, item, recovered: false })
      if (job.id === root.id) rootItems.set(item.custom_id, item)
      else {
        const originalId = linkOriginal(item.custom_id)
        if (!rootItems.has(originalId)) continue
        if (item.status === 'succeeded') recovered.add(originalId)
        if (item.status === 'failed' && !latestFailed.has(originalId)) latestFailed.set(originalId, item)
      }
    }
  }
  for (const row of rows) row.recovered = row.job.id === root.id && row.item.status === 'failed' && recovered.has(row.item.custom_id)
  const pending = jobs.some(({ status }) => !batchTerminal.has(status))
  const retryPrompts = complete && !pending ? [...rootItems.values()]
    .filter((item) => item.status === 'failed' && !recovered.has(item.custom_id))
    .map((item) => ({ customId: item.custom_id, prompt: latestFailed.get(item.custom_id)?.prompt_preview || item.prompt_preview || '' })) : []
  return { root, jobs, rows, complete, pending, retryPrompts, recovered: rows.filter((row) => row.recovered).length }
}
