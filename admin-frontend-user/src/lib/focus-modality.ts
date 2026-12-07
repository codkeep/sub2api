// Radix restores focus from portalled content. The browser can keep
// :focus-visible on that transition even when a pointer closed the popup.
export function observeFocusModality(doc: Document = document) {
  const root = doc.documentElement
  const controller = new AbortController()
  const attribute = 'data-focus-pointer'
  const pointer = () => { root.toggleAttribute(attribute, true) }
  const keyboard = ({ altKey, ctrlKey, metaKey }: KeyboardEvent) => {
    if (!altKey && !ctrlKey && !metaKey) root.removeAttribute(attribute)
  }
  doc.addEventListener('pointerdown', pointer, { capture: true, passive: true, signal: controller.signal })
  doc.addEventListener('keydown', keyboard, { capture: true, signal: controller.signal })
  return () => {
    controller.abort()
    root.removeAttribute(attribute)
  }
}
