import type { ReactNode } from 'react'
import { BookOpen, Copy, Download } from 'lucide-react'
import { toast } from 'sonner'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { saveBatchDownload } from '@/services/batch-image'
import { buildGatewayUrl } from '@/services/request'
import { GATEWAY_API_KEY_ENV, GATEWAY_PROVIDER_ID } from './cc-switch'

const quote = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`

export default function BatchApiGuide({ embedded = false, actions }: { embedded?: boolean; actions?: ReactNode }) {
  const { text } = usePortalPreferences()
  // Export a usable endpoint even when the gateway uses a relative, same-origin URL.
  const endpoint = new URL(buildGatewayUrl('/v1/images/batches'), window.location.origin).href
  const title = text('batchImage.guide.handBatchImageJobsToYour')
  const intro = text('batchImage.guide.gatherFullPromptsFromTheConversation', { keyEnv: GATEWAY_API_KEY_ENV })
  const sections = [
    { title: text('batchImage.guide.prepareTheJobAndPickA'), lines: [
      text('batchImage.guide.useTheUserSContextTo'),
      text('batchImage.guide.eachItemSOutputCountDefaults'),
    ] },
    { title: text('batchImage.guide.attachReferencesToIndividualPrompts'), lines: [
      text('batchImage.guide.putReferencesOnTheRelevantItem'),
      text('batchImage.guide.flashImageAcceptsUpTo3'),
    ] },
    { title: text('batchImage.guide.submitSafelyAndKeepAResume'), lines: [
      text('batchImage.guide.saveTheRequestFileAndIts'),
      text('batchImage.guide.suggestedFieldsForBatchImageResume'),
    ] },
    { title: text('batchImage.guide.pollDownloadAndRetryFailures'), lines: [
      text('batchImage.guide.waitAround2030SecondsBefore'),
      text('batchImage.guide.pageThroughItemsAndDownloadSuccessful'),
    ] },
  ]
  const payload = JSON.stringify({ model: 'MODEL_ID_FROM_MODELS', task_name: 'example', image_size: '1K', response_mime_type: 'image/png', items: [{ custom_id: 'img_001', prompt: 'A quiet lakeside at sunrise', output_count: 1 }] }, null, 2)
  const auth = `-H "Authorization: Bearer $${GATEWAY_API_KEY_ENV}"`
  const example = [
    `BATCH_URL=${quote(endpoint)}`,
    `curl -fsS ${auth} "$BATCH_URL/models"`,
    'curl -fsS "$BATCH_URL" \\',
    `  ${auth} \\`,
    "  -H 'Content-Type: application/json' \\",
    '  -H "Idempotency-Key: $BATCH_SUBMISSION_ID" \\',
    '  --data-binary @batch-image-request.json',
    `curl -fsS ${auth} "$BATCH_URL/$BATCH_ID"`,
    `curl -fsS ${auth} "$BATCH_URL/$BATCH_ID/items?limit=100&cursor=0"`,
    `curl -fsS ${auth} "$BATCH_URL/$BATCH_ID/download" -o batch-images.zip`,
  ].join('\n')
  const cancellation = `POST ${endpoint}/{id}/cancel`
  const sampleLabel = text('batchImage.guide.exampleReplaceTheModelIdSave')
  const markdown = [`# ${title}`, intro, ...sections.map((step) => `## ${step.title}\n\n${step.lines.join('\n\n')}`), `## ${sampleLabel}`, '```json\n' + payload + '\n```', '```sh\n' + example + '\n```', `\`${cancellation}\``].join('\n\n') + '\n'
  const copyGuide = async () => {
    try { await navigator.clipboard.writeText(markdown); toast.success(text('batchImage.guide.guideCopied')) }
    catch { toast.error(text('batchImage.guide.clipboardUnavailableDownloadTheGuideInstead')) }
  }
  return <section className={embedded ? 'space-y-5' : 'portal-panel-surface space-y-5 rounded-xl p-4 sm:p-6'} aria-labelledby="batch-guide-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3"><BookOpen className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><div><h2 id="batch-guide-title" className="text-base font-semibold tracking-tight">{title}</h2><p className="mt-1 max-w-2xl text-sm text-muted-foreground">{intro}</p></div></div>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void copyGuide()}><Copy aria-hidden="true" />{text('batchImage.guide.copyGuide')}</Button><Button size="sm" variant="ghost" onClick={() => saveBatchDownload(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), `${GATEWAY_PROVIDER_ID}-batch-images.md`)}><Download aria-hidden="true" />{text('batchImage.guide.downloadMarkdown')}</Button>{actions}</div>
    </div>
    <ol className="divide-y rounded-lg border bg-background/50">
      {sections.map((step, i) => <li key={step.title} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-2 p-3 sm:gap-3 sm:p-4"><span className="flex size-6 items-center justify-center rounded-full bg-secondary text-xs font-medium tabular-nums text-muted-foreground" aria-hidden="true">{i + 1}</span><div className="min-w-0 space-y-2"><h3 className="text-sm font-semibold">{step.title}</h3>{step.lines.map((line) => <p key={line} className="break-words text-sm leading-relaxed text-muted-foreground">{line}</p>)}</div></li>)}
    </ol>
    <details className="rounded-lg border bg-background/50 p-3 sm:p-4"><summary className="cursor-pointer text-sm font-medium">{text('batchImage.guide.expandJsonAndCurlExamples')}</summary><p className="my-3 text-sm text-muted-foreground">{sampleLabel}</p>{[payload, example, cancellation].map((snippet) => <pre key={snippet} className="mt-2 overflow-x-auto rounded-md border bg-background p-3 text-xs leading-relaxed"><code>{snippet}</code></pre>)}</details>
  </section>
}
