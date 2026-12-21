/**
 * Sending the portal invitations that were held over the daily invitation
 * limit (`portal-invite-limit.ts`), and the `portal-invite-release` job that
 * does it on a schedule.
 *
 * The schedule is inert unless this workspace has a held invitation, so a
 * workspace with no limit (the default) never enqueues a run.
 */
import { sendPortalInviteEmail } from '@quackback/email'
import { db, and, asc, eq, gt, inArray, invitation } from '@/lib/server/db'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { revokeMagicLinkToken } from '@/lib/server/auth/magic-link-mint'
import { getBaseUrl } from '@/lib/server/config'
import { recipientEmailLocale } from '@/lib/server/email/email-locale'
import { sealedRecipient } from '@/lib/server/email/recipient'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { migrationAppliedIn } from '@/lib/server/fleet/schema-floor'
import {
  appendInviteMagicLinkToken,
  removeInviteMagicLinkToken,
} from '@/lib/server/functions/invitation-magic-link'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { logger } from '@/lib/server/logger'
import { safeEmail } from '@/lib/shared/utils/string'
import {
  PORTAL_INVITE_EXPIRY_MS,
  invitesSentInLastDay,
  lockInviteAllowance,
} from './portal-invite-limit'
import { mintPortalInviteMagicLink } from './portal-invitations'

const log = logger.child({ component: 'portal-invites' })

/** The migration that adds `invitation.held_message`, which a release reads. */
export const HELD_INVITES_REQUIRE_MIGRATION = '0375_invitation_held_message'

/** The most held invitations one release run sends. */
const HELD_RELEASE_BATCH = 200

/** A release run stops sending after this many emails in a row have failed. */
const HELD_RELEASE_MAX_FAILURES_IN_A_ROW = 3

/**
 * Send the held portal invitations the daily limit has room for, oldest first.
 * With no limit, every held invitation goes, up to `HELD_RELEASE_BATCH` a run.
 *
 * Flip, then send. One transaction under the allowance lock counts what was
 * sent, takes the oldest held rows that fit and marks them `pending` with
 * `last_sent_at` set, so they count against the limit from that moment and a
 * second run, here or in another process, cannot take the same rows. The link
 * and the email of each follow outside the lock. An invitation whose email
 * fails goes back to `held` exactly as it was, giving its place back, and a
 * later run sends it.
 *
 * Returns how many were sent and how many failed.
 */
