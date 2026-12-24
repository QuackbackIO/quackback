// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createIntl } from 'react-intl'
import { PortalIntlProvider } from '@/components/portal-intl-provider'
import { LocalDate } from '@/components/ui/local-date'
import { TimeAgo } from '@/components/ui/time-ago'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { LANGUAGES } from '@/lib/shared/languages'
import { PINNED_LANGUAGES, pinGregorianCalendar, pinnedTag } from '@/lib/shared/intl-calendar'

pinGregorianCalendar()

const DAY = new Date(Date.UTC(2026, 11, 4, 10, 30))
const ASCII_DIGITS_ONLY = /^[^\p{Nd}]*(?:[0-9][^\p{Nd}]*)*$/u
const tagsToCheck = [
  ...new Set([
    ...SUPPORTED_LOCALES.map((code) => LANGUAGES[code].cldr),
    // A region whose CLDR default differs from its language's, and languages
    // the pin names before the product has them.
    'ar-EG',
    'th-TH',
    ...PINNED_LANGUAGES,
  ]),
]

describe('Gregorian calendar and Latin digits', () => {
  it.each(tagsToCheck)('%s formats dates and numbers in Gregorian years and 0-9', (tag) => {
    const dates = new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' })
    expect(dates.resolvedOptions().calendar).toBe('gregory')
    expect(dates.resolvedOptions().numberingSystem).toBe('latn')
    expect(dates.format(DAY)).toContain('2026')
    expect(new Intl.NumberFormat(tag).format(1234567.89)).toMatch(ASCII_DIGITS_ONLY)
    expect(new Intl.RelativeTimeFormat(tag).format(-3, 'day')).toMatch(ASCII_DIGITS_ONLY)
    expect(DAY.toLocaleDateString(tag, { timeZone: 'UTC' })).toContain('2026')
    expect(DAY.toLocaleString(tag, { timeZone: 'UTC' })).toMatch(ASCII_DIGITS_ONLY)
    expect((12345).toLocaleString(tag)).toMatch(ASCII_DIGITS_ONLY)
    // react-intl's formatters and a plural's #.
    const intl = createIntl({ locale: tag, onError: () => {} })
    expect(intl.formatDate(DAY, { year: 'numeric', timeZone: 'UTC' })).toContain('2026')
    expect(
      intl.formatMessage({ id: 'x', defaultMessage: '{n, plural, other {# x}}' }, { n: 12345 })
    ).toMatch(ASCII_DIGITS_ONLY)
  })

  it('keeps a calendar or digits a locale names itself, and works without new', () => {
    expect(new Intl.DateTimeFormat('th-u-ca-buddhist').resolvedOptions().calendar).toBe('buddhist')
    // A call without `new`, as some libraries make it.
    expect(Intl.DateTimeFormat('th').resolvedOptions().calendar).toBe('gregory')
    expect(new Intl.DateTimeFormat('th')).toBeInstanceOf(Intl.DateTimeFormat)
    expect(Intl.DateTimeFormat.supportedLocalesOf(['th'])).toEqual(['th'])
    expect(pinnedTag('de')).toBe('de')
    expect(pinnedTag('fa-IR')).toBe('fa-IR-u-ca-gregory-nu-latn')
  })

  it('shows a Thai page Gregorian years in LocalDate and Latin digits in TimeAgo', () => {
    render(
      <PortalIntlProvider locale="th" messages={{}}>
        <span data-testid="date">
          <LocalDate date={DAY} options={{ year: 'numeric', month: 'long', day: 'numeric' }} />
        </span>
        <span data-testid="ago">
          <TimeAgo date={new Date(Date.now() - 3 * 86_400_000)} />
        </span>
      </PortalIntlProvider>
    )
    expect(screen.getByTestId('date').textContent).toContain('2026')
    expect(screen.getByTestId('date').textContent).not.toContain('2569')
    expect(screen.getByTestId('ago').textContent).toMatch(/3/)
  })
})
