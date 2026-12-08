import type { MessageKey } from '@/i18n'
import styles from '../HomePage.module.scss'

export const modelFamilies = [
  { id: 'claude', name: 'Claude', description: 'home.claudeDescription' },
  { id: 'gpt', name: 'GPT', description: 'home.gptDescription' },
  { id: 'gemini', name: 'Gemini', description: 'home.geminiDescription' },
  { id: 'antigravity', name: 'Antigravity', description: 'home.antigravityDescription' },
] as const satisfies readonly { id: string; name: string; description: MessageKey }[]

type Family = (typeof modelFamilies)[number]['id']

export function ModelMark({ family }: { family: Family }) {
  return <svg viewBox="0 0 32 32" aria-hidden="true" className={styles.modelMark} data-family={family}>
    {family === 'claude' && <path d="M16 3v9m0 8v9M3 16h9m8 0h9M6.8 6.8l6.3 6.3m5.8 5.8 6.3 6.3M6.8 25.2l6.3-6.3m5.8-5.8 6.3-6.3M11 4l3.4 8.5m3.2 7L21 28M4 21l8.5-3.4m7-3.2L28 11M4 11l8.5 3.4m7 3.2L28 21M11 28l3.4-8.5m3.2-7L21 4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />}
    {family === 'gpt' && <path d="M16 8c-4-6-12-2-12 4 0 3 1 5 4 6m1-6c-7 0-8 9-3 12 2 2 5 2 7 1m-1-8c-3 6 4 12 9 9 3-1 4-4 4-7m-8 1c4 6 12 2 12-4 0-3-1-5-4-6m-1 6c7 0 8-9 3-12-2-2-5-2-7-1m1 8c3-6-4-12-9-9-3 1-4 4-4 7M16 9l6 3v7l-6 4-6-4v-7l6-3Z" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />}
    {family === 'gemini' && <path d="M16 2c1 9 5 13 14 14-9 1-13 5-14 14C15 21 11 17 2 16c9-1 13-5 14-14Z" fill="currentColor" />}
    {family === 'antigravity' && <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 26 10-22 10 22M10 20h12" strokeWidth="2.5" /><path d="M4 28c6-3 18-3 24 0" strokeWidth="1.3" opacity=".55" />
    </g>}
  </svg>
}
