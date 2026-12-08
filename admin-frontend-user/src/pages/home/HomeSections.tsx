import { ArrowUpRight, ChartNoAxesCombined, Route, Workflow } from 'lucide-react'
import { Link } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Translate } from '@/i18n'
import type { Channel } from '@/types'
import { ModelMark, modelFamilies } from './HomeModelMark'
import styles from '../HomePage.module.scss'

const features = [
  { icon: Route, title: 'home.featureAccess', description: 'home.featureAccessDescription' },
  { icon: Workflow, title: 'home.featureRouting', description: 'home.featureRoutingDescription' },
  { icon: ChartNoAxesCombined, title: 'home.featureUsage', description: 'home.featureUsageDescription' },
] as const

export function HomeFeatures({ text }: { text: Translate }) {
  return (
    <section id="platform" className={`${styles.wrap} ${styles.section}`} aria-labelledby="platform-title">
      <div className={styles.sectionHeading}>
        <h2 id="platform-title">{text('home.featuresTitle')}</h2>
        <p>{text('home.featuresLede')}</p>
      </div>
      <ul className={styles.featureGrid} role="list">
        {features.map(({ icon: Icon, title, description }) => (
          <li key={title}>
            <Card className={styles.featureCard}>
              <span className={styles.iconWell}><Icon aria-hidden="true" /></span>
              <div>
                <h3>{text(title)}</h3>
                <p>{text(description)}</p>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}

type HomeModelsProps = {
  text: Translate
  showPlaza: boolean
  showChannels: boolean
  showPurchase: boolean
  channels?: Channel[]
}

export function HomeModels({ text, showPlaza, showChannels, showPurchase, channels }: HomeModelsProps) {
  return (
    <section id="models" className={`${styles.wrap} ${styles.section}`} aria-labelledby="models-title">
      <div className={styles.sectionToolbar}>
        <div className={styles.sectionHeading}>
          <h2 id="models-title">{text('home.modelTitle')}</h2>
          <p>{text('home.modelAvailability')}</p>
        </div>
        {showPlaza && <Button asChild variant="secondary"><Link to="/model-plaza">{text('home.browseModelsAndPricing')}<ArrowUpRight aria-hidden="true" /></Link></Button>}
      </div>
      <Card className={styles.modelsPanel}>
        <Tabs defaultValue={modelFamilies[0].id}>
          <TabsList className={styles.modelTabs} density="compact" aria-label={text('home.modelFamilies')}>
            {modelFamilies.map(({ id, name }) => <TabsTrigger key={id} value={id} icon={<ModelMark family={id} />}>{name}</TabsTrigger>)}
          </TabsList>
          {modelFamilies.map(({ id, name, description }) => (
            <TabsContent key={id} value={id} className={styles.modelDetail}>
              <span className={styles.modelWell}><ModelMark family={id} /></span>
              <div><h3>{name}</h3><p>{text(description)}</p></div>
            </TabsContent>
          ))}
        </Tabs>
      </Card>
      {(showChannels || showPurchase) && <div className={styles.modelLinks}>
        {showChannels && <Link to="/available-channels">{text('home.viewAvailableChannels')}<ArrowUpRight aria-hidden="true" /></Link>}
        {showPurchase && <Link to="/purchase">{text('home.viewPurchaseOptions')}<ArrowUpRight aria-hidden="true" /></Link>}
      </div>}
      {Boolean(channels?.length) && <ul className={styles.channelList} aria-label={text('home.yourAvailableChannels')}>
        {channels?.map(({ name, platforms }) => <li key={name}><strong>{name}</strong><span>{platforms.map(({ platform }) => platform).join(' / ')}</span></li>)}
      </ul>}
    </section>
  )
}
