import { describe, it, expect } from 'vitest'
import { KEYWORD_MAX_TERMS, keywordSearch, keywordTerms } from '../keyword-search'

describe('keywordTerms', () => {
  it('splits a question into its lowercased words, without common or short ones', () => {
    expect(keywordTerms('How do I reset my Router password?')).toEqual([
      'reset',
      'router',
      'password',
    ])
  })

  it('splits on every character that is not a letter or digit', () => {
    expect(keywordTerms(`router&power|reset!:'"()<->*%_\\lamp`)).toEqual([
      'router',
      'power',
      'reset',
      'lamp',
    ])
  })

  it('deduplicates words', () => {
    expect(keywordTerms('Router router ROUTER lamp')).toEqual(['router', 'lamp'])
  })

  it('keeps letters from any script, and two-letter words outside ASCII', () => {
    expect(keywordTerms('Wie setze ich das Passwort zurück?')).toEqual([
      'setze',
      'passwort',
      'zurück',
    ])
    expect(keywordTerms('비번 변경')).toEqual(['비번', '변경'])
  })

  it('keeps a word with combining marks whole, and composes decomposed accents', () => {
    expect(keywordTerms('पासवर्ड रीसेट')).toEqual(['पासवर्ड', 'रीसेट'])
    expect(keywordTerms('café menu')).toEqual(['café', 'menu'])
  })

  it('keeps English words that are common words in another language', () => {
    expect(keywordTerms('delete a comment, pour die van mit')).toEqual([
      'delete',
      'comment',
      'pour',
      'die',
      'van',
      'mit',
    ])
  })

  it('keeps the common words when they are all the question has', () => {
    expect(keywordTerms('is it on')).toEqual(['is', 'it', 'on'])
  })

  it('has no words for a question of only punctuation', () => {
    expect(keywordTerms(`%_&|!:'"()`)).toEqual([])
    expect(keywordSearch(`%_&|!:'"()`)).toBeNull()
  })

  it('caps the number of words searched', () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`)
    expect(keywordTerms(words.join(' '))).toEqual(words.slice(0, KEYWORD_MAX_TERMS))
  })
})
