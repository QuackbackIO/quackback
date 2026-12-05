// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import { DateTimeFormat } from '@formatjs/intl-datetimeformat'
import { NumberFormat } from '@formatjs/intl-numberformat'
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat'
import ListFormat from '@formatjs/intl-listformat'
import '../intl-data/all'
import { SHIPPED_FORMAT_LANGUAGES, formatDataReady, loadFormatData } from '../intl-data'
import { RUNTIME_TIME_ZONE } from '../intl-calendar'
import { LANGUAGES } from '../languages'
import { SUPPORTED_LOCALES, type SupportedLocale } from '../i18n'

const DAY = new Date(Date.UTC(2026, 10, 3, 14, 5))
const UTC = { timeZone: 'UTC' } as const

/** What each shipped language reads, from CLDR (the formatjs locale data). */
const EXPECTED: Record<string, { ago: string; inDays: string; date: string; number: string }> = {
  bs: { ago: 'prije 5 sati', inDays: 'za 6 dana', date: '3. nov 2026.', number: '12.345,6' },
  mn: {
    ago: '5 цагийн өмнө',
    inDays: '6 өдрийн дараа',
    date: '2026\u202fоны 11-р сарын 3',
    number: '12,345.6',
  },
  uz: {
    ago: '5 soat oldin',
    inDays: '6 kundan keyin',
    date: '3-noy, 2026',
    number: '12\u00a0345,6',
  },
}

describe('formatting data the app ships', () => {
  it('covers product languages only, and each has expected words here', () => {
    for (const language of SHIPPED_FORMAT_LANGUAGES) {
      expect(SUPPORTED_LOCALES, language).toContain(language)
    }
    expect(Object.keys(EXPECTED).sort()).toEqual([...SHIPPED_FORMAT_LANGUAGES].sort())
  })

  it.each([...SHIPPED_FORMAT_LANGUAGES])(
    'formats %s with the shipped classes, loaded on the server from the start',
    (language) => {
      const tag = LANGUAGES[language as SupportedLocale].cldr
      expect(formatDataReady(tag)).toBe(true)
      expect(new Intl.DateTimeFormat(tag)).toBeInstanceOf(DateTimeFormat)
      expect(new Intl.NumberFormat(tag)).toBeInstanceOf(NumberFormat)
      expect(new Intl.RelativeTimeFormat(tag)).toBeInstanceOf(RelativeTimeFormat)
      expect(new Intl.ListFormat(tag)).toBeInstanceOf(ListFormat)
      const formatters: { name: string; supportedLocalesOf(tags: string[]): string[] }[] = [
        Intl.DateTimeFormat,
        Intl.NumberFormat,
        Intl.RelativeTimeFormat,
        Intl.ListFormat,
      ]
      for (const formatter of formatters) {
        expect(formatter.supportedLocalesOf([tag]), formatter.name).toEqual([tag])
      }
    }
  )

  it.each(Object.entries(EXPECTED))(
    '%s reads its own words, years and digits',
    (language, words) => {
      const tag = LANGUAGES[language as SupportedLocale].cldr
      expect(new Intl.RelativeTimeFormat(tag).format(-5, 'hour')).toBe(words.ago)
      expect(new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(6, 'day')).toBe(
        words.inDays
      )
      expect(new Intl.DateTimeFormat(tag, { dateStyle: 'medium', ...UTC }).format(DAY)).toBe(
        words.date
      )
      expect(new Intl.NumberFormat(tag).format(12345.6)).toBe(words.number)
      expect((12345.6).toLocaleString(tag)).toBe(words.number)
      // react-intl's formatters reach the same classes.
      const intl = createIntl({ locale: tag, onError: () => {} })
      expect(intl.formatNumber(12345.6)).toBe(words.number)
      expect(intl.formatDate(DAY, { dateStyle: 'medium', ...UTC })).toBe(words.date)
    }
  )

  it.each([...SHIPPED_FORMAT_LANGUAGES])(
    '%s fills in toLocale*String defaults as the built-in methods do',
    (language) => {
      const tag = LANGUAGES[language as SupportedLocale].cldr
      const numeric = { year: 'numeric', month: 'numeric', day: 'numeric' } as const
      const clock = { hour: 'numeric', minute: 'numeric', second: 'numeric' } as const
      const format = (options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(tag, { ...options, ...UTC }).format(DAY)
      expect(DAY.toLocaleDateString(tag, UTC)).toBe(format(numeric))
      expect(DAY.toLocaleTimeString(tag, UTC)).toBe(format(clock))
      expect(DAY.toLocaleString(tag, UTC)).toBe(format({ ...numeric, ...clock }))
      expect(DAY.toLocaleDateString(tag, { month: 'long', ...UTC })).toBe(format({ month: 'long' }))
    }
  )

  it("formats in the runtime's own time zone when a caller names none", () => {
    for (const language of SHIPPED_FORMAT_LANGUAGES) {
      expect(new Intl.DateTimeFormat(language).resolvedOptions().timeZone).toBe(RUNTIME_TIME_ZONE)
    }
  })

  it('leaves every other language to the runtime', async () => {
    for (const code of SUPPORTED_LOCALES) {
      if (SHIPPED_FORMAT_LANGUAGES.includes(code)) continue
      expect(formatDataReady(code), code).toBe(true)
      await loadFormatData(code)
      expect(new Intl.NumberFormat(LANGUAGES[code].cldr), code).not.toBeInstanceOf(NumberFormat)
      expect(new Intl.DateTimeFormat(LANGUAGES[code].cldr), code).not.toBeInstanceOf(DateTimeFormat)
    }
  })
})
