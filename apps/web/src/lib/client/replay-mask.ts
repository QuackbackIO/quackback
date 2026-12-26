/**
 * Attributes a session replay needs to draw the page. None of them holds
 * anything a customer or a teammate wrote.
 */
const DRAWN = new Set([
  'class',
  'style',
  '_csstext',
  'rel',
  'type',
  'media',
  'role',
  'dir',
  'lang',
  'colspan',
  'rowspan',
  'rows',
  'cols',
  'width',
  'height',
  // SVG
  'viewbox',
  'preserveaspectratio',
  'xmlns',
  'd',
  'points',
  'transform',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fill',
  'fill-rule',
  'clip-rule',
  'opacity',
  'offset',
  'stop-color',
  'stop-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  // Values our own styles select on
  'data-align',
  'data-level',
  'data-orientation',
  'data-side',
  'data-size',
  'data-slot',
  'data-state',
  'data-theme',
  'data-tone',
  'data-variant',
])

/**
 * Empties an attribute in a session replay unless the page needs it to look
 * right. Masking the text is not enough on admin screens: labels for screen
 * readers, tooltips, picture descriptions, links and `data-*` attributes repeat
 * customers' names and addresses. An attribute nobody listed is emptied, so a
 * new one is hidden until somebody decides otherwise. It stays on the element,
 * so a style that only asks whether it is there still applies.
 */
export function maskReplayAttribute(name: string, value: string, element?: Element): string {
  if (value === 'true' || value === 'false') return value
  const key = name.toLowerCase()
  if (DRAWN.has(key)) return value
  // The recorder's own sizes and scroll positions, not its copies of pictures.
  if (key.startsWith('rr_') && key !== 'rr_dataurl' && key !== 'rr_src') return value
  if (key === 'href' && isStyleSheet(element)) return value
  return ''
}

const FIELDS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION'])

/**
 * The mask for this operator's settings. With inputs shown, what a field holds
 * is left to the recorder, which still hides password fields. A `value` on
 * anything else, such as a button, is not something typed.
 */
export function replayAttributeMask({ inputs }: { inputs: boolean }): typeof maskReplayAttribute {
  if (inputs) return maskReplayAttribute
  return (name, value, element) =>
    name === 'value' && element && FIELDS.has(element.tagName)
      ? value
      : maskReplayAttribute(name, value, element)
}

function isStyleSheet(element: Element | undefined): boolean {
  return (
    element?.tagName === 'LINK' &&
    (element.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')
  )
}
