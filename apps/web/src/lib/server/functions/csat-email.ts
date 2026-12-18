/**
 * CSAT-over-email (support platform's CSAT-over-email extension): the
 * token-authorized fns the public `/csat` route calls. NOT `requireAuth`-gated
 * — a visitor clicks these links from their inbox with no session, so the
 * token itself is the sole credential (mirrors unsubscribe's
 * `processUnsubscribeTokenFn` — a plain, unauthenticated server fn that
 * trusts a signed/looked-up token instead of a session).
 *
 * The token scheme itself (mint + verify, node `crypto`) lives in
 * `@/lib/server/domains/conversation/csat-email-token` — NOT here, because a
 * server-fn module is client-visible and a top-level node built-in import
 * here leaks `crypto` into the browser bundle and crashes hydration. This
 * file only dynamically imports the verifier inside its handlers.
 *
 * Recording is deliberately split from page load: `getCsatEmailStateFn`
 * is the read-only check the route's loader runs (safe against mail-scanner
 * link prefetch — corporate email security products crawl every link in an
 * email, and a loader that wrote the rating would let a scanner silently
 * submit a CSAT score). `recordCsatViaTokenFn` only
 * ever runs from an explicit click on the rendered page.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { Actor } from '@/lib/server/policy/types'
import { logger } from '@/lib/server/logger'
import { ConflictError } from '@/lib/shared/errors'
import type { CsatEmailTokenClaims } from '@/lib/server/domains/conversation/csat-email-token'

const log = logger.child({ component: 'csat-email' })

/** The token's principal, as the visitor-scoped Actor `recordCsat` requires —
 *  the identical construction workflow.engine.ts's `visitorActor` uses for the
 *  engine's own `record_csat` action (not imported: that one is private to
 *  its module), so a CSAT-over-email submission is authorized exactly the way
 *  an in-app rating is. */
function visitorActorFromClaims(claims: CsatEmailTokenClaims): Actor {
  return {
    principalId: claims.principalId,
    role: null,
    principalType: 'anonymous',
    segmentIds: new Set(),
  }
}

/** `open`: the conversation was reopened after the email went out (a reply,
 *  or a teammate), and a rating is only taken once it is resolved again. */
export type CsatEmailResult =
  { success: true } | { success: false; error: 'invalid' | 'open' | 'failed' }

/** What the page shows when it opens. */
export type CsatEmailState =
  | { state: 'invalid' }
  | { state: 'open' }
  | { state: 'ready'; rating: number | null; comment: string | null }

/**
 * Read-only state for the `/csat` route's loader: is this link still good,
 * is the conversation closed, and what rating and comment are on file?
 * Writes NOTHING: the loader runs on a bare GET, which mail scanners trigger
 * by prefetching links (see the module doc). The page records only when the
 * person presses its button.
 */
export const getCsatEmailStateFn = createServerFn({ method: 'GET' })
  .validator(z.object({ token: z.string().min(1) }))
  .handler(async ({ data }): Promise<CsatEmailState> => {
    const { verifyCsatEmailToken } =
      await import('@/lib/server/domains/conversation/csat-email-token')
    const claims = verifyCsatEmailToken(data.token)
    if (!claims) return { state: 'invalid' }
    const { readCsatRatingState } =
      await import('@/lib/server/domains/conversation/csat-request.service')
    const found = await readCsatRatingState(claims.conversationId, claims.principalId)
    if (!found) return { state: 'invalid' }
    if (!found.closed) return { state: 'open' }
    return { state: 'ready', rating: found.rating, comment: found.comment }
  })

const recordCsatViaTokenSchema = z
  .object({
    token: z.string().min(1),
    /** Sent with "Send rating"; a comment leaves it out. */
    rating: z.number().int().min(1).max(5).optional(),
    /** Present only on the thank-you view's optional comment submit. */
    comment: z.string().max(2000).optional(),
  })
  .refine((d) => d.rating !== undefined || !!d.comment?.trim(), {
    message: 'A rating or a comment is required',
  })

/**
 * Record a rating (and optionally a comment) via a CSAT-over-email token:
 * called when the `/csat` page's "Send rating" button is pressed, and again
 * with a `comment` from the thank-you view. Never called from a loader (see
 * the module doc's scanner rationale). The link may change the rating: a
 * later send replaces the score (recordCsat's `allowChange`), and sending the
 * same rating again changes nothing.
 */
export const recordCsatViaTokenFn = createServerFn({ method: 'POST' })
  .validator(recordCsatViaTokenSchema)
  .handler(async ({ data }): Promise<CsatEmailResult> => {
    const { verifyCsatEmailToken } =
      await import('@/lib/server/domains/conversation/csat-email-token')
    const claims = verifyCsatEmailToken(data.token)
    if (!claims) {
      log.debug('csat email token invalid or expired')
      return { success: false, error: 'invalid' }
    }
    try {
      const { recordCsat } = await import('@/lib/server/domains/conversation/conversation.service')
      await recordCsat(
        claims.conversationId,
        // A comment never carries a rating: the page sending it may hold one
        // changed since in another tab, and recordCsat keeps what is on file.
        data.comment?.trim() ? undefined : data.rating,
        data.comment,
        visitorActorFromClaims(claims),
        // The link may correct a mis-tap; the widget and workflows keep first-wins.
        { allowChange: true }
      )
      return { success: true }
    } catch (err) {
      const { CSAT_CONVERSATION_OPEN } =
        await import('@/lib/server/domains/conversation/conversation.service')
      if (err instanceof ConflictError && err.code === CSAT_CONVERSATION_OPEN) {
        log.debug({ conversationId: claims.conversationId }, 'csat email rating refused: open')
        return { success: false, error: 'open' }
      }
      log.error({ err }, 'record csat via email token failed')
      return { success: false, error: 'failed' }
    }
  })
