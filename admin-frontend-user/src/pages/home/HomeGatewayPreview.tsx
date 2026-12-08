import { AppWindow, ChevronRight, Layers3, Network, Terminal } from 'lucide-react'

import { Card } from '@/components/ui/card'
import type { Translate } from '@/i18n'
import { HomeCopyButton } from './HomeCopyButton'
import styles from '../HomePage.module.scss'

const requestStages = [
  { icon: AppWindow, label: 'home.previewClient' },
  { icon: Network, label: 'home.previewGateway' },
  { icon: Layers3, label: 'home.previewModel' },
] as const

export function HomeGatewayPreview({ text, apiBase }: { text: Translate; apiBase: string }) {
  return (
    <Card className={styles.preview} role="region" aria-labelledby="home-preview-title">
      <div className={styles.previewHeader}>
        <span className={styles.iconWell}><Terminal aria-hidden="true" /></span>
        <div>
          <h2 id="home-preview-title">{text('home.previewTitle')}</h2>
          <p>{text('home.previewProtocol')}</p>
        </div>
      </div>
      <dl className={styles.endpointPanel}>
        <div className={styles.endpointBase}>
          <dt>{text('home.previewApiBase')}</dt>
          <dd>
            <code>{apiBase}</code>
            <HomeCopyButton iconOnly className={styles.endpointCopy} value={apiBase} label={text('home.previewCopyBase')} success={text('home.previewCopiedBase')} error={text('home.previewCopyFailed')} />
          </dd>
        </div>
        <div>
          <dt>{text('home.previewRequest')}</dt>
          <dd className={styles.endpointRequest}><span className={styles.method}>POST</span><code>/v1/chat/completions</code></dd>
        </div>
      </dl>
      <ol className={styles.requestFlow} aria-label={text('home.previewFlow')}>
        {requestStages.map(({ icon: Icon, label }, index) => (
          <li key={label}>
            <span className={styles.flowNode} data-gateway={index === 1 || undefined}><Icon aria-hidden="true" />{text(label)}</span>
            {index < requestStages.length - 1 && <ChevronRight className={styles.flowArrow} aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </Card>
  )
}
