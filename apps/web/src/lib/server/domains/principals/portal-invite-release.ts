/**
 * Sending the portal invitations that were held over the daily invitation
 * limit (`portal-invite-limit.ts`), and the `portal-invite-release` job that
 * does it on a schedule.
 *
 * The schedule is inert unless this workspace has a held invitation, so a
 * workspace with no limit (the default) never enqueues a run.
 */
import { sendPortalInviteEmail } from '@quackback/email'
import type { InviteId } from '@quackback/ids'
import { db, and, asc, eq, gt, invitation, notInArray } from '@/lib/server/db'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { revokeMagicLinkToken } from '@/lib/server/auth/magic-link-mint'
import { getBaseUrl } from '@/lib/server/config'
import { recipientEmailLocale } from '@/lib/server/email/email-locale'
import { sealedRecipient } from '@/lib/server/email/recipient'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { migrationAppliedIn } from '@/lib/server/fleet/schema-floor'
import { removeInviteMagicLinkToken } from '@/lib/server/functions/invitation-magic-link'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { logger } from '@/lib/server/logger'
import { safeEmail } from '@/lib/shared/utils/string'
import {
  PORTAL_INVITE_EXPIRY_MS,
  invitesSentInLastDay,
  recordInviteSend,
  forgetInviteSend,
  pruneInviteSends,
  lockInviteAllowance,
} from './portal-invite-limit'
import { mintPortalInviteMagicLink } from './portal-invitations'

const log = logger.child({ component: 'portal-invites' })

/** The migration that adds the send log, which every release writes to. */
export const HELD_INVITES_REQUIRE_MIGRATION = '0376_portal_invite_sends'

/** The most held invitations one release run sends. */
const HELD_RELEASE_BATCH = 200

/** A release run stops sending after this many emails in a row have failed. */
const HELD_RELEASE_MAX_FAILURES_IN_A_ROW = 3

/**
 * Send the held portal invitations the daily limit has room for, oldest first.
 * With no limit, every held invitation goes, up to `HELD_RELEASE_BATCH` a run.
 *
 * One invitation at a time: mint its link, flip it, send it. The flip is one
 * transaction under the allowance lock that counts what was sent and, when
 * there is room, marks the row `pending` with `last_sent_at` set and the link
 * in its token set, and records the send. So it counts against the limit from
 * that moment, a second run, here or in another process, cannot take the same
 * row, and a cancel revokes the link. Only the invitation being emailed has left `held`: a run
 * that stops part way leaves every invitation it did not reach held, for the
 * next run. An invitation whose email fails goes back to `held` exactly as it
 * was, giving its place back, and a later run sends it; one whose link cannot
 * be minted never left. An email the mailer declines to deliver is a send all
 * the same, as it is for a first invitation: the link is there to copy.
 *
 * Returns how many were sent and how many failed.
 */
