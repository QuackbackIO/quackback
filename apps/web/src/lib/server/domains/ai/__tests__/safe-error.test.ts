import { describe, expect, it } from 'vitest'
import { safeAiError } from '../safe-error'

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

  it('keeps an unfamiliar provider name and nested machine code', () => {
    expect(safeAiError({ name: 'Gateway_2', error: { code: 'v2.bad-route_1' } })).toMatchObject({
      class: 'unknown',
      name: 'Gateway_2',
      code: 'v2.bad-route_1',
    })
  })

  it.each(['x'.repeat(65), 'private detail'])('discards invalid codes: %s', (code) => {
    expect(safeAiError({ name: 'Bad-Name', code })).toEqual({ class: 'unknown' })
  })
})
