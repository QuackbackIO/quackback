/**
 * The daily team invitation limit.
 *
 * A pending team invitation holds a seat, so the seat limit caps how many can
 * wait at once. It does not cap how many are emailed: canceling one frees its
 * seat for another address, and a resend takes no seat at all. A workspace may
 * therefore also cap the team invitations it emails in any 24 hours
 * (`teamInvitesPerDay`; null, the default, is unlimited).
 *
 * Every email is a row in `team_invite_sends`: a first send and a resend each
 * take a place, and a cancel gives nothing back. Sends are recorded with or
 * without a limit, so a limit that arrives later counts what already went out.
 * Over the limit an invitation is refused, not held: a team invitation names a
 * colleague, and the person sending it is there to be told.
 *
 * Counting and recording happen in one transaction that holds the seat ledger
 * lock, so two requests cannot both take the last place.
 */
import type { InviteId } from '@quackback/ids'
import { db, and, eq, gt, lt, sql, teamInviteSends, type Transaction } from '@/lib/server/db'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { lockSeatLedger } from './seat-limit'

/** The window "sent today" covers: the trailing 24 hours. */
const WINDOW_MS = 24 * 60 * 60 * 1000

/** More team invitations than the daily limit has room for. */
export class TeamInviteLimitError extends TierLimitError {
  /** How many the limit still has room for. */
  readonly remaining: number

  constructor(opts: { sent: number; max: number }) {
    const remaining = Math.max(0, opts.max - opts.sent)
    super({
      code: 'TEAM_INVITE_LIMIT',
      limit: 'teamInvitesPerDay',
      current: opts.sent,
      max: opts.max,
      message:
        remaining === 0
          ? "Today's invitation limit is reached. Try again later."
          : `Invitations left today: ${remaining}. Add fewer people or try again later.`,
    })
    this.remaining = remaining
  }

  override toResponseBody(): Record<string, unknown> {
    return { ...super.toResponseBody(), remaining: this.remaining }
  }
}

/**
 * Refuse unless the daily limit has room for `count` more. With a limit it takes
 * the seat ledger lock for the rest of the transaction; record the sends in it.
 */
export async function assertTeamInvitesAllowed(tx: Transaction, count: number): Promise<void> {
  if (count <= 0) return
  const { teamInvitesPerDay: max } = await getTierLimits(undefined, tx)
  if (max === null) return
  await lockSeatLedger(tx)
  const [row] = await tx
    .select({ sent: sql<number>`count(*)::int` })
    .from(teamInviteSends)
    .where(gt(teamInviteSends.sentAt, new Date(Date.now() - WINDOW_MS)))
  const sent = row?.sent ?? 0
  if (sent + count > max) throw new TeamInviteLimitError({ sent, max })
}

/** Record invitation emails about to go out, and drop the ones too old to count. */
export async function recordTeamInviteSends(
  tx: Transaction,
  inviteIds: readonly InviteId[],
  sentAt: Date
): Promise<void> {
  if (inviteIds.length === 0) return
  await tx
    .delete(teamInviteSends)
    .where(lt(teamInviteSends.sentAt, new Date(Date.now() - WINDOW_MS)))
  await tx
    .insert(teamInviteSends)
    .values(inviteIds.map((invitationId) => ({ invitationId, sentAt })))
}

/** Take back a recorded send whose email failed. Never throws: the send's own error is the one to report. */
export async function forgetTeamInviteSend(inviteId: InviteId, sentAt: Date): Promise<void> {
  await db
    .delete(teamInviteSends)
    .where(and(eq(teamInviteSends.invitationId, inviteId), eq(teamInviteSends.sentAt, sentAt)))
    .catch(() => {})
}
