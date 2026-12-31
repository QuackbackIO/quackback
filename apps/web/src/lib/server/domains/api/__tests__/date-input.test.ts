import { describe, expect, it } from 'vitest'
import { ValidationError } from '@/lib/shared/errors'
import { apiDateTime, isStorableDate, parseDateParam, parsePostDateRange } from '../date-input'

describe('isStorableDate', () => {
  it.each(['0100-01-01T00:00:00Z', '2024-06-30T12:00:00Z', '9999-12-31T23:59:59Z'])(
    'accepts %s',
    (iso) => {
      expect(isStorableDate(new Date(iso))).toBe(true)
    }
  )

  it.each(['0020-02-29T00:00:00Z', '0099-12-31T23:59:59Z', '+010000-01-01T00:00:00Z', 'nope'])(
    'refuses %s',
    (iso) => {
      expect(isStorableDate(new Date(iso))).toBe(false)
    }
  )
})

describe('parseDateParam', () => {
  const url = (query: string) => new URL(`http://t/?${query}`)

  it('is undefined when absent and reads a date or a timestamp', () => {
    expect(parseDateParam(url(''), 'dateFrom')).toBeUndefined()
    expect(parseDateParam(url('dateFrom='), 'dateFrom')).toBeUndefined()
    expect(parseDateParam(url('dateFrom=2024-06-30'), 'dateFrom')?.toISOString()).toBe(
      '2024-06-30T00:00:00.000Z'
    )
    expect(parseDateParam(url('dateTo=2024-06-30T10:00:00Z'), 'dateTo')?.toISOString()).toBe(
      '2024-06-30T10:00:00.000Z'
    )
  })

  it.each(['null', 'yesterday', '0020-02-29'])('refuses dateTo=%s as a ValidationError', (raw) => {
    expect(() => parseDateParam(url(`dateTo=${raw}`), 'dateTo')).toThrow(ValidationError)
    expect(() => parseDateParam(url(`dateTo=${raw}`), 'dateTo')).toThrow('dateTo must be a date')
  })
})

describe('parsePostDateRange', () => {
  const parse = (dateFrom: string, dateTo: string) =>
    parsePostDateRange(
      new URL('https://example.test/?' + new URLSearchParams({ dateFrom, dateTo }))
    )
  it('includes all of the final UTC day', () => {
    expect(parse('2024-02-29', '2024-02-29')).toEqual({
      dateFrom: '2024-02-29T00:00:00.000000Z',
      dateTo: '2024-02-29T23:59:59.999999Z',
    })
  })
  it('normalizes offsets while preserving sub-millisecond precision', () => {
    expect(parse('2024-03-01T00:59:59.9997+01:00', '2024-03-01T00:00Z')).toEqual({
      dateFrom: '2024-02-29T23:59:59.999700Z',
      dateTo: '2024-03-01T00:00:00.000000Z',
    })
    // Reversed bounds are passed on, not refused: they match nothing.
    expect(parse('2024-02-29T23:59:59.999701Z', '2024-02-29T23:59:59.999700Z')).toEqual({
      dateFrom: '2024-02-29T23:59:59.999701Z',
      dateTo: '2024-02-29T23:59:59.999700Z',
    })
  })
  it.each(['notadate', '2024-13-45', 'yesterday'])('drops the unparseable bound %s', (value) => {
    expect(parse(value, value)).toEqual({ dateFrom: undefined, dateTo: undefined })
  })
  it.each([
    ['2024-02-29T08:30:00', new Date('2024-02-29T08:30:00')],
    ['2024-02-29T08:30:00.1234567Z', new Date('2024-02-29T08:30:00.123Z')],
    ['2024-02-29T24:00Z', new Date('2024-03-01T00:00:00Z')],
    ['0099-01-01', new Date('0099-01-01T00:00:00Z')],
  ])('reads %s as a Date, as before', (value, expected) => {
    expect(parse(value, '')).toEqual({ dateFrom: expected, dateTo: undefined })
  })
  it('still extends a date-only upper bound that Date rolls over', () => {
    expect(parse('', '2025-02-29').dateTo).toEqual(new Date('2025-03-01T23:59:59.999Z'))
  })
})

describe('apiDateTime', () => {
  it.each(['2024-01-15T10:30:00Z', '2024-01-15T10:30:00.000Z', '0100-01-01T00:00:00Z'])(
    'accepts %s',
    (value) => {
      expect(apiDateTime().safeParse(value).success).toBe(true)
    }
  )

  it.each(['0020-02-29T00:00:00Z', '0099-12-31T23:59:59Z', '2024-01-15', 'tomorrow', ''])(
    'refuses %s',
    (value) => {
      expect(apiDateTime().safeParse(value).success).toBe(false)
    }
  )

  it('says why a well-formed date is refused', () => {
    const result = apiDateTime().safeParse('0020-02-29T00:00:00Z')
    expect(result.error?.issues[0]?.message).toBe('Date must be between the years 0100 and 9999')
  })

  it('still composes with nullable and optional', () => {
    const schema = apiDateTime().nullable().optional()
    expect(schema.safeParse(null).success).toBe(true)
    expect(schema.safeParse(undefined).success).toBe(true)
    expect(schema.safeParse('0020-02-29T00:00:00Z').success).toBe(false)
  })
})
