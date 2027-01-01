import { errorMessageForDisplay, errorMessageForLog } from '@quackback/logger/errors'
import { DrizzleQueryError } from 'drizzle-orm'
import { PostgresError } from 'postgres'
import { describe, expect, it } from 'vitest'
import { InternalError } from '@/lib/shared/errors'
import { createLogger } from '../logger'
import { createAuthLogger } from '../auth/auth-logger-adapter'

const secret = 'private-9fb4'
const value = `first line\n    at fake (${secret}:1:2)\nlast line`
const query = 'insert into notes (body)\nvalues ($1)'

function driverError() {
  return Object.assign(new PostgresError(`invalid input syntax for type uuid: "${value}"`), {
    code: '22P02',
    severity: 'ERROR',
    routine: 'string_to_uuid',
    table_name: 'notes',
    column_name: 'body',
    constraint_name: 'notes_unique',
    detail: `Key (body)=(${secret}) already exists.`,
    where: secret,
    hint: secret,
    query,
    parameters: [value],
    args: [value],
  })
}

function wrapped() {
  return new DrizzleQueryError(query, [value], driverError())
}

function capture() {
  const lines: string[] = []
  const log = createLogger({
    level: 'error',
    destination: { write: (line: string) => void lines.push(line) },
  })
  return { log, raw: () => lines.join(''), last: () => JSON.parse(lines.at(-1)!) }
}

