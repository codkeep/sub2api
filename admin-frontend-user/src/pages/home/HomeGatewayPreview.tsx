import { AppWindow, ChevronRight, Layers3, Network, Terminal } from 'lucide-react'
import { useState } from 'react'

import { Card } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Translate } from '@/i18n'
import { HomeCopyButton } from './HomeCopyButton'
import styles from '../HomePage.module.scss'

const protocols = [
  { id: 'openai', name: 'OpenAI', description: 'home.previewProtocolOpenAi', version: 'v1', path: '/chat/completions' },
  { id: 'anthropic', name: 'Anthropic', description: 'home.previewProtocolAnthropic', version: 'v1', path: '/messages' },
  { id: 'gemini', name: 'Gemini', description: 'home.previewProtocolGemini', version: 'v1beta', path: '/models/{model}:generateContent' },
] as const

const requestStages = [
  { icon: AppWindow, label: 'home.previewClient' },
  { icon: Network, label: 'home.previewGateway' },
  { icon: Layers3, label: 'home.previewModel' },
] as const

export function HomeGatewayPreview({ text, apiRoot }: { text: Translate; apiRoot: string }) {
  const [selected, setSelected] = useState<string>(protocols[0].id)
  const protocol = protocols.find(({ id }) => id === selected) ?? protocols[0]

  return (
    <Card className={styles.preview} role="region" aria-labelledby="home-preview-title">
      <div className={styles.previewHeader}>
        <span className={styles.iconWell}><Terminal aria-hidden="true" /></span>
        <div>
          <h2 id="home-preview-title">{text('home.previewTitle')}</h2>
          <p>{text(protocol.description)}</p>
        </div>
      </div>
      <Tabs value={protocol.id} onValueChange={setSelected} className={styles.previewTabs}>
        <TabsList density="compact" aria-label={text('home.previewProtocols')}>
          {protocols.map(({ id, name }) => <TabsTrigger key={id} value={id}>{name}</TabsTrigger>)}
        </TabsList>
        {protocols.map(({ id, version, path }) => {
          const apiBase = `${apiRoot}/${version}`
          const requestPath = `${new URL(apiBase).pathname}${path}`
          return (
            <TabsContent key={id} value={id}>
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
                  <dd className={styles.endpointRequest}><span className={styles.method}>POST</span><code>{requestPath}</code></dd>
                </div>
              </dl>
            </TabsContent>
          )
        })}
      </Tabs>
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
