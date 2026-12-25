/** Browser translators replace the original text node with nested elements. */
export function translateLabel(element: HTMLElement, translated: string) {
  const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
  if (!text?.parentNode) throw new Error('Expected a text label')
  const outer = document.createElement('font')
  outer.appendChild(document.createElement('font')).textContent = translated
  text.parentNode.replaceChild(outer, text)
}