describe('database errors in logs', () => {
  it.each(['err', 'error', 'reason', 'cause'])('keeps diagnostics under %s', (key) => {
    const sink = capture()
    const err = wrapped()
    sink.log.error({ [key]: err }, 'write failed')

    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).not.toContain('first line')
    expect(sink.raw()).not.toContain('last line')
    for (const field of [
      'DrizzleQueryError',
      'PostgresError',
      '22P02',
      'ERROR',
      'string_to_uuid',
      'notes_unique',
      'table_name',
      'column_name',
    ]) {
      expect(sink.raw()).toContain(field)
    }
    expect(sink.last()[key].query).toBe(query)
    expect(sink.last()[key].stack).toContain('database-errors.test.ts')
    expect(err.message).toContain(secret)
    expect(err.params).toEqual([value])
  })

  it.each([
    ['bare driver', driverError],
    ['wrapped query', wrapped],
    [
      'deep cause',
      () =>
        Array.from({ length: 10 }).reduce<Error>(
          (cause) => new Error('retry', { cause }),
          wrapped()
        ),
    ],
    ['driver cause', () => new Error('write failed', { cause: driverError() })],
    [
      'aggregate',
      () => new AggregateError([wrapped(), new Error('other', { cause: driverError() })], 'batch'),
    ],
    [
      'cycle',
      () => {
        const err = wrapped()
        Object.assign(err.cause!, { cause: err })
        return err
      },
    ],
  ] as const)(
    'redacts the whole record including the implicit message for a %s',
    (_, makeError) => {
      const sink = capture()
      sink.log.error(makeError())
      expect(sink.raw()).not.toContain(secret)
      expect(sink.raw()).toContain('22P02')
      expect(sink.raw()).toContain('database-errors.test.ts')
      expect(sink.raw()).toContain('$1')
    }
  )

  it('keeps the application error above a failed statement', () => {
    const sink = capture()
    const sentence = 'Failed to remove team member'
    const err = new InternalError('DATABASE_ERROR', sentence, wrapped())
    sink.log.error(err)
    const message = `${sentence}: 22P02: notes_unique: Failed query: ${query}`
    expect(sink.last().err).toMatchObject({
      type: 'InternalError',
      code: 'DATABASE_ERROR',
      message,
    })
    expect(sink.last().msg).toBe(message)
    expect(errorMessageForLog(err)).toBe(message)
    expect(sink.raw()).not.toContain(secret)
  })

  it('cuts a quote of a deeper cause before a query marker in its value', () => {
    const sink = capture()
    const cause = driverError()
    cause.message += ' Failed query: more'
    const err = new Error(`Write failed: ${cause.message}`, {
      cause: new Error('Retry failed', { cause }),
    })
    sink.log.error(err)
    expect(sink.raw()).not.toContain(secret)
    expect(errorMessageForLog(err)).toBe(
      `Write failed: Retry failed: 22P02: notes_unique: Failed query: ${query}`
    )
  })

  it('keeps ordinary members of a mixed aggregate', () => {
    const sink = capture()
    const err = new AggregateError([wrapped(), new TypeError('Missing title')], 'Batch failed')
    sink.log.error(err)
    expect(sink.last().err.aggregateErrors[1]).toMatchObject({
      type: 'TypeError',
      message: 'Missing title',
    })
    expect(errorMessageForLog(err)).toContain('Missing title')
    expect(sink.raw()).not.toContain(secret)
  })

  it('redacts a shared driver error wherever the aggregate quotes it', () => {
    const sink = capture()
    const cause = driverError()
    const second = new Error(`Retry failed: ${cause.message}`, { cause })
    sink.log.error(new AggregateError([cause, second], 'Batch failed'))
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err.aggregateErrors[1].message).toContain('Retry failed')
  })

  it('keeps the application sentence when a wrapper repeats the failed operation', () => {
    const cause = new InternalError('DATABASE_ERROR', 'Cannot save', wrapped())
    const err = new Error('Cannot save', { cause })
    expect(errorMessageForLog(err)).toBe(`Cannot save: 22P02: notes_unique: Failed query: ${query}`)
  })

  it.each(['err', 'error', 'reason', 'cause'])('redacts arrays under %s', (key) => {
    const sink = capture()
    sink.log.error({ [key]: [wrapped(), driverError()] })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last()[key][1].code).toBe('22P02')
  })

  it('redacts errors even in a circular array', () => {
    const sink = capture()
    const errors: unknown[] = [wrapped()]
    errors.push(errors)
    sink.log.error({ error: errors })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).toContain('22P02')
  })

  it.each(['params', 'parameters'])('leaves client query and %s alone', (key) => {
    const sink = capture()
    const err = Object.assign(new Error('Bad request'), {
      query: 'search',
      [key]: ['term'],
      status: 400,
    })
    sink.log.error({ err })
    expect(sink.last().err).toMatchObject({ message: err.message, status: 400, [key]: ['term'] })
    expect(errorMessageForLog(err)).toBe(err.message)
  })

  it('keeps only the prefix before a quoted query with a cause', () => {
    const cause = wrapped()
    const err = new Error(`Could not save: ${cause.message}`, { cause })
    expect(errorMessageForLog(err)).toBe(
      `Could not save: 22P02: notes_unique: Failed query: ${query}`
    )
  })

  it('recognises a query with a SQLSTATE but no severity or driver name', () => {
    const sink = capture()
    const err = Object.assign(new Error(secret), { code: '22P02', query, parameters: [secret] })
    sink.log.error(err)
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err.message).toBe(`22P02: Failed query: ${query}`)
  })

  it.each([
    ['a deeper cause', () => new Error('Encoding failed', { cause: new TypeError(secret) })],
    ['a driver cause', () => Object.assign(driverError(), { cause: new Error(secret) })],
    ['an aggregate', () => new AggregateError([new TypeError(secret)], 'Encoding failed')],
  ])('drops text beneath a failed statement from %s', (_, cause) => {
    const sink = capture()
    const err = new DrizzleQueryError(query, [value], cause())
    sink.log.error({ err })
    expect(sink.raw()).not.toContain(secret)
    expect(errorMessageForLog(err)).not.toContain(secret)
    expect(errorMessageForDisplay(err)).not.toContain(secret)
  })

  it('ignores a client severity alongside a five-letter code', () => {
    const sink = capture()
    const err = Object.assign(new Error('Bad request'), { severity: 'high', code: 'LIMIT' })
    sink.log.error({ err })
    expect(sink.last().err.message).toBe(err.message)
  })

  it.each([
    '08006',
    '25006',
    '26000',
    '28P01',
    '3D000',
    '40001',
    '53300',
    '54001',
    '55P03',
    '57014',
    '58030',
    'XX001',
    'XX002',
    '42P01',
    '42703',
    '42883',
    '42804',
    '42501',
    '42P18',
  ])('keeps the driver message alone for %s', (code) => {
    const sink = capture()
    const err = Object.assign(driverError(), { code, message: 'Statement cancelled' })
    sink.log.error(err)
    expect(sink.last().err.message).toContain(err.message)
    expect(errorMessageForLog(err)).toContain(err.message)
    expect(sink.raw()).not.toContain(secret)
  })

  it.each(['42601', '42704', '54000', 'XX000', '22P02', '23505', 'P0001', 'ZZ999'])(
    'keeps a sentence without a quoted value from %s',
    (code) => {
      const sink = capture()
      const cause = Object.assign(driverError(), { code })
      const err = new Error(`Write failed: ${cause.message}`, { cause })
      sink.log.error(err)
      expect(sink.raw()).not.toContain(secret)
      expect(errorMessageForLog(err)).toBe(
        `Write failed: ${code}: notes_unique: Failed query: ${query}`
      )
    }
  )

  it.each([
    'ECONNREFUSED',
    'ECONNRESET',
    'EPIPE',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ETIMEDOUT',
    'CONNECT_TIMEOUT',
    'CONNECTION_CLOSED',
    'CONNECTION_ENDED',
    'CONNECTION_DESTROYED',
  ])('keeps the address on a %s failure', (code) => {
    const sink = capture()
    const err = Object.assign(new Error(`connect ${code} 192.0.2.1:5432`), {
      code,
      query,
      parameters: [value],
    })
    sink.log.error(err)
    expect(sink.last().err.message).toContain(err.message)
    expect(sink.raw()).not.toContain(secret)
  })

  it('drops a stack whose header continues after the message', () => {
    const sink = capture()
    const err = driverError()
    err.stack = `Error: ${err.message}\nDetail: ${secret}\n    at write (file.ts:1:2)`
    sink.log.error(err)
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err.stack).toBeUndefined()
  })

  it('recognises driver diagnostics without a severity or class name', () => {
    const sink = capture()
    const err = Object.assign(new Error(secret), {
      code: '23505',
      constraint_name: 'notes_key',
      detail: secret,
    })
    sink.log.error({ err })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err).toMatchObject({ code: '23505', constraint_name: 'notes_key' })
  })

  it('recognises SQLSTATE and severity without a driver class', () => {
    const sink = capture()
    const err = Object.assign(new Error(secret), {
      severity: 'ERROR',
      code: '23505',
      constraint: 'notes_key',
      detail: secret,
    })
    sink.log.error({ err })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err).toMatchObject({ code: '23505', constraint: 'notes_key' })
  })

  it.each(['\n', ' '])('cuts a quoted query at the params marker after %j', (separator) => {
    const sink = capture()
    const message = `Failed to fetch board: Failed query: ${query}`
    sink.log.error({ err: new Error(`${message}${separator}params: ${value}`) })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().err.message).toBe(message)
    expect(sink.last().err.stack).toContain('database-errors.test.ts')
  })

  it('cuts quoted messages logged as strings', () => {
    const sink = capture()
    sink.log.error({ err: wrapped().message }, wrapped().message)
    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).toContain('$1')
  })

  it('does not repeat the driver message on an outer error', () => {
    const sink = capture()
    const cause = driverError()
    sink.log.error(new Error(`write failed: ${cause.message}`, { cause }))
    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).toContain('22P02')
  })

  it('puts the code and constraint before long SQL and only includes the statement once', () => {
    const message = errorMessageForLog(wrapped())
    expect(message).toBe(`22P02: notes_unique: Failed query: ${query}`)
  })

  it('redacts the driver message passed alongside its error', () => {
    const sink = capture()
    const err = driverError()
    sink.log.error({ err }, err.message)
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().msg).toContain('22P02')
  })

  it('redacts the implicit message even when the message field is undefined', () => {
    const sink = capture()
    sink.log.error({ err: driverError(), msg: undefined })
    expect(sink.raw()).not.toContain(secret)
    expect(sink.last().msg).toContain('22P02')
  })

  it('keeps an explicit message field alongside the error', () => {
    const sink = capture()
    sink.log.error({ err: driverError(), msg: 'write failed' })
    expect(sink.last().msg).toBe('write failed')
    expect(sink.raw()).not.toContain(secret)
  })

  it('does not interpret text inside a driver value as a quoted query', () => {
    const sink = capture()
    const cause = new PostgresError(`invalid uuid: "Failed query: ${secret}"`)
    sink.log.error(new Error(`write failed: ${cause.message}`, { cause }))
    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).toContain('PostgresError')
  })

  it('keeps the standard cause, stack and properties for ordinary errors', () => {
    const sink = capture()
    const cause = new TypeError('bad input')
    const err = Object.assign(new Error('failed', { cause }), { code: 'EOTHER', detail: 'detail' })
    sink.log.error({ err, error: err, reason: 'timeout', cause: null })
    expect(sink.last()).toMatchObject({
      err: {
        type: 'Error',
        message: 'failed: bad input',
        stack: `${err.stack}\ncaused by: ${cause.stack}`,
        detail: 'detail',
        code: 'EOTHER',
      },
      error: { code: 'EOTHER', detail: 'detail' },
      reason: 'timeout',
      cause: null,
    })
    expect(sink.last().error).not.toHaveProperty('message')
  })

  it('redacts errors converted to authentication log arguments', () => {
    const sink = capture()
    createAuthLogger(sink.log).log('error', 'write failed', wrapped(), driverError())
    expect(sink.raw()).not.toContain(secret)
    expect(sink.raw()).toContain('22P02')
  })
})
