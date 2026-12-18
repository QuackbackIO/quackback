import { describe, expect, it } from 'vitest'
import { ForbiddenError, InternalError, ServiceUnavailableError } from '@/lib/shared/errors'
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

  it('carries the code and values of a failure written for people', () => {
    const error = Object.assign(
      new ServiceUnavailableError('SENDING_DOMAIN_ACTION_FAILED', 'Could not check the records.'),
      { values: { action: 'verify', reason: 'setup', ask: 'admin' } }
    )
    const revived = roundTrip(error)
    expect(revived.code).toBe('SENDING_DOMAIN_ACTION_FAILED')
    expect(revived.statusCode).toBe(503)
    expect(revived.values).toEqual({ action: 'verify', reason: 'setup', ask: 'admin' })
    expect(revived.message).toBe('Could not check the records.')
  })

  it('leaves a server fault to the framework', () => {
    const adapter = typedErrorSerializationAdapter as unknown as { test: (v: unknown) => boolean }
    expect(adapter.test(new InternalError('BROKEN', 'Boom'))).toBe(false)
  })
})
