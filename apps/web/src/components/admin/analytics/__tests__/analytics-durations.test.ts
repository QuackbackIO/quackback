import { describe, expect, it } from 'vitest'
import { formatAxisMinutes, formatResponseTime, responseBucketLabel } from '../analytics-constants'

/** The runtime's own narrow unit in German, so the test holds for any ICU data. */
function german(amount: number, unit: 'minute' | 'hour' | 'day', fraction = 0): string {
  return new Intl.NumberFormat('de', {
    style: 'unit',
    unit,
    unitDisplay: 'narrow',
    minimumFractionDigits: fraction,
    maximumFractionDigits: fraction,
  }).format(amount)
}

describe('formatResponseTime', () => {
  it('reads as before in English', () => {
    expect(formatResponseTime(null, 'en')).toBe('-')
    expect(formatResponseTime(0.4, 'en')).toBe('<1m')
    expect(formatResponseTime(45, 'en')).toBe('45m')
    expect(formatResponseTime(120, 'en')).toBe('2h')
    expect(formatResponseTime(135, 'en')).toBe('2h 15m')
    expect(formatResponseTime(2160, 'en')).toBe('1.5d')
  })

  it("uses the page language's units and decimal mark", () => {
    expect(formatResponseTime(45, 'de')).toBe(german(45, 'minute'))
    expect(formatResponseTime(2160, 'de')).toBe(german(1.5, 'day', 1))
    expect(formatResponseTime(2160, 'de')).toContain('1,5')
    expect(formatAxisMinutes(120, 'de')).toBe(german(2, 'hour'))
  })
})

describe('responseBucketLabel', () => {
  it("keeps the server's label in English", () => {
    expect(responseBucketLabel('5–30m', 1, 'en')).toBe('5–30m')
  })

  it('words each bucket in the page language', () => {
    expect(responseBucketLabel('<5m', 0, 'de')).toBe(`<${german(5, 'minute')}`)
    expect(responseBucketLabel('>3d', 6, 'de')).toBe(`>${german(3, 'day')}`)
    // A range carries both ends in German units (the runtime's own range form).
    const range = responseBucketLabel('1–4h', 3, 'de')
    expect(range).toMatch(/^1\D+4/)
    expect(range).toContain(german(4, 'hour').replace('4', '').trim())
  })

  it('keeps the label of a bucket it does not know', () => {
    expect(responseBucketLabel('later', 9, 'de')).toBe('later')
  })
})
