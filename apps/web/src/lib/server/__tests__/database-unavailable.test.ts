import { describe, expect, it } from 'vitest'
import { InternalError } from '@/lib/shared/errors'
import { DATABASE_UNAVAILABLE_MESSAGE } from '@/lib/shared/error-reference'
import {
  asDatabaseUnavailable,
  isDatabaseUnavailableCode,
  isDatabaseUnavailableError,
  noteIfDatabaseUnavailable,
  trackDatabaseAvailability,
} from '../database-unavailable'
import { noteDatabaseUnavailableOnFailure } from '../middleware/database-unavailable'

/** A server's error as the driver raises it. */
function serverError(code: string, message: string): Error {
  return Object.assign(new Error(message), { name: 'PostgresError', code, severity: 'FATAL' })
}

/** A refused or cut socket, as the runtime raises it. */
function socketError(code: string): Error {
  return Object.assign(new Error(`connect ${code} 127.0.0.1:5432`), {
    code,
    errno: -111,
    syscall: 'connect',
    address: '127.0.0.1',
    port: 5432,
  })
}

/** The driver's own error for a connection it lost. */
function driverError(code: string): Error {
  return Object.assign(new Error(`write ${code} db:5432`), { code, errno: code, address: 'db' })
}

/** The query builder's wrapper around whatever the driver raised. */
function failedQuery(cause: unknown): Error {
  return Object.assign(new Error('Failed query: select 1\nparams: '), {
    name: 'DrizzleQueryError',
    cause,
  })
}

describe('isDatabaseUnavailableError', () => {
  it.each([
    ['57P01', 'terminating connection due to administrator command'],
    ['57P02', 'terminating connection due to crash of another server process'],
    ['57P03', 'the database system is starting up'],
    ['57P03', 'the database system is shutting down'],
    ['08006', 'connection failure'],
    ['08P01', 'server login has been failing, try again later (server_login_retry)'],
    ['08P01', 'pgbouncer cannot connect to server'],
  ])('recognises a server answering %s (%s)', (code, message) => {
    expect(isDatabaseUnavailableError(serverError(code, message))).toBe(true)
    expect(isDatabaseUnavailableError(failedQuery(serverError(code, message)))).toBe(true)
  })

  it.each(['ECONNREFUSED', 'ECONNRESET', 'EPIPE'])(
    'recognises a statement that failed on %s',
    (code) => {
      expect(isDatabaseUnavailableError(failedQuery(socketError(code)))).toBe(true)
    }
  )

  it.each(['CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED', 'CONNECT_TIMEOUT'])(
    'recognises the driver losing its connection (%s)',
    (code) => {
      expect(isDatabaseUnavailableError(driverError(code))).toBe(true)
      expect(isDatabaseUnavailableError(failedQuery(driverError(code)))).toBe(true)
    }
  )

  it('finds it under a service wrapper', () => {
    const wrapped = new InternalError(
      'DATABASE_ERROR',
      'Failed to fetch settings',
      failedQuery(socketError('ECONNREFUSED'))
    )
    expect(isDatabaseUnavailableError(wrapped)).toBe(true)
  })

  it('recognises a plain wrapper that quotes the failed statement', () => {
    const quoted = Object.assign(new Error('Failed to fetch board: Failed query: select 1'), {
      cause: socketError('ECONNREFUSED'),
    })
    expect(isDatabaseUnavailableError(quoted)).toBe(true)
  })

  it('does not take a refused call to someone else for the database', () => {
    // A webhook delivery or a monitor's probe fails with the same code.
    expect(isDatabaseUnavailableError(socketError('ECONNREFUSED'))).toBe(false)
    expect(isDatabaseUnavailableError(socketError('ECONNRESET'))).toBe(false)
    expect(
      isDatabaseUnavailableError(new Error('probe failed', { cause: socketError('ECONNREFUSED') }))
    ).toBe(false)
  })

  it.each([
    ['a unique violation', failedQuery(serverError('23505', 'duplicate key'))],
    ['a value the column refuses', failedQuery(serverError('22P02', 'invalid input syntax'))],
    ['a serialization failure', failedQuery(serverError('40001', 'could not serialize access'))],
    [
      'a protocol violation',
      failedQuery(
        serverError(
          '08P01',
          'bind message supplies 2 parameters, but prepared statement "" requires 3'
        )
      ),
    ],
    ['a bad password', failedQuery(serverError('28P01', 'password authentication failed'))],
    ['too many connections', failedQuery(serverError('53300', 'too many clients already'))],
    ['a code of the right shape with no severity', { code: '57P01', message: 'hand-written' }],
    ['a hand-written error reusing a driver code', { code: 'CONNECTION_CLOSED' }],
    ['a plain error', new Error('boom')],
    ['a domain error', new InternalError('DATABASE_ERROR', 'something else')],
    ['nothing', null],
    ['a string', 'ECONNREFUSED'],
  ])('leaves %s alone', (_label, error) => {
    expect(isDatabaseUnavailableError(error)).toBe(false)
  })

  it('stops at a cause chain that loops', () => {
    const a: { cause?: unknown } = {}
    a.cause = a
    expect(isDatabaseUnavailableError(a)).toBe(false)
  })
})

