import { describe, expect, it } from 'vitest'
import { ForbiddenError, InternalError } from '@/lib/shared/errors'
import { typedErrorSerializationAdapter } from '../typed-error-serialization'

/** The error as the browser revives it after the wire. */
function roundTrip(error: unknown): Record<string, unknown> {
  const adapter = typedErrorSerializationAdapter as unknown as {
    test: (value: unknown) => boolean
    toSerializable: (value: unknown) => unknown
    fromSerializable: (value: unknown) => unknown
  }
  expect(adapter.test(error)).toBe(true)
  return adapter.fromSerializable(adapter.toSerializable(error)) as Record<string, unknown>
}

describe('a typed refusal on the wire', () => {
  it('carries its code, and the values it names for the page to word it with', () => {
    const error = Object.assign(new ForbiddenError('CANNOT_DELETE_IN_USE', 'In use'), {
      values: { count: 3, name: 'Planned', bad: { nested: true }, nan: Number.NaN },
      secret: 'kept on the server',
    })
    const revived = roundTrip(error)
    expect(revived.code).toBe('CANNOT_DELETE_IN_USE')
    expect(revived.values).toEqual({ count: 3, name: 'Planned' })
    expect(revived.secret).toBeUndefined()
  })

  it('carries no values when the refusal names none', () => {
    expect(roundTrip(new ForbiddenError('FORBIDDEN', 'No')).values).toBeUndefined()
  })

  it('leaves a server fault to the framework', () => {
    const adapter = typedErrorSerializationAdapter as unknown as { test: (v: unknown) => boolean }
    expect(adapter.test(new InternalError('BROKEN', 'Boom'))).toBe(false)
  })
})