export async function releaseHeldPortalInvitations(): Promise<{
  released: number
  failed: number
}> {
  const { portalInvitesPerDay: limit } = await getTierLimits()
  const portalUrl = getBaseUrl()
  let workspace: { name: string } | undefined

  // Every invitation this run has tried, so one that went back to held is
  // left for the next run.
  const tried: InviteId[] = []
  let released = 0
  let failed = 0
  let failedInARow = 0
  // The mail provider is failing: stop asking it, and leave the rest held.
  while (tried.length < HELD_RELEASE_BATCH && failedInARow < HELD_RELEASE_MAX_FAILURES_IN_A_ROW) {
    const now = new Date()
    if (limit !== null && (await invitesSentInLastDay(db, now)) >= limit) break
    const [next] = await db
      .select({
        id: invitation.id,
        email: invitation.email,
        heldMessage: invitation.heldMessage,
        expiresAt: invitation.expiresAt,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.kind, 'portal'),
          eq(invitation.status, 'held'),
          gt(invitation.expiresAt, now),
          tried.length > 0 ? notInArray(invitation.id, tried) : undefined
        )
      )
      .orderBy(asc(invitation.createdAt), asc(invitation.id))
      .limit(1)
    if (!next) break
    tried.push(next.id)

    workspace ??= await db.query.settings.findFirst({ columns: { name: true } })
    if (!workspace) {
      log.warn('no workspace settings, held portal invites stay held')
      break
    }

    const stillHeld = (err: unknown) => {
      failed += 1
      failedInARow += 1
      log.warn(
        {
          invite_id: next.id,
          email_masked: safeEmail(next.email),
          error_name: err instanceof Error ? err.name : typeof err,
        },
        'held portal invite could not be sent, still held'
      )
    }

    let minted: Awaited<ReturnType<typeof mintPortalInviteMagicLink>>
    try {
      minted = await mintPortalInviteMagicLink(next.email, next.id, portalUrl)
    } catch (err) {
      stillHeld(err)
      continue
    }
    const token = minted.token
    const flip = await db
      .transaction(async (tx) => {
        if (limit !== null) await lockInviteAllowance(tx)
        const at = new Date()
        if (limit !== null && (await invitesSentInLastDay(tx, at)) >= limit)
          return { full: true as const }
        const [row] = await tx
          .update(invitation)
          .set({
            status: 'pending',
            lastSentAt: at,
            expiresAt: new Date(at.getTime() + PORTAL_INVITE_EXPIRY_MS),
            magicLinkTokens: [token],
          })
          .where(
            and(
              eq(invitation.id, next.id),
              eq(invitation.kind, 'portal'),
              eq(invitation.status, 'held'),
              gt(invitation.expiresAt, at)
            )
          )
          .returning({ expiresAt: invitation.expiresAt })
        if (row) await recordInviteSend(tx, next.id, at)
        return { full: false as const, at, row }
      })
      .catch(async (err) => {
        // The link is on no row, so nothing else could revoke it.
        await revokeMagicLinkToken(token)
        throw err
      })
    if (flip.full || !flip.row) {
      // No room, or canceled or taken by another run since it was read: there
      // is no invitation here to send.
      await revokeMagicLinkToken(token)
      if (flip.full) break
      continue
    }

    const message = next.heldMessage ?? undefined
    let delivery: Awaited<ReturnType<typeof sendPortalInviteEmail>>
    try {
      delivery = await sendPortalInviteEmail({
        to: sealedRecipient(minted),
        i18n: await recipientEmailLocale({ email: next.email }),
        workspaceName: workspace.name,
        inviteLink: minted.url,
        personalMessage: message,
      })
    } catch (err) {
      // The link never went out: drop it from the set and revoke it.
      await removeInviteMagicLinkToken(next.id, token)
      // Back to held, exactly as it was. Pinned to this run's flip, so an
      // invitation someone canceled or resent in the meantime is left alone.
      // The send this flip recorded goes with it either way: no email went out.
      await db.transaction(async (tx) => {
        await tx
          .update(invitation)
          .set({ status: 'held', lastSentAt: null, expiresAt: next.expiresAt })
          .where(
            and(
              eq(invitation.id, next.id),
              eq(invitation.kind, 'portal'),
              eq(invitation.status, 'pending'),
              eq(invitation.lastSentAt, flip.at)
            )
          )
        await forgetInviteSend(tx, next.id, flip.at)
      })
      stillHeld(err)
      continue
    }
    failedInARow = 0
    if (delivery.sent) released += 1
    // Email is off or has no provider: the invitation now has a link to copy,
    // as a first send would leave it, but no email used a place in the limit.
    else await forgetInviteSend(db, next.id, flip.at)

    // No longer held: the stored message has done its work.
    await db.update(invitation).set({ heldMessage: null }).where(eq(invitation.id, next.id))
    await recordAuditEvent({
      event: 'portal.invite.sent',
      outcome: 'success',
      actor: { type: 'system' },
      target: { type: 'invitation', id: next.id },
      metadata: {
        email: next.email,
        expiresAt: flip.row.expiresAt.toISOString(),
        hasMessage: !!message,
        released: true,
        ...(delivery.sent ? {} : { emailSent: false }),
      },
    }).catch((err) =>
      log.warn(
        { invite_id: next.id, error_name: err instanceof Error ? err.name : typeof err },
        'audit emit failed'
      )
    )
    log.info(
      { invite_id: next.id, email_masked: safeEmail(next.email), email_sent: delivery.sent },
      delivery.sent ? 'held portal invite sent' : 'held portal invite released without an email'
    )
  }

  return { released, failed }
}

/** Whether any portal invitation is held; false before this workspace has migrated. */
export async function hasHeldPortalInvitations(): Promise<boolean> {
  if (!(await migrationAppliedIn(db, HELD_INVITES_REQUIRE_MIGRATION))) return false
  const [held] = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(invitation.kind, 'portal'), eq(invitation.status, 'held')))
    .limit(1)
  return held !== undefined
}

/**
 * The release job's schedule check: whether there is anything held to send.
 * It runs on every tick in every workspace, held invitations or not, so it is
 * also where recorded sends too old to count are dropped.
 */
export async function portalInviteReleaseDue(): Promise<boolean> {
  if (!(await migrationAppliedIn(db, HELD_INVITES_REQUIRE_MIGRATION))) return false
  await pruneInviteSends(new Date())
  return hasHeldPortalInvitations()
}

export const runPortalInviteRelease: JobHandler = async () => {
  // A worker can roll before a workspace has migrated. Throwing leaves the
  // run to the queue's retry rather than writing to a table that is not there.
  if (!(await migrationAppliedIn(db, HELD_INVITES_REQUIRE_MIGRATION))) {
    throw new Error(`portal-invite-release needs migration ${HELD_INVITES_REQUIRE_MIGRATION}`)
  }
  const { released, failed } = await releaseHeldPortalInvitations()
  if (released > 0 || failed > 0) {
    log.info({ released_count: released, failed_count: failed }, 'held portal invites released')
  }
}
