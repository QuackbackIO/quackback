import { describe, expect, it } from 'vitest'
import { messageShape } from '../tooling/checks'
import { CATALOGUES } from './catalogues'

const en = CATALOGUES.en

describe('ICU message syntax', () => {
  // react-intl renders a message that does not parse as its raw text, braces
  // and all, or as the English when the English parses.
  it.each(Object.keys(CATALOGUES))('%s has only messages that parse', (locale) => {
    const broken = Object.entries(CATALOGUES[locale]).flatMap(([key, message]) => {
      try {
        messageShape(message)
        return []
      } catch (cause) {
        return [`${key}: ${(cause as Error).message}`]
      }
    })
    expect(broken, `${locale}.json has ${broken.length} message(s) that do not parse`).toEqual([])
  })

  // A rich text tag (<b>, <link>) the English has and a translation drops
  // loses its formatting or link; one it invents throws when it renders.
  it.each(Object.keys(CATALOGUES).filter((l) => l !== 'en'))(
    '%s keeps the rich text tags of en.json',
    (locale) => {
      const differ = Object.entries(CATALOGUES[locale]).flatMap(([key, message]) => {
        if (!(key in en)) return []
        try {
          const want = [...messageShape(en[key]).tags].sort().join(',')
          const got = [...messageShape(message).tags].sort().join(',')
          return want === got ? [] : [`${key}: <${want}> in English, <${got}> here`]
        } catch {
          return []
        }
      })
      expect(differ, `${locale}.json has ${differ.length} tag mismatch(es)`).toEqual([])
    }
  )
})
