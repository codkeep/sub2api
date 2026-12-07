import assert from 'node:assert/strict'
import test from 'node:test'
import { groupTone, groupsByUniqueName } from '../src/lib/group-appearance.ts'

test('group colors follow the legacy platform and subscription palette', () => {
  const palette = {
    anthropic: ['amber', 'orange'], openai: ['green', 'emerald'], gemini: ['sky', 'blue'],
    antigravity: ['fuchsia', 'purple'], grok: ['zinc', 'zinc-subscription'], kimi: ['pink', 'pink'],
    zhipu: ['indigo', 'indigo'], deepseek: ['teal', 'teal'], minimax: ['rose', 'rose'], composite: ['cyan', 'cyan'],
  }
  for (const [platform, [standard, subscription]] of Object.entries(palette)) {
    assert.equal(groupTone({ platform, subscription_type: 'standard' }), standard)
    assert.equal(groupTone({ platform, subscription_type: 'subscription' }), subscription)
  }
  assert.equal(groupTone({ platform: ' OpenAI ' }), 'green')
  assert.equal(groupTone({ platform: 'other' }), 'emerald')
  assert.equal(groupTone({ platform: 'other', subscription_type: 'subscription' }), 'violet')
})

test('missing group metadata and ambiguous historical names stay neutral', () => {
  const groups = [
    { name: 'OpenAI Standard', platform: 'openai' },
    { name: 'Same Name', platform: 'anthropic' },
    { name: 'Same Name', platform: 'gemini' },
  ]
  const byName = groupsByUniqueName(groups)
  assert.equal(groupTone(byName.get('OpenAI Standard')), 'green')
  assert.equal(groupTone(byName.get('Same Name')), 'neutral')
  assert.equal(groupTone(byName.get('Gemini Subscription')), 'neutral')
  assert.equal(groupTone({ subscription_type: 'subscription' }), 'neutral')
})