export async function releaseHeldPortalInvitations(): Promise<{
  released: number
  failed: number
}> {
  const { portalInvitesPerDay: limit } = await getTierLimits()

  const { claimedAt, claimed } = await db.transaction(async (tx) => {
    await lockInviteAllowance(tx)
    const at = new Date()
    const room =
      limit === null
        ? HELD_RELEASE_BATCH
        : Math.min(HELD_RELEASE_BATCH, limit - (await invitesSentInLastDay(tx, at)))
    if (room <= 0) return { claimedAt: at, claimed: [] }

    const due = await tx
      .select({ id: invitation.id, expiresAt: invitation.expiresAt })
      .from(invitation)
      .where(
        and(
          eq(invitation.kind, 'portal'),
          eq(invitation.status, 'held'),
          gt(invitation.expiresAt, at)
        )
      )
      .orderBy(asc(invitation.createdAt), asc(invitation.id))
      .limit(room)
      .for('update')
    if (due.length === 0) return { claimedAt: at, claimed: [] }

    const flipped = await tx
      .update(invitation)
      .set({
        status: 'pending',
        lastSentAt: at,
        expiresAt: new Date(at.getTime() + PORTAL_INVITE_EXPIRY_MS),
      })
      .where(
        and(
          inArray(
            invitation.id,
            due.map((row) => row.id)
          ),
          eq(invitation.status, 'held')
        )
      )
      .returning({
        id: invitation.id,
        email: invitation.email,
        heldMessage: invitation.heldMessage,
        expiresAt: invitation.expiresAt,
      })
    const byId = new Map(flipped.map((row) => [row.id, row]))
    return {
      claimedAt: at,
      // Oldest first, each with the expiry it had while held.
      claimed: due.flatMap((row) => {
        const taken = byId.get(row.id)
        return taken ? [{ ...taken, heldExpiresAt: row.expiresAt }] : []
      }),
    }
  })
  if (claimed.length === 0) return { released: 0, failed: 0 }

  const workspace = await db.query.settings.findFirst({ columns: { name: true } })
  const portalUrl = getBaseUrl()

  // Back to held, exactly as it was. Pinned to this run's claim, so an
  // invitation someone canceled or resent in the meantime is left alone.
  const hold = (row: (typeof claimed)[number]) =>
    db
      .update(invitation)
      .set({ status: 'held', lastSentAt: null, expiresAt: row.heldExpiresAt })
      .where(
        and(
          eq(invitation.id, row.id),
          eq(invitation.kind, 'portal'),
          eq(invitation.status, 'pending'),
          eq(invitation.lastSentAt, claimedAt)
        )
      )

  let released = 0
  let failed = 0
  let failedInARow = 0
  for (const row of claimed) {
    // The mail provider is failing: stop asking it, and leave the rest held.
    if (!workspace || failedInARow >= HELD_RELEASE_MAX_FAILURES_IN_A_ROW) {
      await hold(row)
      continue
    }

    const message = row.heldMessage ?? undefined
    let token: string | undefined
    try {
      const minted = await mintPortalInviteMagicLink(row.email, row.id, portalUrl)
      token = minted.token
      if (!(await appendInviteMagicLinkToken(row.id, token))) {
        // Canceled since the claim: there is no invitation left to send.
        await revokeMagicLinkToken(token)
        continue
      }
      await sendPortalInviteEmail({
        to: sealedRecipient(minted),
        i18n: await recipientEmailLocale({ email: row.email }),
        workspaceName: workspace.name,
        inviteLink: minted.url,
        personalMessage: message,
      })
    } catch (err) {
      failed += 1
      failedInARow += 1
      // The link never went out — drop it from the set and revoke it.
      if (token) await removeInviteMagicLinkToken(row.id, token)
      await hold(row)
      log.warn(
        { err, invite_id: row.id, email_masked: safeEmail(row.email) },
        'held portal invite could not be sent, still held'
      )
      continue
    }
    failedInARow = 0
    released += 1

    // Sent: the stored message has done its work.
    await db.update(invitation).set({ heldMessage: null }).where(eq(invitation.id, row.id))
    await recordAuditEvent({
      event: 'portal.invite.sent',
      outcome: 'success',
      actor: { type: 'system' },
      target: { type: 'invitation', id: row.id },
      metadata: {
        email: row.email,
        expiresAt: row.expiresAt.toISOString(),
        hasMessage: !!message,
        released: true,
      },
    }).catch((err) => log.warn({ err, invite_id: row.id }, 'audit emit failed'))
    log.info({ invite_id: row.id, email_masked: safeEmail(row.email) }, 'held portal invite sent')
  }

  if (!workspace) log.warn('no workspace settings, held portal invites stay held')
  return { released, failed }
}

/** Whether any portal invitation is held; false before this workspace has the column. */
export async function hasHeldPortalInvitations(): Promise<boolean> {
  if (!(await migrationAppliedIn(db, HELD_INVITES_REQUIRE_MIGRATION))) return false
  const [held] = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(invitation.kind, 'portal'), eq(invitation.status, 'held')))
    .limit(1)
  return held !== undefined
}

export const runPortalInviteRelease: JobHandler = async () => {
  // A worker can roll before a workspace has migrated. Throwing leaves the
  // run to the queue's retry rather than reading a column that is not there.
  if (!(await migrationAppliedIn(db, HELD_INVITES_REQUIRE_MIGRATION))) {
    throw new Error(`portal-invite-release needs migration ${HELD_INVITES_REQUIRE_MIGRATION}`)
  }
  const { released, failed } = await releaseHeldPortalInvitations()
  if (released > 0 || failed > 0) {
    log.info({ released_count: released, failed_count: failed }, 'held portal invites released')
  }
}
