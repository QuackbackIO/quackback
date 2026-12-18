import { describe, it, expect } from 'vitest'
import {
  chooseContentVersion,
  detectedLanguageVariant,
  primaryLanguageSubtag,
  readsAsPageLanguage,
  sameLanguage,
} from '../content-language'

describe('primaryLanguageSubtag / sameLanguage', () => {
  it('lowercases the primary subtag', () => {
    expect(primaryLanguageSubtag('FR')).toBe('fr')
    expect(primaryLanguageSubtag('pt-BR')).toBe('pt')
    expect(primaryLanguageSubtag(null)).toBeNull()
    expect(primaryLanguageSubtag('')).toBeNull()
  })

  it('treats variants as one language, and unknowns as never the same', () => {
    expect(sameLanguage('pt-BR', 'pt')).toBe(true)
    expect(sameLanguage('en', 'fr')).toBe(false)
    expect(sameLanguage(null, null)).toBe(false)
  })
})

describe('readsAsPageLanguage', () => {
  it('matches equal tags in any case', () => {
    expect(readsAsPageLanguage('de', 'de')).toBe(true)
    expect(readsAsPageLanguage('zh-cn', 'zh-CN')).toBe(true)
  })

  it('keeps two regional variants apart', () => {
    expect(readsAsPageLanguage('zh-CN', 'zh-TW')).toBe(false)
  })

  it('lets a bare tag match any variant of its language', () => {
    expect(readsAsPageLanguage('pt', 'pt-BR')).toBe(true)
    expect(readsAsPageLanguage('pt-BR', 'pt')).toBe(true)
    expect(readsAsPageLanguage('pt', 'es')).toBe(false)
  })

  it('never matches an unknown language', () => {
    expect(readsAsPageLanguage(null, 'en')).toBe(false)
    expect(readsAsPageLanguage('en', undefined)).toBe(false)
  })
})

describe('chooseContentVersion', () => {
  const own = { locale: 'en', text: 'Hello' }
  const de = { locale: 'de', text: 'Hallo' }
  const zhTw = { locale: 'zh-TW', text: '你好' }

  it('shows the own text when it is in the page language', () => {
    expect(chooseContentVersion(own, [de], 'en')).toEqual({
      version: own,
      locale: 'en',
      fellBack: false,
      translated: false,
    })
  })

  it('shows the translation into the page language', () => {
    expect(chooseContentVersion(own, [de], 'de')).toEqual({
      version: de,
      locale: 'de',
      fellBack: false,
      translated: true,
    })
  })

  it('falls back to the own text, marked, when there is no translation', () => {
    expect(chooseContentVersion(own, [de], 'fr')).toEqual({
      version: own,
      locale: 'en',
      fellBack: true,
      translated: false,
    })
  })

  it('never serves one Chinese script for the other', () => {
    expect(chooseContentVersion(own, [zhTw], 'zh-CN').fellBack).toBe(true)
    expect(chooseContentVersion(own, [zhTw], 'zh-TW').version).toBe(zhTw)
  })

  it('prefers an exact match over a bare-tag match', () => {
    const pt = { locale: 'pt', text: 'Olá' }
    const ptBr = { locale: 'pt-BR', text: 'Oi' }
    expect(chooseContentVersion(own, [pt, ptBr], 'pt-BR').version).toBe(ptBr)
    expect(chooseContentVersion(own, [pt], 'pt-BR').version).toBe(pt)
  })
})

describe('detectedLanguageVariant', () => {
  it('takes the first known variant of a bare detected language', () => {
    expect(detectedLanguageVariant('zh', [null, 'zh-tw', 'zh-cn'])).toBe('zh-tw')
    expect(detectedLanguageVariant('pt', ['en', 'pt-br'])).toBe('pt-br')
  })

  it('keeps the detected tag when nothing known is of its language, or it names a variant', () => {
    expect(detectedLanguageVariant('zh', ['fr', null])).toBe('zh')
    expect(detectedLanguageVariant('zh-cn', ['zh-tw'])).toBe('zh-cn')
  })
})
