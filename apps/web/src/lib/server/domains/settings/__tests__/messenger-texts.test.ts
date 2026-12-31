/** The messenger's texts follow the default language. */
import { describe, expect, it } from 'vitest'
import { messengerTextsForDefaultLanguage as move } from '../messenger-texts'
import type { WidgetConfig } from '../settings.types'

const config = (
  messenger: Partial<WidgetConfig['messenger']>,
  translations?: WidgetConfig['translations']
): WidgetConfig => ({ enabled: true, messenger: { enabled: true, ...messenger }, translations })

const texts = ({ messenger, translations }: WidgetConfig) => ({
  welcome: messenger?.welcomeMessage,
  offline: messenger?.offlineMessage,
  translations,
})

describe('messengerTextsForDefaultLanguage', () => {
  it('swaps each text with its version in the new language, and back', () => {
    const before = config(
      { welcomeMessage: 'Hi', offlineMessage: 'Away' },
      { de: { welcomeMessage: 'Hallo', offlineMessage: 'Weg' }, fr: { welcomeMessage: 'Salut' } }
    )
    const there = move(before, 'en', 'de')
    expect(texts(there)).toEqual({
      welcome: 'Hallo',
      offline: 'Weg',
      translations: {
        en: { welcomeMessage: 'Hi', offlineMessage: 'Away' },
        fr: { welcomeMessage: 'Salut' },
      },
    })
    expect(texts(move(there, 'de', 'en'))).toEqual(texts(before))
  })

  it('keeps a text with no version in the new language, and its copy in the old one', () => {
    const before = config(
      { welcomeMessage: 'Hi', offlineMessage: 'Away' },
      { de: { offlineMessage: 'Weg' } }
    )
    const there = move(before, 'en', 'de')
    expect(texts(there)).toEqual({
      welcome: 'Hi',
      offline: 'Weg',
      translations: { en: { welcomeMessage: 'Hi', offlineMessage: 'Away' } },
    })
    expect(texts(move(there, 'de', 'en'))).toEqual(texts(before))
  })

  it('keeps what was written since in the language it was written in', () => {
    const there = move(config({ welcomeMessage: 'Hi' }), 'en', 'de')
    there.messenger!.welcomeMessage = 'Hallo'
    expect(texts(move(there, 'de', 'en'))).toEqual({
      welcome: 'Hi',
      offline: undefined,
      translations: { de: { welcomeMessage: 'Hallo' } },
    })
  })

  it('has nothing to keep of a blank text', () => {
    const there = move(config({}, { de: { welcomeMessage: 'Hallo' } }), 'en', 'de')
    expect(texts(there)).toEqual({ welcome: 'Hallo', offline: undefined, translations: {} })
  })
})
