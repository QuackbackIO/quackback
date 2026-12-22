/**
 * Server functions for portal email invites.
 *
 * Provides admin-only operations for sending, cancelling, resending, and
 * listing portal-access invitations, plus the invitee-facing accept function.
 * A portal invite lets an admin grant a specific person access to a private
 * portal without adding them to the team.
 *
 * The accept flow (magic-link callback) calls acceptPortalInviteFn from the
 * portal-invite.$inviteId route.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { InviteId, UserId } from '@quackback/ids'
import { db, invitation, principal, eq, and, gt, sql } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'
import { actorFromAuth, recordAuditEvent } from '@/lib/server/audit/log'
import { getSession } from '@/lib/server/auth/session'
import { logger } from '@/lib/server/logger'
import { NotFoundError, UnauthorizedError } from '@/lib/shared/errors'

import { sendPortalInviteSchema } from '@/lib/shared/schemas/portal-invitation'
const log = logger.child({ component: 'portal-invites' })
const portalInviteByIdSchema = z.object({ inviteId: z.string() })

export const sendPortalInviteFn = createServerFn({ method: 'POST' })
  .validator(sendPortalInviteSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { inviteCustomers } = await import('@/lib/server/domains/principals/portal-invitations')
    return inviteCustomers(data, { auth, actor: actorFromAuth(auth), headers: getRequestHeaders() })
  })

export const cancelPortalInviteFn = createServerFn({ method: 'POST' })
  .validator(portalInviteByIdSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { cancelPortalInvitation } =
      await import('@/lib/server/domains/principals/portal-invitations')
    return cancelPortalInvitation(data.inviteId as InviteId, {
      auth,
      actor: actorFromAuth(auth),
      headers: getRequestHeaders(),
    })
  })

export const resendPortalInviteFn = createServerFn({ method: 'POST' })
  .validator(portalInviteByIdSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { resendPortalInvitation } =
      await import('@/lib/server/domains/principals/portal-invitations')
    return resendPortalInvitation(data.inviteId as InviteId, {
      auth,
      actor: actorFromAuth(auth),
      headers: getRequestHeaders(),
    })
  })

export const fetchPortalInvitesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const { recentPortalInvitations } =
    await import('@/lib/server/domains/principals/portal-invitations')
  return recentPortalInvitations()
})

export const getPortalInviteLinkFn = createServerFn({ method: 'POST' })
  .validator(portalInviteByIdSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { portalInvitationLink } =
      await import('@/lib/server/domains/principals/portal-invitations')
    return portalInvitationLink(data.inviteId as InviteId, {
      auth,
      actor: actorFromAuth(auth),
      headers: getRequestHeaders(),
    })
  })
// acceptPortalInviteFn
// ---------------------------------------------------------------------------

/**
 * Discriminated result from acceptPortalInviteFn.
 *
 * The route renders a user-facing message for every non-accepted state;
 * on `accepted` it redirects to `/` so the portal gate grants entry.
 */
export type AcceptPortalInviteResult =
  | { status: 'accepted'; alreadyAccepted: boolean }
  | { status: 'canceled' }
  | { status: 'expired' }
  | { status: 'mismatch' }
  | { status: 'email_not_verified' }

/**
 * Accept a portal-access invitation for the currently signed-in user.
 *
 * Requires an authenticated session (any role — the invitee just signed in
 * via the magic-link and may not yet have a principal record).
 *
 * Validates the invite and returns a discriminated result:
 *   - `accepted`  — invite was pending + email matched → status set to accepted.
 *   - `accepted` (alreadyAccepted) — idempotent re-visit; no second audit event.
 *   - `canceled`  — invite was revoked before the invitee clicked.
 *   - `expired`   — invite's expiresAt is in the past.
 *   - `mismatch`  — session email does not match the invite email (case-insensitive).
 *
 * Throws on missing session (unauthenticated) or invite not found. A held
 * invite (over the daily invitation limit, not emailed yet) is not found: it
 * has no link, and it cannot be accepted before it is sent.
 */
