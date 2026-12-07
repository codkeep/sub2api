import assert from 'node:assert/strict'
import test from 'node:test'
import { observeFocusModality } from '../src/lib/focus-modality.ts'

function inputFixture() {
  const attributes = new Set()
  const doc = Object.assign(new globalThis.EventTarget(), {
    documentElement: {
      toggleAttribute(key, enabled) { if (enabled) attributes.add(key); else attributes.delete(key) },
      removeAttribute(key) { attributes.delete(key) },
    },
  })
  const pointer = () => doc.dispatchEvent(new globalThis.Event('pointerdown'))
  const key = (options = {}) => doc.dispatchEvent(Object.assign(new globalThis.Event('keydown'), options))
  return { doc, pointer, key, isPointer: () => attributes.has('data-focus-pointer') }
}

test('keyboard navigation restores the keyboard focus indicator after a pointer interaction', () => {
  const { doc, pointer, key, isPointer } = inputFixture()
  const stop = observeFocusModality(doc)
  try {
    assert.equal(isPointer(), false)
    pointer()
    assert.equal(isPointer(), true)
    key({ ctrlKey: true })
    assert.equal(isPointer(), true)
    key({ key: 'Tab', shiftKey: true })
    assert.equal(isPointer(), false)
    pointer()
    key({ key: 'Escape' })
    assert.equal(isPointer(), false)
  } finally { stop() }
})

test('focus modality observation cleans up listeners and restores the default', () => {
  const { doc, pointer, isPointer } = inputFixture()
  const stop = observeFocusModality(doc)
  pointer()
  assert.equal(isPointer(), true)
  stop()
  assert.equal(isPointer(), false)
  pointer()
  assert.equal(isPointer(), false)
})
