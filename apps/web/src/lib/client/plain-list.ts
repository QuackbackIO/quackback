import type { IntlShape } from 'react-intl'

/**
 * Items as a plain list: "A, B, C" in English, as admin pages have always
 * listed names; each other language joins them its own way.
 */
export function plainList(intl: IntlShape, items: readonly string[]): string {
  if (intl.locale.split('-')[0]!.toLowerCase() === 'en') return items.join(', ')
  return intl.formatList(items, { type: 'conjunction' })
}
