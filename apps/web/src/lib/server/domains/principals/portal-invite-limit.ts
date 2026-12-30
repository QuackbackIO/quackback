/**
 * The daily portal invitation limit.
 *
 * A workspace may cap the portal invitations it emails in any 24 hours
 * (`portalInvitesPerDay`; null, the default, is unlimited). Every email is a
 * row in `portal_invite_sends`, and "sent" is the rows of the trailing 24
 * hours: a first send, a resend and a release each take a place of their own,
 * and a cancel gives nothing back. Sends are recorded with or without a
 * limit, so a limit that arrives later counts what already went out. An
 * invitation over the limit is recorded as `held`: no link is minted and no
 * email goes out. `releaseHeldPortalInvitations`
 * (`portal-invite-release.ts`) sends the held ones, oldest first, as the limit
 * allows.
 *
 * Every path that spends the allowance counts and writes inside one
 * transaction that holds `lockInviteAllowance`, so two requests cannot both
 * take the last place. Mail is sent after that transaction commits, and no
 * link is minted under the lock.
 */
import type { InviteId, UserId } from '@quackback/ids'
import {
  db,
  invitation,
  portalInviteSends,
  eq,
  lt,
  and,
  gt,
  or,
  sql,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { type AuditActor, recordAuditEvent } from '@/lib/server/audit/log'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { appendInviteMagicLinkToken } from '@/lib/server/functions/invitation-magic-link'
import { logger } from '@/lib/server/logger'
import { ConflictError } from '@/lib/shared/errors'
import { safeEmail } from '@/lib/shared/utils/string'

const log = logger.child({ component: 'portal-invites' })

/** Portal invite lifetime: 30 days. */
export const PORTAL_INVITE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000

/** The window "sent today" covers: the trailing 24 hours. */
const INVITE_ALLOWANCE_WINDOW_MS = 24 * 60 * 60 * 1000

/** An invitation that still has a claim on its address: sent and waiting, or held. */
export const awaitingInvitee = () =>
  or(eq(invitation.status, 'pending'), eq(invitation.status, 'held'))

/** Serialises every count-then-write against the daily invitation limit. */
export async function lockInviteAllowance(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quackback:portal_invite_allowance'))`)
}

/** Portal invitations emailed in the 24 hours before `now`. */
export async function invitesSentInLastDay(
  executor: Database | Transaction,
  now: Date
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(portalInviteSends)
    .where(gt(portalInviteSends.sentAt, new Date(now.getTime() - INVITE_ALLOWANCE_WINDOW_MS)))
  return row?.count ?? 0
}

/**
 * Record one portal invitation email. Call it in the transaction that stamps
 * the invitation as sent, so the two cannot disagree.
 */
export async function recordInviteSend(
  executor: Database | Transaction,
  inviteId: InviteId,
  sentAt: Date
): Promise<void> {
  await executor.insert(portalInviteSends).values({ invitationId: inviteId, sentAt })
}

/** Take back a recorded send whose email never went out. */
export async function forgetInviteSend(
  executor: Database | Transaction,
  inviteId: InviteId,
  sentAt: Date | null
): Promise<void> {
  if (!sentAt) return
  await executor
    .delete(portalInviteSends)
    .where(and(eq(portalInviteSends.invitationId, inviteId), eq(portalInviteSends.sentAt, sentAt)))
}

/**
 * Run the send recorded at `sentAt`, taking the record back when no email went
 * out: it threw, or email is switched off or has no provider.
 */
export async function sendOrGiveBack<T extends { sent: boolean }>(
  inviteId: InviteId,
  sentAt: Date,
  send: () => Promise<T>
): Promise<T> {
  try {
    const delivery = await send()
    if (!delivery.sent) await forgetInviteSend(db, inviteId, sentAt).catch(() => {})
    return delivery
  } catch (error) {
    // The send's own error is the one to report.
    await forgetInviteSend(db, inviteId, sentAt).catch(() => {})
    throw error
  }
}

/** Drop recorded sends too old to count against the limit. */
export async function pruneInviteSends(now: Date): Promise<void> {
  await db
    .delete(portalInviteSends)
    .where(lt(portalInviteSends.sentAt, new Date(now.getTime() - INVITE_ALLOWANCE_WINDOW_MS)))
}

/** Serialises invitations to one address, so two requests cannot both insert. */
export async function lockInviteAddress(tx: Transaction, email: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'portal-invitation:' + email},0))`
  )
}

/** Refuses when a pending or held portal invitation already names this address. */
export async function assertNoInviteAwaiting(tx: Transaction, email: string): Promise<void> {
  const other = await tx.query.invitation.findFirst({
    where: and(
      sql`lower(${invitation.email}) = ${email}`,
      eq(invitation.kind, 'portal'),
      awaitingInvitee(),
      gt(invitation.expiresAt, new Date())
    ),
  })
  if (other) throw new ConflictError('INVITE_PENDING', 'A portal invitation is already pending.')
}

/** A minted invitation link, as `mintMagicLinkUrl` returns it. */
type MintedLink = { url: string; token: string; sealedAddress: string }

/**
 * Give a new invitation its place in a workspace that has a daily limit: sent
 * when the limit has room, held when it does not.
 *
 * With a limit, whether an invitation is sent or held is only known under the
 * allowance lock, and a held invitation gets no link. So the row is written
 * first, with an empty token set. A held invitation stops there, with a
 * `portal.invite.held` audit event. For one that is sent, the link is minted
 * after the transaction and recorded on the row, as a resend's is, and the
 * caller sends the email.
 */
export async function placePortalInvite(args: {
  inviteId: InviteId
  email: string
  message: string | undefined
  batchId: string | undefined
  inviterId: UserId
  limit: number
  actor: AuditActor
  headers: Headers
  mint: () => Promise<MintedLink>
}): Promise<{ held: true } | { held: false; minted: MintedLink; expiresAt: Date; sentAt: Date }> {
  const { inviteId, email, message, limit } = args
  const place = await db.transaction(async (tx) => {
    await lockInviteAllowance(tx)
    await lockInviteAddress(tx, email)
    await assertNoInviteAwaiting(tx, email)
    const at = new Date()
    const sent = await invitesSentInLastDay(tx, at)
    const held = sent >= limit
    const expiresAt = new Date(at.getTime() + PORTAL_INVITE_EXPIRY_MS)
    await tx.insert(invitation).values({
      id: inviteId,
      email,
      name: null,
      role: null,
      kind: 'portal',
      status: held ? 'held' : 'pending',
      expiresAt,
      createdAt: at,
      lastSentAt: held ? null : at,
      heldMessage: held ? (message ?? null) : null,
      inviterId: args.inviterId,
      magicLinkTokens: [],
    })
    if (!held) await recordInviteSend(tx, inviteId, at)
    return { held, expiresAt, sent, at }
  })

  if (place.held) {
    await recordAuditEvent({
      event: 'portal.invite.held',
      outcome: 'success',
      actor: args.actor,
      headers: args.headers,
      target: { type: 'invitation', id: inviteId },
      metadata: {
        email,
        expiresAt: place.expiresAt.toISOString(),
        hasMessage: !!message,
        sentInLastDay: place.sent,
        limit,
        ...(args.batchId ? { batchId: args.batchId } : {}),
      },
    })
    log.info(
      { invite_id: inviteId, email_masked: safeEmail(email) },
      'portal invite held, daily limit reached'
    )
    return { held: true }
  }

  let minted: MintedLink
  try {
    minted = await args.mint()
  } catch (error) {
    // No link exists, so nothing was sent: the row goes and its place in
    // the allowance with it. Pinned to this send, so an invitation someone
    // resent in the meantime stays, with the resend still counted.
    await db.transaction(async (tx) => {
      await tx
        .delete(invitation)
        .where(
          and(
            eq(invitation.id, inviteId),
            eq(invitation.status, 'pending'),
            eq(invitation.lastSentAt, place.at)
          )
        )
      await forgetInviteSend(tx, inviteId, place.at)
    })
    throw error
  }
  if (!(await appendInviteMagicLinkToken(inviteId, minted.token))) {
    const { revokeMagicLinkToken } = await import('@/lib/server/auth/magic-link-mint')
    await revokeMagicLinkToken(minted.token) // invite no longer pending; drop it
    await forgetInviteSend(db, inviteId, place.at) // and no email went out
    throw new ConflictError('INVITE_NOT_PENDING', 'Portal invitation is no longer pending.')
  }
  return { held: false, minted, expiresAt: place.expiresAt, sentAt: place.at }
}

/**
 * Claim a resend: stamp the pending, unexpired invitation as sent now and give
 * it a full lifetime again, and record the send. Returns the row, or nothing
 * when the invitation stopped being pending or expired since the caller read
 * it.
 *
 * With a daily limit the claim is made under the allowance lock, and refused
 * once the limit is reached. A resend is refused rather than held: the invitee
 * already has a working link.
 */
export async function claimPortalInviteResend(inviteId: InviteId, limit: number | null) {
  const claim = async (tx: Transaction, resendNow: Date) => {
    const rows = await tx
      .update(invitation)
      .set({
        // Never the instant of this invitation's last send: two resends in
        // one millisecond are two emails, and each needs a record of its own.
        lastSentAt: sql`greatest(${resendNow.toISOString()}::timestamptz, ${invitation.lastSentAt} + interval '1 millisecond')`,
        expiresAt: new Date(resendNow.getTime() + PORTAL_INVITE_EXPIRY_MS),
      })
      .where(
        and(
          eq(invitation.id, inviteId),
          eq(invitation.kind, 'portal'),
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, resendNow)
        )
      )
      .returning()
    const sentAt = rows[0]?.lastSentAt
    if (sentAt) await recordInviteSend(tx, inviteId, sentAt)
    return rows
  }
  if (limit === null) return db.transaction((tx) => claim(tx, new Date()))

  return db.transaction(async (tx) => {
    await lockInviteAllowance(tx)
    const resendNow = new Date()
    const sent = await invitesSentInLastDay(tx, resendNow)
    if (sent >= limit) {
      throw new TierLimitError({
        limit: 'portalInvitesPerDay',
        code: 'PORTAL_INVITE_LIMIT',
        current: sent,
        max: limit,
        message: "Today's invitation limit is reached. Try again later.",
      })
    }
    return claim(tx, resendNow)
  })
}

/** The refusal for an action that needs a sent invitation, asked of a held one. */
export function heldInviteError(expiresAt: Date): ConflictError {
  // The release job skips expired rows. Keep the 409 response for held invitations.
  if (expiresAt.getTime() <= Date.now())
    return new ConflictError(
      'INVITE_EXPIRED',
      'This invitation has expired. Cancel it and send a new one.'
    )
  return new ConflictError(
    'INVITE_HELD',
    'This invitation is held. It will be sent automatically if the daily limit allows before it expires.'
  )
}
