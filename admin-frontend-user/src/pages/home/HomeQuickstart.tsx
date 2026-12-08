import { ArrowUpRight, Info } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { Card } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Translate } from '@/i18n'
import { HomeCopyButton } from './HomeCopyButton'
import styles from '../HomePage.module.scss'

function quickstartSamples(apiBase: string) {
  const endpoint = JSON.stringify(apiBase)
  const curlUrl = `'${apiBase.replaceAll("'", "'\"'\"'")}/chat/completions'`
  return [
    { id: 'curl', name: 'cURL', code: `curl ${curlUrl} \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "YOUR_MODEL_ID",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'` },
    { id: 'python', name: 'Python', code: `# pip install openai
import os
from openai import OpenAI

client = OpenAI(api_key=os.environ["API_KEY"],
                base_url=${endpoint})
response = client.chat.completions.create(
    model="YOUR_MODEL_ID",
    messages=[{"role": "user", "content": "Hello!"}])
print(response.choices[0].message.content)` },
    { id: 'node', name: 'Node.js', code: `// npm install openai
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.API_KEY,
  baseURL: ${endpoint}
});
const response = await client.chat.completions.create({
  model: "YOUR_MODEL_ID",
  messages: [{ role: "user", content: "Hello!" }]
});
console.log(response.choices[0].message.content);` },
  ] as const
}

const exampleTokens = /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|(?:^# |^\/\/ )[^\n]*|\b(?:import|from|const|await|curl|print)\b|-[Hd]\b)/gm

function CodeSnippet({ code }: { code: string }) {
  return <code>{code.split(exampleTokens).map((part, index) => {
    if (index % 2 === 0) return part
    const tone = part.startsWith('#') || part.startsWith('//') ? styles.tokenComment : /^['"]/.test(part) ? styles.tokenString : styles.tokenKeyword
    return <span key={index} className={tone}>{part}</span>
  })}</code>
}

function ExampleCode({ apiBase, text }: { apiBase: string; text: Translate }) {
  const [language, setLanguage] = useState('curl')
  const samples = quickstartSamples(apiBase)
  const active = samples.find(({ id }) => id === language) ?? samples[0]

  return (
    <Card className={styles.codeWindow}>
      <Tabs value={language} onValueChange={setLanguage}>
        <TabsList density="compact" aria-label={text('home.codeLanguages')} actions={
          <HomeCopyButton className={styles.codeCopy} value={active.code} label={text('home.copyExample')} success={text('home.copiedExample')} error={text('home.copyExampleFailed')} />
        }>
          {samples.map(({ id, name }) => <TabsTrigger key={id} value={id}>{name}</TabsTrigger>)}
        </TabsList>
        {samples.map(({ id, name, code }) => <TabsContent key={id} value={id} className={styles.codeBody}>
          <pre tabIndex={0} aria-label={text('home.codeExample', { language: name })}><CodeSnippet code={code} /></pre>
        </TabsContent>)}
      </Tabs>
      <p className={styles.codeNote}><Info aria-hidden="true" />{text('home.codeNote')}</p>
    </Card>
  )
}

export function HomeQuickstart({ apiBase, text }: { apiBase: string; text: Translate }) {
  return (
    <section id="quickstart" className={`${styles.wrap} ${styles.section} ${styles.quickstart}`} aria-labelledby="quickstart-title">
      <div className={styles.sectionHeading}>
        <h2 id="quickstart-title">{text('home.navQuickstart')}</h2>
        <p>{text('home.quickstartLede')}</p>
      </div>
      <div className={styles.quickstartGrid}>
        <ol className={styles.steps} role="list">
          <li><span aria-hidden="true">01</span><div>
            <h3>{text('home.quickstartGetKey')}</h3>
            <p>{text('home.quickstartSignIn')}</p>
            <Link to="/keys">{text('home.quickstartManageKeys')}<ArrowUpRight aria-hidden="true" /></Link>
          </div></li>
          <li><span aria-hidden="true">02</span><div><h3>{text('home.quickstartConfigure')}</h3><p>{text('home.quickstartConfigureDescription')}</p></div></li>
          <li><span aria-hidden="true">03</span><div><h3>{text('home.quickstartRequest')}</h3><p>{text('home.quickstartRequestDescription')}</p></div></li>
        </ol>
        <ExampleCode apiBase={apiBase} text={text} />
      </div>
    </section>
  )
}
