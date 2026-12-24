import { describe, expect, it } from 'vitest'
import { launcherLabels, panelTitle } from '../src/core/labels'
import { WIDGET_LOCALES } from '../src/types'

describe('labels for a locale', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'reads %s as an unknown language',
    (locale) => {
      expect(launcherLabels(locale).open).toBe('Open help')
      expect(panelTitle(locale)).toBe('Help')
    }
  )

  it('reads an underscore tag like a hyphen one', () => {
    expect(launcherLabels('pt_BR').open).toBe('Abrir ajuda')
    expect(launcherLabels('zh_TW').open).toBe('開啟說明')
  })

  it.each(['nb', 'nb-NO', 'no', 'no-NO'])('gives %s the Norwegian names', (locale) => {
    expect(panelTitle(locale)).toBe('Hjelp')
    expect(launcherLabels(locale).open).toBe('Åpne hjelp')
  })

  it.each(['id', 'id-ID', 'in', 'in-ID'])('gives %s the Indonesian names', (locale) => {
    expect(panelTitle(locale)).toBe('Bantuan')
    expect(launcherLabels(locale).open).toBe('Buka bantuan')
  })

  it.each(['zh-Hant', 'zh-HK', 'zh-MO', 'zh-Hant-HK', 'zh-hant-tw', 'zh_HK'])(
    'gives %s the traditional Chinese names',
    (locale) => {
      expect(launcherLabels(locale).open).toBe('開啟說明')
      expect(panelTitle(locale)).toBe('說明')
    }
  )

  it.each(['zh', 'zh-CN', 'zh-Hans', 'zh-SG'])(
    'gives %s the simplified Chinese names',
    (locale) => {
      expect(launcherLabels(locale).open).toBe('打开帮助')
    }
  )

  it.each(WIDGET_LOCALES.filter((locale) => locale !== 'en'))(
    'names the panel and the launcher in %s, not in English',
    (locale) => {
      const english = launcherLabels('en')
      const labels = launcherLabels(locale)
      expect(panelTitle(locale)).not.toBe(panelTitle('en'))
      expect(labels.open).not.toBe(english.open)
      expect(labels.close).not.toBe(english.close)
      expect(labels.unread('Help', 2)).not.toBe(english.unread('Help', 2))
      expect(labels.updates('Help')).not.toBe(english.updates('Help'))
    }
  )
})