describe('isDatabaseUnavailableCode', () => {
  it('reads a code that came from opening a database connection', () => {
    for (const code of ['57P03', '57P01', '08006', 'ECONNREFUSED', 'CONNECT_TIMEOUT']) {
      expect(isDatabaseUnavailableCode(code), code).toBe(true)
    }
    for (const code of ['pool_unavailable', '28P01', 'schema_below_floor', '3D000', '08P01']) {
      expect(isDatabaseUnavailableCode(code), code).toBe(false)
    }
  })
})

describe('trackDatabaseAvailability', () => {
  it('reports a failure noted anywhere inside the request', async () => {
    const tracked = await trackDatabaseAvailability(async () => {
      await Promise.resolve()
      expect(noteIfDatabaseUnavailable(failedQuery(socketError('ECONNREFUSED')))).toBe(true)
      return 'response'
    })
    expect(tracked).toEqual({ result: 'response', databaseUnavailable: true })
  })

  it('reports nothing for a request that noted nothing, or only other failures', async () => {
    const tracked = await trackDatabaseAvailability(async () => {
      expect(noteIfDatabaseUnavailable(new Error('boom'))).toBe(false)
      return 'response'
    })
    expect(tracked.databaseUnavailable).toBe(false)
  })

  it('keeps concurrent requests apart', async () => {
    const [failed, fine] = await Promise.all([
      trackDatabaseAvailability(async () => {
        await new Promise((r) => setTimeout(r, 5))
        noteIfDatabaseUnavailable(serverError('57P03', 'the database system is starting up'))
      }),
      trackDatabaseAvailability(async () => {
        await new Promise((r) => setTimeout(r, 10))
      }),
    ])
    expect(failed.databaseUnavailable).toBe(true)
    expect(fine.databaseUnavailable).toBe(false)
  })

  it('still classifies outside a tracked request', () => {
    expect(noteIfDatabaseUnavailable(serverError('57P01', 'terminating connection'))).toBe(true)
  })
})

describe('noteDatabaseUnavailableOnFailure', () => {
  it('notes the failure and rethrows it unchanged', async () => {
    const failure = failedQuery(socketError('ECONNREFUSED'))
    let caught: unknown
    const tracked = await trackDatabaseAvailability(async () => {
      try {
        await noteDatabaseUnavailableOnFailure(async () => {
          throw failure
        }, noteIfDatabaseUnavailable)
      } catch (error) {
        caught = error
      }
    })
    expect(caught).toBe(failure)
    expect(tracked.databaseUnavailable).toBe(true)
  })

  it('hands back what the request produced, and notes nothing for other failures', async () => {
    const result = { response: new Response('ok') }
    const tracked = await trackDatabaseAvailability(async () => {
      expect(
        await noteDatabaseUnavailableOnFailure(async () => result, noteIfDatabaseUnavailable)
      ).toBe(result)
      await expect(
        noteDatabaseUnavailableOnFailure(async () => {
          throw new Error('boom')
        }, noteIfDatabaseUnavailable)
      ).rejects.toThrow('boom')
    })
    expect(tracked.databaseUnavailable).toBe(false)
  })
})

describe('asDatabaseUnavailable', () => {
  const page = () => new Request('http://example.com/', { headers: { accept: 'text/html,*/*' } })
  const api = () =>
    new Request('http://example.com/api/v1/posts', { headers: { accept: 'application/json' } })
  const unhandled = (headers: Record<string, string> = {}) =>
    new Response('{"status":500,"unhandled":true,"message":"HTTPError"}', {
      status: 500,
      headers: { 'content-type': 'application/json;charset=UTF-8', ...headers },
    })

  it('answers a failed navigation with a plain page, 503 and Retry-After', async () => {
    const res = asDatabaseUnavailable(page(), unhandled())
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('5')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const body = await res.text()
    expect(body).toContain(DATABASE_UNAVAILABLE_MESSAGE)
    expect(body).not.toContain('HTTPError')
  })

  it('answers a failed API call with the error envelope', async () => {
    const res = asDatabaseUnavailable(api(), unhandled({ 'x-request-id': 'req-1' }))
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('5')
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(await res.json()).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: DATABASE_UNAVAILABLE_MESSAGE,
        requestId: 'req-1',
      },
    })
  })

  it('keeps a rendered error page, and its body stream, and changes the status only', () => {
    const rendered = new Response('<!DOCTYPE html><html>the error page</html>', {
      status: 500,
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-request-id': 'req-2' },
    })
    const res = asDatabaseUnavailable(page(), rendered)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('5')
    expect(res.headers.get('x-request-id')).toBe('req-2')
    // The same stream: a body-end hook registered for it still finds it.
    expect(res.body).toBe(rendered.body)
  })

  it("keeps a server function's serialized error", async () => {
    const framed = new Response('framed', {
      status: 500,
      headers: { 'content-type': 'application/x-tss-framed', 'x-tss-serialized': 'true' },
    })
    const res = asDatabaseUnavailable(api(), framed)
    expect(res.status).toBe(503)
    expect(res.headers.get('x-tss-serialized')).toBe('true')
    expect(await res.text()).toBe('framed')
  })

  it.each([200, 404, 503, 502])('leaves a %i answer exactly as it is', (status) => {
    // A page that carried on without the part that failed is still a page.
    const response = new Response('body', { status })
    expect(asDatabaseUnavailable(page(), response)).toBe(response)
  })
})
