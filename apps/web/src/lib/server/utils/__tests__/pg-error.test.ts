import { describe, expect, it, vi } from 'vitest'
import { hasPgErrorCode, isUniqueViolation, retryOnDeadlock } from '../pg-error'

describe('hasPgErrorCode', () => {
  it('detects a bare driver error (code on the error)', () => {
    expect(hasPgErrorCode({ code: '42P01' }, '42P01')).toBe(true)
  })

  it('detects a Drizzle-wrapped error (code on cause)', () => {
    expect(hasPgErrorCode({ cause: { code: '42P01' } }, '42P01')).toBe(true)
  })

  it('is false when the code differs at both levels', () => {
    expect(hasPgErrorCode({ code: '23505' }, '42P01')).toBe(false)
    expect(hasPgErrorCode({ cause: { code: '23505' } }, '42P01')).toBe(false)
  })

  it('is false for null, undefined, and non-error values', () => {
    expect(hasPgErrorCode(null, '42P01')).toBe(false)
    expect(hasPgErrorCode(undefined, '42P01')).toBe(false)
    expect(hasPgErrorCode('boom', '42P01')).toBe(false)
    expect(hasPgErrorCode({}, '42P01')).toBe(false)
  })
})

describe('isUniqueViolation', () => {
  it('detects a bare driver unique violation (code on the error)', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true)
  })

  it('detects a Drizzle-wrapped unique violation (code on cause)', () => {
    expect(isUniqueViolation({ cause: { code: '23505' } })).toBe(true)
  })

  it('is false for a different pg error code', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false)
    expect(isUniqueViolation({ cause: { code: '23503' } })).toBe(false)
  })

  it('is false for null, undefined, and non-error values', () => {
    expect(isUniqueViolation(null)).toBe(false)
    expect(isUniqueViolation(undefined)).toBe(false)
    expect(isUniqueViolation('boom')).toBe(false)
    expect(isUniqueViolation({})).toBe(false)
  })
})

describe('retryOnDeadlock', () => {
  const deadlock = () => Object.assign(new Error('wrapped'), { cause: { code: '40P01' } })

  it('runs the write again when Postgres aborts it as a deadlock', async () => {
    const write = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce('done')
    await expect(retryOnDeadlock(write)).resolves.toBe('done')
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('does not retry any other error', async () => {
    const write = vi.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: '23505' }))
    await expect(retryOnDeadlock(write)).rejects.toThrow('dup')
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('gives up after the last attempt and throws the deadlock', async () => {
    const write = vi.fn().mockRejectedValue(deadlock())
    await expect(retryOnDeadlock(write, 3)).rejects.toThrow('wrapped')
    expect(write).toHaveBeenCalledTimes(3)
  })
})
