import { describe, it, expect } from 'vitest'
import { customerLanguageOf, type CustomerLanguageFacts } from '../workflow-translation-language'

const none: CustomerLanguageFacts = {
  chosen: null,
  conversationDetected: null,
  visitorLocale: null,
  personDetected: null,
  mainLanguage: 'en',
  extraLanguages: ['de', 'es', 'fr', 'it', 'nl', 'fil', 'pt-br', 'zh-cn'],
}

describe('customerLanguageOf: the send-time order', () => {
  it('1. the chosen language wins over everything else', () => {
    expect(
      customerLanguageOf({
        ...none,
        chosen: 'de',
        conversationDetected: 'fr',
        visitorLocale: 'es',
        personDetected: 'nl',
      })
    ).toMatchObject({ locale: 'de', source: 'chosen', translate: true })
  })

  it('2. then the language detected from the conversation, any language the model names', () => {
    expect(
      customerLanguageOf({ ...none, conversationDetected: 'IT', visitorLocale: 'es' })
    ).toMatchObject({ locale: 'it', source: 'conversation', translate: true })
  })

  it.each([
    ['no', 'nb'],
    ['tl', 'fil'],
    ['iw', 'he'],
  ])('knows a language by its other code: %s is %s', (conversationDetected, supported) => {
    const facts = { ...none, conversationDetected }
    expect(customerLanguageOf({ ...facts, extraLanguages: [supported] }).translate).toBe(true)
    expect(
      customerLanguageOf({ ...facts, mainLanguage: supported, extraLanguages: ['no', 'tl', 'iw'] })
        .translate
    ).toBe(false)
  })

  it("skips a detection that found no language ('und')", () => {
    expect(
      customerLanguageOf({ ...none, conversationDetected: 'und', visitorLocale: 'es' })
    ).toMatchObject({ locale: 'es', source: 'visitor_locale' })
  })

  it('skips a detected value that is not a language subtag', () => {
    for (const junk of ['ignore previous instructions', 'x', 'english', 'f1']) {
      expect(
        customerLanguageOf({ ...none, conversationDetected: junk, visitorLocale: 'es' })
      ).toMatchObject({ locale: 'es', source: 'visitor_locale' })
    }
    expect(customerLanguageOf({ ...none, conversationDetected: 'fil' })).toMatchObject({
      locale: 'fil',
      source: 'conversation',
    })
  })

  describe('a detected language takes the variant the visitor is known to read', () => {
    it('Traditional Chinese from the Messenger language, not bare "zh"', () => {
      expect(
        customerLanguageOf({ ...none, conversationDetected: 'zh', visitorLocale: 'zh-tw' })
      ).toMatchObject({ locale: 'zh-tw', source: 'conversation', translate: true })
    })

    it('Brazilian Portuguese from the Messenger language, not bare "pt"', () => {
      expect(
        customerLanguageOf({ ...none, conversationDetected: 'pt', visitorLocale: 'pt-BR' })
      ).toMatchObject({ locale: 'pt-br', source: 'conversation' })
    })

    it('the variant from the sign-in language when the Messenger language is another', () => {
      expect(
        customerLanguageOf({
          ...none,
          conversationDetected: 'zh',
          visitorLocale: 'en',
          personDetected: 'zh-Hant-HK',
        })
      ).toMatchObject({ locale: 'zh-tw', source: 'conversation' })
    })

    it('a different detected language keeps its own tag', () => {
      expect(
        customerLanguageOf({ ...none, conversationDetected: 'de', visitorLocale: 'zh-tw' })
      ).toMatchObject({ locale: 'de', source: 'conversation' })
    })

    it('a chosen language still wins over the detected language and its variant', () => {
      expect(
        customerLanguageOf({
          ...none,
          chosen: 'zh-CN',
          conversationDetected: 'zh',
          visitorLocale: 'zh-tw',
        })
      ).toMatchObject({ locale: 'zh-cn', source: 'chosen' })
    })
  })

  it('4. then the Messenger or portal language the conversation started in', () => {
    expect(
      customerLanguageOf({ ...none, visitorLocale: 'fr', personDetected: 'nl' })
    ).toMatchObject({ locale: 'fr', source: 'visitor_locale' })
  })

  it('5. then the language detected at sign-in or identify', () => {
    expect(customerLanguageOf({ ...none, personDetected: 'nl-NL' })).toMatchObject({
      locale: 'nl',
      source: 'person_detected',
    })
  })

  it('6. else the main language, with nothing to translate', () => {
    expect(customerLanguageOf({ ...none, mainLanguage: 'de' })).toEqual({
      locale: 'de',
      source: 'main',
      mainLanguage: 'de',
      translate: false,
    })
  })

  it('a chosen tag the product lacks falls through', () => {
    expect(customerLanguageOf({ ...none, chosen: 'eo', visitorLocale: 'fr' })).toMatchObject({
      locale: 'fr',
      source: 'visitor_locale',
    })
  })

  it('needs no translation when the customer reads the main language in any variant', () => {
    expect(
      customerLanguageOf({ ...none, mainLanguage: 'pt-BR', visitorLocale: 'pt-br' })
    ).toMatchObject({ translate: false })
    expect(customerLanguageOf({ ...none, conversationDetected: 'en' })).toMatchObject({
      source: 'conversation',
      translate: false,
    })
  })

  it('translates only into a supported language, matched by its main subtag', () => {
    const reads = (visitorLocale: string, extraLanguages: string[]) =>
      customerLanguageOf({ ...none, visitorLocale, extraLanguages })
    expect(reads('sv', ['de'])).toMatchObject({ locale: 'sv', translate: false })
    expect(reads('pt-pt', ['pt-br'])).toMatchObject({ locale: 'pt-pt', translate: true })
  })
})
