// @vitest-environment node
import { expect, it } from 'vitest'
import { DateTimeFormat } from '@formatjs/intl-datetimeformat'
import { NumberFormat } from '@formatjs/intl-numberformat'
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat'
import ListFormat from '@formatjs/intl-listformat'
import { formatWithShippedData, registerShippedFormatters } from '../intl-calendar'

it('keeps data that loads before the shipped classes are registered, as a bundle may order it', async () => {
  // The bundle may run the data import before the body of any entry module.
  expect(Reflect.get(Intl.DateTimeFormat, '__addTZData')).toBeTypeOf('function')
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
  // An alias can resolve without the table. Check primary names and their
  // actual offsets on both sides of the international date line.
  const local = (timeZone: string) =>
    new Intl.DateTimeFormat('bs', {
      timeZone,
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).formatToParts(day)
  for (const [zone, date, hour] of [
    ['Pacific/Kiritimati', 4, 4],
    ['Pacific/Pago_Pago', 3, 3],
  ] as const) {
    const parts = local(zone)
    expect(Number(parts.find((item) => item.type === 'day')?.value)).toBe(date)
    expect(Number(parts.find((item) => item.type === 'hour')?.value)).toBe(hour)
  }
})
