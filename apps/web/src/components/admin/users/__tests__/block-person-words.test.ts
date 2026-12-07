import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'

/** Each catalogue, keyed by locale. */
const catalogues = import.meta.glob<Record<string, string>>('../../../../locales/*.json', {
  eager: true,
  import: 'default',
})

function catalogue(locale: string): Record<string, string> {
  const found = catalogues[`../../../../locales/${locale}.json`]
  if (!found) throw new Error(`no catalogue for ${locale}`)
  return found
}

describe('the Block confirmation words', () => {
  it.each(SUPPORTED_LOCALES)(
    '%s: the people pages and the inbox describe blocking with the same sentence',
    (locale) => {
      const words = catalogue(locale)
      expect(words['admin.people.blockPerson.description']).toBeTruthy()
      expect(words['admin.people.blockPerson.description']).toBe(
        words['admin.inbox.agentConversationThread.blockDescription']
      )
    }
  )
})
