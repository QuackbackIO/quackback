/**
 * The Customise editor's sentences in the teammate's language: what a change
 * did, the chat's fixed replies, why Import read nothing and why a font file
 * was refused. Each is worded on the page from values the draft or the server
 * sends, so the German catalogue words it in German.
 */
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { draftFromLoaded, type LoadedPortal } from '../portal-draft'
import { applyDraftPatch } from '../ask-draft'
import { summariseChange } from '../change-summary'
import { askReplyText } from '../ask-dock'
import { importRefusalText } from '../import-section'
import { fontUploadRefusal } from '../font-upload'

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })

function draft() {
  const loaded: LoadedPortal = {
    theme: {
      themeMode: 'light',
      light: { primary: '#15803d', background: '#ffffff', foreground: '#0a0a0a', radius: '0.5rem' },
      dark: { primary: '#15803d', background: '#0a0a0a', foreground: '#fafafa', radius: '0.5rem' },
    },
    customCss: '',
    portal: { nav: { items: [{ id: 'feedback', type: 'feedback' }] } } as LoadedPortal['portal'],
    helpCenter: null,
    name: 'Acme',
  }
  return draftFromLoaded(loaded)
}

describe('the Customise words in German', () => {
  it('says what a change did', () => {
    const before = draft()
    const after = applyDraftPatch(before, { themeMode: 'dark', cardStyle: 'shadow' })
    const lines = summariseChange(german, before, after).lines.map((line) => line.text)
    expect(lines).toContain('Das Portal ist jetzt nur dunkel')
    expect(lines).toContain('Karten haben jetzt einen Schatten')
    const english = summariseChange(englishIntl, before, after).lines.map((line) => line.text)
    expect(english).toContain('The portal is now dark only')
  })

  it('words a fixed reply by its code', () => {
    expect(askReplyText(german, 'aiOff')).toBe(
      'Fragen ist hier nicht verfügbar. Du kannst trotzdem alles in den Bereichen oben ändern.'
    )
    expect(askReplyText(german, 'tryTomorrow')).toBe('Versuch es morgen noch einmal.')
    expect(askReplyText(englishIntl, 'cornersSquare')).toBe('Corners are already square.')
  })

  it('says why Import read nothing, from the code and the host', () => {
    const refused = { ok: false as const, message: 'server words' }
    expect(importRefusalText(german, { ...refused, code: 'SITE_UNREACHABLE' }, 'acme.com')).toBe(
      'Wir konnten acme.com nicht erreichen. Prüfe die Adresse oder versuch es noch einmal.'
    )
    expect(
      importRefusalText(german, { ...refused, code: 'RATE_LIMITED', retryIn: 'minute' }, 'acme.com')
    ).toBe('Versuch es in einer Minute noch einmal.')
    expect(importRefusalText(german, { ...refused, code: 'ROBOTS_DISALLOWED' }, 'acme.com')).toBe(
      'acme.com möchte nicht von Robotern gelesen werden.'
    )
  })

  it('says why a font file was refused', () => {
    expect(fontUploadRefusal(german, 'TOO_LARGE', 'brand.ttf')).toBe(
      'brand.ttf ist größer als 1 MB.'
    )
    expect(fontUploadRefusal(german, 'STORAGE_UNAVAILABLE', 'brand.woff2')).toBe(
      'Zum Hochladen von Schriften wird ein Dateispeicher benötigt.'
    )
    expect(fontUploadRefusal(englishIntl, 'NOT_A_FONT', 'logo.png')).toBe(
      "logo.png isn't a WOFF2, WOFF, TTF or OTF file."
    )
  })
})
