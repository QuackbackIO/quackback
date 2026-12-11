import { describe, expect, it } from 'vitest'
import { glossarySchema } from '../language-settings-view'
import { glossaryTerms, storedGlossary } from '../glossary'

describe('the glossary', () => {
  const stored = {
    protectedTerms: ['Acme'],
    fixedTranslations: {
      de: [{ term: 'Board', translation: 'Forum' }],
      fr: [{ term: 'Board', translation: 'Tableau' }],
    },
  }
  const terms = [
    { term: 'Acme', translations: {} },
    { term: 'Board', translations: { de: 'Forum', fr: 'Tableau' } },
  ]

  it('is one entry per term, and stores back as it was', () => {
    expect(glossaryTerms(stored)).toEqual(terms)
    expect(storedGlossary(terms)).toEqual(stored)
  })

  it('reads a term stored twice as its fixed translation', () => {
    expect(
      glossaryTerms({
        protectedTerms: ['board', 'BOARD'],
        fixedTranslations: { de: [{ term: 'Board', translation: 'Forum' }] },
      })
    ).toEqual([{ term: 'board', translations: { de: 'Forum' } }])
  })

  it('leaves out blank words and the spaces around the others, so it can be saved again', () => {
    const read = glossaryTerms({
      protectedTerms: ['  ', ' Acme ', 'Acme'],
      fixedTranslations: {
        de: [
          { term: ' ', translation: 'Leer' },
          { term: 'Board', translation: ' ' },
        ],
      },
    })
    expect(read).toEqual([{ term: 'Acme', translations: {} }])
    expect(glossarySchema.safeParse(read).success).toBe(true)
  })

  it('leaves out a language the product does not have', () => {
    expect(
      glossaryTerms({
        protectedTerms: [],
        fixedTranslations: { xx: [{ term: 'Board', translation: 'B' }] },
      })
    ).toEqual([])
  })
})
