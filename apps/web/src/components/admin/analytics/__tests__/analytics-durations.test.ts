import { describe, expect, it } from 'vitest'
import { RESPONSE_BUCKETS } from '@/lib/server/domains/analytics/response-distribution'
import { formatNumberIn } from '@/components/ui/format-number'
import {
  RESPONSE_BUCKET_SPANS,
  formatAxisMinutes,
  formatResolveTime,
  formatResponseTime,
  responseBucketLabel,
} from '../analytics-constants'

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

describe('formatResolveTime', () => {
  const inLocale = (locale: string) => (value: number, options?: Intl.NumberFormatOptions) =>
    formatNumberIn(locale, value, options)

  it('reads as before in English, the unit agreeing with the number as shown', () => {
    const en = inLocale('en')
    expect(formatResolveTime(null, 'en', en)).toEqual({ value: '-' })
    expect(formatResolveTime(0.5, 'en', en)).toEqual({ value: '<1', suffix: 'day' })
    expect(formatResolveTime(1, 'en', en)).toEqual({ value: '1.0', suffix: 'days' })
    expect(formatResolveTime(1.04, 'en', en)).toEqual({ value: '1.0', suffix: 'days' })
    expect(formatResolveTime(2.46, 'en', en)).toEqual({ value: '2.5', suffix: 'days' })
    expect(formatResolveTime(12.4, 'en', en)).toEqual({ value: '12', suffix: 'days' })
  })

  it("takes the page language's own word for the number shown", () => {
    const word = (locale: string, amount: number, digits: number) =>
      new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'day',
        unitDisplay: 'long',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
        .formatToParts(amount)
        .find((part) => part.type === 'unit')?.value
    // Russian has a separate form for decimals ("1,0 дня", not "1 день").
    expect(formatResolveTime(1, 'ru', inLocale('ru'))).toEqual({
      value: '1,0',
      suffix: word('ru', 1, 1),
    })
    expect(formatResolveTime(12, 'ru', inLocale('ru')).suffix).toBe(word('ru', 12, 0))
    expect(formatResolveTime(2.5, 'fr', inLocale('fr'))).toEqual({
      value: '2,5',
      suffix: word('fr', 2.5, 1),
    })
  })
})

describe('RESPONSE_BUCKET_SPANS', () => {
  it("matches the server's buckets one for one", () => {
    expect(RESPONSE_BUCKET_SPANS).toHaveLength(RESPONSE_BUCKETS.length)
    let lower = 0
    RESPONSE_BUCKETS.forEach((bucket, index) => {
      const span = RESPONSE_BUCKET_SPANS[index]
      if (index === 0) expect(span, bucket.label).toEqual({ under: bucket.maxMinutes })
      else if (bucket.maxMinutes === Number.POSITIVE_INFINITY)
        expect(span, bucket.label).toEqual({ over: lower })
      else expect(span, bucket.label).toEqual({ from: lower, to: bucket.maxMinutes })
      lower = bucket.maxMinutes
    })
  })
})