export const acceptPortalInviteFn = createServerFn({ method: 'POST' })
  .validator(portalInviteByIdSchema)
  .handler(async ({ data }): Promise<AcceptPortalInviteResult> => {
    const inviteId = data.inviteId as InviteId
    const headers = getRequestHeaders()

    log.debug({ invite_id: inviteId }, 'accept portal invite')

    // Portal invitees may not have a principal record yet — use getSession()
    // directly instead of requireAuth() to avoid the principal existence check.
    const session = await getSession()
    if (!session?.user) {
      throw new UnauthorizedError('Authentication required')
    }

    const sessionEmail = session.user.email?.toLowerCase()
    if (!sessionEmail) {
      throw new Error('Session has no email address')
    }

    const inv = await db.query.invitation.findFirst({
      where: and(eq(invitation.id, inviteId), eq(invitation.kind, 'portal')),
    })

    // A held invite has not been sent: to the invitee it does not exist yet.
    if (!inv || inv.status === 'held') {
      throw new NotFoundError('PORTAL_INVITE_NOT_FOUND', 'PORTAL_INVITE_NOT_FOUND')
    }

    // Email mismatch — check first, before any status short-circuit, so a
    // caller signed in as the wrong account always gets `mismatch` regardless
    // of whether the invite has already been accepted.
    if (inv.email.toLowerCase() !== sessionEmail) {
      log.warn({ invite_id: inviteId }, 'accept portal invite email mismatch')
      return { status: 'mismatch' }
    }

    // Idempotent: already accepted — no second audit event, no further checks.
    // Runs BEFORE the emailVerified guard: the invite is already consumed,
    // so the verification-time concerns below ("(b) attacker pre-registers
    // and consumes the invite") don't apply — re-visits cannot re-consume
    // an accepted row. Putting alreadyAccepted first means a returning user
    // whose emailVerified flag was cleared (OAuth reconnection, etc.) still
    // sees the accepted state instead of being bounced to "verify email".
    if (inv.status === 'accepted') {
      log.debug({ invite_id: inviteId }, 'portal invite already accepted')
      return { status: 'accepted', alreadyAccepted: true }
    }

    // Reject unverified-email callers before any state mutation or audit.
    // Two failure modes prevented:
    //   (a) A legit user with an unverified address accepts and is then stuck
    //       because the portal gate requires emailVerified=true.
    //   (b) An attacker who pre-registered the victim's address (unverified)
    //       could otherwise accept the invite under their session, polluting
    //       the audit log and marking the invite consumed before the real
    //       owner clicks the link.
    if (!session.user.emailVerified) {
      log.warn({ invite_id: inviteId }, 'accept portal invite, email not verified')
      return { status: 'email_not_verified' }
    }

    if (inv.status === 'canceled') {
      log.debug({ invite_id: inviteId }, 'portal invite is canceled')
      return { status: 'canceled' }
    }

    if (new Date(inv.expiresAt) < new Date()) {
      log.debug({ invite_id: inviteId }, 'portal invite is expired')
      return { status: 'expired' }
    }

    // All checks passed — accept the invite atomically.
    //
    // The WHERE clause serializes the final state mutation across
    // concurrent callers. Between the initial read above and this
    // UPDATE, another caller could have accepted, an admin could have
    // canceled, or the sweep could have flipped the row to expired.
    // Pinning status='pending' + expires_at > now() + email match in
    // the predicate makes the write a no-op in those races. RETURNING
    // surfaces zero-row outcomes; we then re-read to report the
    // actual terminal state and skip the audit event.
    const updated = await db
      .update(invitation)
      .set({ status: 'accepted' })
      .where(
        and(
          eq(invitation.id, inviteId),
          eq(invitation.kind, 'portal'),
          eq(invitation.status, 'pending'),
          sql`lower(${invitation.email}) = ${sessionEmail}`,
          gt(invitation.expiresAt, new Date())
        )
      )
      .returning()

    if (updated.length === 0) {
      // Concurrent state change. Re-read to determine what won.
      const fresh = await db.query.invitation.findFirst({
        where: and(eq(invitation.id, inviteId), eq(invitation.kind, 'portal')),
      })
      if (!fresh || fresh.status === 'held') {
        // Gone (vanishingly rare: a hard delete), or back to held because its
        // email could not be sent. Either way there is no invite to accept.
        throw new NotFoundError('PORTAL_INVITE_NOT_FOUND', 'PORTAL_INVITE_NOT_FOUND')
      }
      log.debug(
        {
          invite_id: inviteId,
          status: fresh.status,
          expired: new Date(fresh.expiresAt) < new Date(),
        },
        'accept portal invite toctou, terminal state'
      )
      if (fresh.status === 'accepted') {
        return { status: 'accepted', alreadyAccepted: true }
      }
      if (fresh.status === 'canceled') {
        return { status: 'canceled' }
      }
      // Still 'pending' but the expires_at predicate rejected → must be expired.
      return { status: 'expired' }
    }

    // Build a minimal actor from the session for the audit row.
    const principalRecord = await db.query.principal.findFirst({
      where: eq(principal.userId, session.user.id as UserId),
      columns: { id: true, role: true, type: true },
    })
    const actor = {
      userId: session.user.id as UserId,
      email: session.user.email,
      role: principalRecord?.role ?? 'user',
    }

    await recordAuditEvent({
      event: 'portal.invite.accepted',
      actor,
      headers,
      target: { type: 'invitation', id: inviteId },
      after: { email: inv.email, kind: 'portal' },
    })

    // Accepted — revoke every token in the set so no other emailed/copied link
    // for this invite can still sign anyone in. The link just used was consumed
    // by the magic-link verify; siblings from resends/copies would otherwise
    // stay live until their 30-day expiry. Best-effort: the accept is already
    // committed, so a cleanup failure must not fail the request (the stray
    // tokens still expire with the invite).
    try {
      const { revokeMagicLinkTokens } = await import('@/lib/server/auth/magic-link-mint')
      await revokeMagicLinkTokens(updated[0].magicLinkTokens)
    } catch (revokeError) {
      log.error({ err: revokeError }, 'portal invite token revoke failed')
    }

    log.info({ invite_id: inviteId }, 'portal invite accepted')
    return { status: 'accepted', alreadyAccepted: false }
  })
