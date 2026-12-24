import { createIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { hiddenLine } from '../monitors/monitor-model'

const en = createIntl({ locale: 'en', onError: () => {} })

describe('the line over services the plan hides', () => {
  it('names the plan and says they come back', () => {
    expect(hiddenLine(en, 2, 'Free')).toBe(
      '2 services are hidden from your status page on the Free plan. They come back when you upgrade.'
    )
    expect(hiddenLine(en, 1, 'Free')).toBe(
      '1 service is hidden from your status page on the Free plan. It comes back when you upgrade.'
    )
  })

  it('drops the plan when it is unknown', () => {
    expect(hiddenLine(en, 1, null)).toBe(
      '1 service is hidden from your status page. It comes back when you upgrade.'
    )
  })

  it('reads in the teammate language, with the plan name as it is', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(hiddenLine(german, 2, 'Free')).toContain('Free')
    expect(hiddenLine(german, 2, 'Free')).not.toContain('hidden')
    const arabic = createIntl({ locale: 'ar', messages: ar })
    for (const count of [1, 2, 3, 11]) {
      const line = hiddenLine(arabic, count, null)
      expect(line).not.toMatch(/[A-Za-z]/)
    }
  })
})
