// @vitest-environment node
import { expect, it } from 'vitest'
import { DateTimeFormat } from '@formatjs/intl-datetimeformat'
import { NumberFormat } from '@formatjs/intl-numberformat'
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat'
import ListFormat from '@formatjs/intl-listformat'
import {
  formatWithShippedData,
  pinGregorianCalendar,
  registerShippedFormatters,
} from '../intl-calendar'

it('keeps data that loads before the shipped classes are registered, as a bundle may order it', async () => {
  pinGregorianCalendar()
  // A bundler can put the data modules in the library chunk, which runs first.
  await import('@formatjs/intl-datetimeformat/add-all-tz.js')
  await import('@formatjs/intl-datetimeformat/locale-data/bs.js')
  await import('@formatjs/intl-numberformat/locale-data/bs.js')
  await import('@formatjs/intl-relativetimeformat/locale-data/bs.js')
  await import('@formatjs/intl-listformat/locale-data/bs.js')
  registerShippedFormatters({ DateTimeFormat, NumberFormat, RelativeTimeFormat, ListFormat })
  formatWithShippedData('bs')

  expect(new Intl.RelativeTimeFormat('bs').format(-5, 'hour')).toBe('prije 5 sati')
  expect(new Intl.NumberFormat('bs').format(12345.6)).toBe('12.345,6')
  expect(new Intl.ListFormat('bs').format(['A', 'B', 'C'])).toBe('A, B i C')
  const day = new Date(Date.UTC(2026, 10, 3, 14, 5))
  const sarajevo = new Intl.DateTimeFormat('bs', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Europe/Sarajevo',
  })
  expect(sarajevo).toBeInstanceOf(DateTimeFormat)
  expect(sarajevo.format(day)).toBe('15:05')
})
