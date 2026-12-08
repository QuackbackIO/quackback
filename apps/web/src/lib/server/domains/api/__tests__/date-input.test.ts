import { describe, expect, it } from 'vitest'
import { ValidationError } from '@/lib/shared/errors'
import { apiDateTime, isStorableDate, parseDateParam } from '../date-input'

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
