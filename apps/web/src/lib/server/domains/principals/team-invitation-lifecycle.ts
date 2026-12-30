import type { InviteId } from '@quackback/ids'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { db, invitation, and, eq, gt, sql } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { assertInviteGrant, type TeamGranter } from './team-invitation'
import {
  assertTeamInvitesAllowed,
  forgetTeamInviteSend,
  recordTeamInviteSends,
} from './team-invite-limit'
import { sendInvitationEmail } from '@quackback/email'
import { getBaseUrl } from '@/lib/server/config'
import {
  INVITATION_EXPIRY_MS,
  generateInvitationMagicLink,
  appendInviteMagicLinkToken,
  removeInviteMagicLinkToken,
} from '@/lib/server/functions/invitation-magic-link'

const log = logger.child({ component: 'team-invitation' })

export async function cancelTeamInvitation(invitationId: InviteId) {
  const invitationRecord = await db.query.invitation.findFirst({
    where: and(
      eq(invitation.id, invitationId),
      eq(invitation.status, 'pending'),
      eq(invitation.kind, 'team')
    ),
  })

  if (!invitationRecord) {
    throw new NotFoundError('INVITATION_NOT_FOUND', 'Invitation not found')
  }

  // A concurrent acceptance must win over cancellation. Return a conflict
  // if the invitation changed since the original lookup.
  const cancelled = await db
    .update(invitation)
    .set({ status: 'canceled' })
    .where(
      and(
        eq(invitation.id, invitationId),
        eq(invitation.kind, 'team'),
        eq(invitation.status, 'pending')
      )
    )
    .returning({ id: invitation.id, magicLinkTokens: invitation.magicLinkTokens })

  if (cancelled.length === 0) {
    throw new ConflictError(
      'INVITATION_NOT_PENDING',
      'Invitation is no longer pending — refresh and try again'
    )
  }
  // A pending team invite holds a seat.
  const { invalidatePlanLimits } =
    await import('@/lib/server/domains/plan-limits/plan-limits.cache')
  await invalidatePlanLimits()

  // Invalidate every link this invite ever minted, so a cancelled invite
  // can't sign anyone in. Revoking the full set (returned atomically by the
  // status flip) closes the resend/copy/worker-restart windows where a
  // single rotating pointer could leave a token live but untracked.
  const { revokeMagicLinkTokens } = await import('@/lib/server/auth/magic-link-mint')
  await revokeMagicLinkTokens(cancelled[0].magicLinkTokens)

  log.info({ invitation_id: invitationId }, 'invitation canceled')
  return { invitationId }
}

export async function resendTeamInvitation(
  invitationId: InviteId,
  granter: TeamGranter,
  workspaceName: string
) {
  const invitationRecord = await db.query.invitation.findFirst({
    where: and(
      eq(invitation.id, invitationId),
      eq(invitation.status, 'pending'),
      eq(invitation.kind, 'team')
    ),
  })

  if (!invitationRecord) {
    throw new NotFoundError('INVITATION_NOT_FOUND', 'Invitation not found')
  }

  // A resend may issue a fresh sign-in link. Enforce the same grant
  // ceiling as creating an invitation before extending or minting it.
  await assertInviteGrant(
    invitationRecord.role === 'admin' ? 'admin' : 'member',
    invitationRecord.roleId ?? undefined,
    granter
  )

  // Claim-then-send ordering — see resendPortalInviteFn for the
  // full rationale. Mint the magic link AFTER the UPDATE succeeds
  // so a concurrent accept/cancel during the SMTP window can't
  // leak a live link for a row the server now considers terminal.
  // The UPDATE WHERE pins both status='pending' AND expiresAt > now()
  // so neither a terminal-state flip nor an expiry that landed
  // between SELECT and UPDATE can be silently extended.
  //
  // A resend is an email like any other, so the claim is also where it takes
  // its place in the daily limit.
  const sentAt = await db.transaction(async (tx) => {
    await assertTeamInvitesAllowed(tx, 1)
    const resendNow = new Date()
    const [claimed] = await tx
      .update(invitation)
      .set({
        // Never the instant of this invitation's last send: each email needs a
        // record of its own.
        lastSentAt: sql`greatest(${resendNow.toISOString()}::timestamptz, ${invitation.lastSentAt} + interval '1 millisecond')`,
        expiresAt: new Date(resendNow.getTime() + INVITATION_EXPIRY_MS),
      })
      .where(
        and(
          eq(invitation.id, invitationId),
          eq(invitation.kind, 'team'),
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, resendNow)
        )
      )
      .returning({ lastSentAt: invitation.lastSentAt })
    if (!claimed?.lastSentAt) {
      throw new ConflictError(
        'INVITATION_NOT_PENDING',
        'Invitation is no longer pending — refresh and try again'
      )
    }
    await recordTeamInviteSends(tx, [invitationId], claimed.lastSentAt)
    return claimed.lastSentAt
  })

  try {
    const resent = await sendResentInvitation(invitationRecord, granter, workspaceName)
    // With email off or no provider there is only a link to copy.
    if (!resent.emailSent) await forgetTeamInviteSend(invitationId, sentAt)
    return resent
  } catch (error) {
    // No email went out, so it does not use up a place in the daily limit.
    await forgetTeamInviteSend(invitationId, sentAt)
    throw error
  }
}

/** Mint a claimed resend's link and email it. Throws when the send fails. */
async function sendResentInvitation(
  invitationRecord: { id: string; email: string; name: string | null },
  granter: TeamGranter,
  workspaceName: string
) {
  const invitationId = invitationRecord.id as InviteId

  // Generate a new magic link and add it to the invite's token set. Prior
  // tokens are left intact (resend is additive, not destructive) — both the
  // old and new links work until the invite is accepted, cancelled, or
  // expires. The token is recorded the moment it's minted, so even if the
  // send below fails or the worker restarts, cancellation still revokes it.
  const portalUrl = getBaseUrl()
  const callbackURL = `/complete-signup/${invitationId}`
  const minted = await generateInvitationMagicLink(invitationRecord.email, callbackURL, portalUrl)
  const { url: inviteLink, token: magicLinkToken } = minted

  const { revokeMagicLinkToken } = await import('@/lib/server/auth/magic-link-mint')
  if (!(await appendInviteMagicLinkToken(invitationId, magicLinkToken))) {
    await revokeMagicLinkToken(magicLinkToken) // invite no longer pending; drop it
    throw new ConflictError(
      'INVITATION_NOT_PENDING',
      'Invitation is no longer pending — refresh and try again'
    )
  }

  let result: Awaited<ReturnType<typeof sendInvitationEmail>>
  try {
    const { sealedRecipient } = await import('@/lib/server/email/recipient')
    result = await sendInvitationEmail({
      to: sealedRecipient(minted),
      invitedByName: granter.name,
      inviteeName: invitationRecord.name || undefined,
      workspaceName: workspaceName,
      inviteLink,
      copy: await (
        await import('@/lib/server/domains/onboarding/onboarding-email-copy')
      ).invitationCopyInMainLanguage(granter.name, invitationRecord.name, workspaceName),
    })
  } catch (sendError) {
    // The new link never went out — drop it from the set and revoke it.
    await removeInviteMagicLinkToken(invitationId, magicLinkToken)
    throw sendError
  }

  log.info({ invitation_id: invitationId, sent: result.sent }, 'invitation resent')
  return {
    invitationId,
    emailSent: result.sent,
    inviteLink: !result.sent ? inviteLink : undefined,
  }
}
