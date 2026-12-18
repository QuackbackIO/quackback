import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { englishIntl } from '@/test/english-intl'
import { importRefusalText } from '../imports-words'

const german = createIntl({ locale: 'de', messages: de })

describe('import refusals in the teammate language', () => {
  it('words a coded refusal in German, with its values', () => {
    expect(
      importRefusalText(
        german,
        {
          error: 'Missing required columns: content',
          code: 'MISSING_COLUMNS',
          columns: ['content'],
        },
        'x'
      )
    ).toBe('Fehlende Pflichtspalten: content')
    expect(
      importRefusalText(german, { error: 'x', code: 'TOO_MANY_ROWS', maxRows: 10000 }, 'x')
    ).toBe('Die Datei hat mehr als 10.000 Zeilen')
  })

  it('words it in Arabic', () => {
    const arabic = createIntl({ locale: 'ar', messages: ar })
    expect(importRefusalText(arabic, { error: 'No file provided', code: 'NO_FILE' }, 'x')).toBe(
      ar['admin.settings.imports.refusal.noFile']
    )
  })

  it('keeps the English for an English teammate, and the server sentence for an unknown code', () => {
    expect(
      importRefusalText(englishIntl, { error: 'File must be a CSV', code: 'NOT_CSV' }, 'x')
    ).toBe('File must be a CSV')
    expect(importRefusalText(german, { error: 'Something new' }, 'fallback')).toBe('Something new')
    expect(importRefusalText(german, null, 'fallback')).toBe('fallback')
  })
})
