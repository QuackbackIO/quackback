import { describe, expect, it } from 'vitest'
import { ConflictError } from '@/lib/shared/errors'
import { rethrowSafeAiError, safeAiError } from '../safe-error'

describe('safeAiError', () => {
  it('keeps the name and source of a local TypeError', () => {
    const diagnostic = safeAiError(new TypeError('private-input'))
    expect(diagnostic).toMatchObject({
      name: 'TypeError',
      class: 'unknown',
      stack: expect.arrayContaining([expect.stringMatching(/^at .*safe-error\.test\.ts:/)]),
    })
    expect(JSON.stringify(diagnostic)).not.toContain('private-input')
  })

  it('removes the full message before selecting up to five local frames', () => {
    const error = new Error(
      'private-body\nat private1 (/private-a.ts:1:2)\n    at private2 (/private-b.ts:3:4)',
      {
        cause: new Error('private-cause'),
      }
    )
    error.stack = [
      error.toString(),
      '    at send (https://user:private-key@private.invalid/foo:1:2)',
      '    at send (//private.invalid/script.js:1:2)',
      '    at run (file:///app/run.ts?token=private-query:10:2)',
      ...[1, 2, 3, 4, 5].map((n) => `    at /app/task.ts:${n}:1`),
      'Caused by: private-cause',
    ].join('\n')
    const diagnostic = safeAiError(error)
    expect(JSON.stringify(diagnostic)).not.toContain('private')
    expect(diagnostic).toMatchObject({
      stack: [
        'at run (/app/run.ts:10:2)',
        'at /app/task.ts:1:1',
        'at /app/task.ts:2:1',
        'at /app/task.ts:3:1',
        'at /app/task.ts:4:1',
      ],
    })
  })

  it.each(['structured-output-parse-failed', 'gateway_busy', 'EPIPE'])(
    'keeps a provider name and nested machine code: %s',
    (code) => {
      expect(safeAiError({ name: 'Gateway_2', error: { code } })).toMatchObject({
        name: 'Gateway_2',
        code,
      })
    }
  )

  it.each(['x'.repeat(42), 'private detail', 'v2.bad-route_1', 'sk-testSecret123', 'AbCdEf123'])(
    'discards invalid codes: %s',
    (code) => {
      expect(safeAiError({ name: 'Bad-Name', code })).toEqual({ class: 'unknown' })
    }
  )
})

describe('rethrowSafeAiError', () => {
  function rethrown(error: unknown) {
    try {
      return rethrowSafeAiError(error)
    } catch (err) {
      return err as Error
    }
  }

  it('keeps the kind and place of a provider error, not its text', () => {
    const err = rethrown(
      Object.assign(new Error('private-text', { cause: 'private-cause' }), {
        name: 'APIError',
        status: 429,
        headers: 'private-header',
      })
    )
    expect(err).toMatchObject({ name: 'APIError', message: 'AI request failed', status: 429 })
    expect(err.stack).toMatch(/^APIError: AI request failed\n {4}at .*safe-error\.test\.ts:/)
    expect(JSON.stringify([err, err.stack, err.cause])).not.toContain('private')
  })

  it("passes the app's own errors on", () => {
    const own = new ConflictError('BUSY', 'Try again')
    expect(rethrown(own)).toBe(own)
  })
})
