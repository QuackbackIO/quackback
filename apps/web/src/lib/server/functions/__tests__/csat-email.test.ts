/**
 * CSAT-over-email token mint/verify round trip + the token-authorized record
 * fn (support platform's CSAT-over-email extension). The public `/csat`
 * route has no session — the signed token is the sole credential — so this
 * pins the HMAC scheme's correctness (valid/tampered/expired) and the
 * record-via-token wiring (rating, latest-wins comment, failure handling).
 * Also home to the CSAT_FACES parity check against packages/email's own
 * duplicated literal (see that describe block's own doc).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ConversationId, PrincipalId } from '@quackback/ids'

let secretKey = 'test-secret-key-csat-email-0123456789'
vi.mock('@/lib/server/config', () => ({
  config: {
    get secretKey() {
      return secretKey
    },
  },
}))

// createServerFn → directly-callable fn, with the real zod validator applied
// (mirrors assistant-tools-analytics.test.ts).
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const recordCsat = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  recordCsat,
  CSAT_CONVERSATION_OPEN: 'CSAT_CONVERSATION_OPEN',
}))

const readCsatRatingState = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/conversation/csat-request.service', () => ({
  readCsatRatingState,
}))

import { getCsatEmailStateFn, recordCsatViaTokenFn } from '../csat-email'
import { mintCsatEmailToken } from '@/lib/server/domains/conversation/csat-email-token'
import { CSAT_FACES } from '@/lib/shared/db-types'
import { CSAT_REQUEST_EMAIL_FACES } from '@quackback/email'

const conversationId = 'conversation_1' as ConversationId
const principalId = 'principal_visitor' as PrincipalId

beforeEach(() => {
  vi.clearAllMocks()
  secretKey = 'test-secret-key-csat-email-0123456789'
})

describe('mintCsatEmailToken / recordCsatViaTokenFn round trip', () => {
  it('records the rating via a freshly minted token', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)

    const result = await recordCsatViaTokenFn({ data: { token, rating: 4 } })

    expect(result).toEqual({ success: true })
    expect(recordCsat).toHaveBeenCalledTimes(1)
    const [convArg, ratingArg, commentArg, actorArg] = recordCsat.mock.calls[0]!
    expect(convArg).toBe(conversationId)
    expect(ratingArg).toBe(4)
    expect(commentArg).toBeUndefined()
    // The token's own principal, visitor-scoped — the same construction the
    // workflow engine's record_csat action uses (see workflow.engine.ts's
    // visitorActor).
    expect(actorArg).toMatchObject({ principalId, principalType: 'anonymous', role: null })
  })

  it('records a follow-up comment through the same fn, without a rating', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)

    const result = await recordCsatViaTokenFn({
      data: { token, comment: 'Great support!' },
    })

    expect(result).toEqual({ success: true })
    expect(recordCsat).toHaveBeenCalledWith(
      conversationId,
      undefined,
      'Great support!',
      expect.anything(),
      { allowChange: true }
    )
  })

  it('is idempotent: re-clicking the same rating link re-records without erroring', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)

    await recordCsatViaTokenFn({ data: { token, rating: 5 } })
    const result = await recordCsatViaTokenFn({ data: { token, rating: 5 } })

    expect(result).toEqual({ success: true })
    expect(recordCsat).toHaveBeenCalledTimes(2)
  })

  it('rejects a tampered token (flipped signature byte)', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    const lastChar = token.at(-1)!
    const flipped = lastChar === 'A' ? 'B' : 'A'
    const tampered = token.slice(0, -1) + flipped

    const result = await recordCsatViaTokenFn({ data: { token: tampered, rating: 4 } })
    expect(result).toEqual({ success: false, error: 'invalid' })
    expect(recordCsat).not.toHaveBeenCalled()
  })

  it('rejects an expired token', async () => {
    const token = mintCsatEmailToken(conversationId, principalId, -1000)
    const result = await recordCsatViaTokenFn({ data: { token, rating: 4 } })
    expect(result).toEqual({ success: false, error: 'invalid' })
    expect(recordCsat).not.toHaveBeenCalled()
  })

  it('rejects a token signed under a different secret', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    secretKey = 'a-completely-different-secret-key-value'
    const result = await recordCsatViaTokenFn({ data: { token, rating: 4 } })
    expect(result).toEqual({ success: false, error: 'invalid' })
  })

  it('rejects a malformed token string without crashing', async () => {
    const result = await recordCsatViaTokenFn({ data: { token: 'not-a-real-token', rating: 4 } })
    expect(result).toEqual({ success: false, error: 'invalid' })
  })

  it('reports a failure (rather than throwing) when recordCsat itself rejects', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockRejectedValue(new Error('conversation not found'))

    const result = await recordCsatViaTokenFn({ data: { token, rating: 4 } })
    expect(result).toEqual({ success: false, error: 'failed' })
  })

  it('answers open when the conversation was reopened after the email went out', async () => {
    const { ConflictError } = await import('@/lib/shared/errors')
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockRejectedValue(
      new ConflictError('CSAT_CONVERSATION_OPEN', 'This conversation is still open.')
    )

    const result = await recordCsatViaTokenFn({ data: { token, rating: 4 } })
    expect(result).toEqual({ success: false, error: 'open' })
  })
})

describe('the emailed link may change the rating', () => {
  it('records with the change option, which only the link passes', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)
    await recordCsatViaTokenFn({ data: { token, rating: 1 } })
    expect(recordCsat.mock.calls[0]![4]).toEqual({ allowChange: true })
  })
})

describe('a comment from the page never carries a rating', () => {
  it('drops a rating sent with a comment, so a stale page cannot undo a change', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)
    await recordCsatViaTokenFn({ data: { token, rating: 5, comment: 'Thanks' } })
    expect(recordCsat.mock.calls[0]![1]).toBeUndefined()
    expect(recordCsat.mock.calls[0]![2]).toBe('Thanks')
  })

  it('accepts a comment with no rating, and refuses a call with neither', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    recordCsat.mockResolvedValue(undefined)
    expect(await recordCsatViaTokenFn({ data: { token, comment: 'Thanks' } })).toEqual({
      success: true,
    })
    await expect(recordCsatViaTokenFn({ data: { token } })).rejects.toThrow()
  })
})

describe('getCsatEmailStateFn (what the page shows when it opens; writes nothing)', () => {
  it('a bad or expired token is invalid without reading the conversation', async () => {
    const expired = mintCsatEmailToken(conversationId, principalId, -1000)
    expect(await getCsatEmailStateFn({ data: { token: expired } })).toEqual({ state: 'invalid' })
    expect(await getCsatEmailStateFn({ data: { token: 'nope' } })).toEqual({ state: 'invalid' })
    expect(readCsatRatingState).not.toHaveBeenCalled()
  })

  it('reads the rating and comment for the token conversation and customer', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    readCsatRatingState.mockResolvedValue({ closed: true, rating: 4, comment: 'Nice' })
    expect(await getCsatEmailStateFn({ data: { token } })).toEqual({
      state: 'ready',
      rating: 4,
      comment: 'Nice',
    })
    expect(readCsatRatingState).toHaveBeenCalledWith(conversationId, principalId)
    expect(recordCsat).not.toHaveBeenCalled()
  })

  it('an open conversation says so before anyone picks a rating', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    readCsatRatingState.mockResolvedValue({ closed: false, rating: null, comment: null })
    expect(await getCsatEmailStateFn({ data: { token } })).toEqual({ state: 'open' })
  })

  it('a conversation that is gone, or not this customer, is invalid', async () => {
    const token = mintCsatEmailToken(conversationId, principalId)
    readCsatRatingState.mockResolvedValue(null)
    expect(await getCsatEmailStateFn({ data: { token } })).toEqual({ state: 'invalid' })
  })
})

/**
 * packages/email's csat-request template hardcodes its own 5-emoji literal
 * (that package has no dependency on @quackback/db, so it can't import the
 * canonical CSAT_FACES — see the template's own doc comment) with nothing at
 * either end tying it back to packages/db's CSAT_FACES (packages/db/src/
 * types.ts) — the ORDER (worst to best) and the exact emoji both have to stay
 * byte-for-byte in sync with the in-app rendering (block-affordance.tsx,
 * message-bubble.tsx, ...) and with rating 1..5 elsewhere in the codebase
 * (workflow-graph.ts's RATING_KEYS zip, block-reply.ts). A hand-edit to
 * either literal alone would silently desync them; this asserts deep
 * equality so drift fails CI instead.
 */
describe('CSAT_FACES parity (packages/db <-> packages/email)', () => {
  it('the csat-request email template mirrors the canonical CSAT_FACES, in the same order', () => {
    expect(CSAT_REQUEST_EMAIL_FACES).toEqual(CSAT_FACES)
  })
})
