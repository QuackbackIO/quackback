/**
 * The log hygiene gate's detector: which log fields it reports and which it
 * leaves alone. Redaction is asked of the real logger, so a field the logger
 * removes is never reported and one it keeps is.
 */
import { describe, it, expect } from 'vitest'
import {
  findInSource,
  isCheckedFile,
  isSensitiveName,
  survivesRedaction,
} from '../check-log-hygiene'

const fields = (code: string) => findInSource('x.ts', code).map((f) => f.field)

describe('isSensitiveName', () => {
  it('flags a sensitive word inside a longer name', () => {
    for (const name of ['userEmail', 'recipient_email', 'resetToken', 'webhook_secret', 'apiKey']) {
      expect(isSensitiveName(name), name).toBe(true)
    }
  })

  it('passes a name that says the value is derived', () => {
    for (const name of ['email_masked', 'tokenId', 'has_password', 'email_type', 'prompt_tokens']) {
      expect(isSensitiveName(name), name).toBe(false)
    }
  })

  it('reads the marker by position, so a credential named after an id is still one', () => {
    for (const name of ['idToken', 'id_token', 'provider_token', 'provider_secret', 'typeEmail']) {
      expect(isSensitiveName(name), name).toBe(true)
    }
    for (const name of ['token_id', 'emailType', 'is_token_valid', 'max_tokens', 'tokens_used']) {
      expect(isSensitiveName(name), name).toBe(false)
    }
  })

  it('passes a name that only contains a sensitive word as a substring', () => {
    expect(isSensitiveName('tokenizer')).toBe(false)
    expect(isSensitiveName('secretary')).toBe(false)
  })
})

describe('survivesRedaction', () => {
  it('follows the logger: exact names are removed, longer ones are kept', () => {
    expect(survivesRedaction(['email'])).toBe(false)
    expect(survivesRedaction(['user', 'email'])).toBe(false)
    expect(survivesRedaction(['userEmail'])).toBe(true)
    expect(survivesRedaction(['a', 'b', 'email'])).toBe(true)
  })
})

describe('findInSource', () => {
  it('reports a field whose name carries a sensitive word', () => {
    expect(fields(`log.info({ userEmail: u.address }, 'x')`)).toEqual(['userEmail'])
    expect(fields(`log.warn({ reset_token: t }, 'x')`)).toEqual(['reset_token'])
    expect(fields(`log.warn({ id_token: t, provider_secret: s }, 'x')`)).toEqual([
      'id_token',
      'provider_secret',
    ])
  })

  it('reports a shorthand field', () => {
    expect(fields(`log.info({ recipientEmail }, 'x')`)).toEqual(['recipientEmail'])
  })

  it('reports a neutral field assigned from a sensitive name', () => {
    expect(fields(`log.info({ sender: senderEmail }, 'x')`)).toEqual(['sender'])
    expect(fields(`log.info({ to: input.email ?? null }, 'x')`)).toEqual(['to'])
  })

  it('reports a field in a call that spans lines, with its own line', () => {
    const found = findInSource(
      'x.ts',
      `this.logger.error(\n  {\n    err,\n    sessionToken: s,\n  },\n  'x'\n)`
    )
    expect(found).toEqual([{ file: 'x.ts', line: 4, field: 'sessionToken' }])
  })

  it('reports a field nested deeper than the logger reaches', () => {
    expect(fields(`log.info({ a: { b: { email: e } } }, 'x')`)).toEqual(['email'])
  })

  it('passes a field the logger removes', () => {
    expect(fields(`log.info({ email, token: t, user: { email: e } }, 'x')`)).toEqual([])
  })

  it('passes a masked, hashed or counted value', () => {
    expect(fields(`log.info({ email_masked: safeEmail(email) }, 'x')`)).toEqual([])
    expect(fields(`log.info({ recipient: safeEmail(user.email) }, 'x')`)).toEqual([])
    expect(fields(`log.info({ emails: data.emails.length }, 'x')`)).toEqual([])
    expect(fields(`log.info({ secret: !!cfg.secret, mode: 'token' }, 'x')`)).toEqual([])
    expect(fields(`log.info({ email_domain: domain, token_id: id }, 'x')`)).toEqual([])
  })

  it('ignores console and calls that are not log calls', () => {
    expect(fields(`console.error({ userEmail: e })`)).toEqual([])
    expect(fields(`send({ userEmail: e })`)).toEqual([])
    expect(fields(`toast.success('saved')`)).toEqual([])
  })
})

describe('isCheckedFile', () => {
  it('covers app and package source, not tests or e2e', () => {
    expect(isCheckedFile('apps/web/src/lib/server/x.ts')).toBe(true)
    expect(isCheckedFile('packages/email/src/index.ts')).toBe(true)
    expect(isCheckedFile('apps/web/src/lib/server/__tests__/x.test.ts')).toBe(false)
    expect(isCheckedFile('apps/web/e2e/tests/x.spec.ts')).toBe(false)
    expect(isCheckedFile('apps/web/scripts/x.ts')).toBe(false)
  })
})
