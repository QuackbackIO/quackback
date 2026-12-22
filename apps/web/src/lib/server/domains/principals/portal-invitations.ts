import type { z } from 'zod'
import {
  PORTAL_INVITE_BATCH_CAP,
  type sendPortalInviteSchema,
} from '@/lib/shared/schemas/portal-invitation'
import type { InviteId, UserId } from '@quackback/ids'
import { generateId } from '@quackback/ids'
import { db, invitation, principal, user, eq, and, gt, inArray, sql } from '@/lib/server/db'
import {
  appendInviteMagicLinkToken,
  removeInviteMagicLinkToken,
} from '@/lib/server/functions/invitation-magic-link'
import { type AuditActor, recordAuditEvent } from '@/lib/server/audit/log'
import { getBaseUrl } from '@/lib/server/config'
import { sendPortalInviteEmail } from '@quackback/email'
import { safeEmail } from '@/lib/shared/utils/string'
import { logger } from '@/lib/server/logger'
import { ConflictError, DomainException, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import {
  PORTAL_INVITE_EXPIRY_MS,
  assertNoInviteAwaiting,
  awaitingInvitee,
  claimPortalInviteResend,
  recordInviteSend,
  forgetInviteSend,
  heldInviteError,
  lockInviteAddress,
  placePortalInvite,
  sendOrGiveBack,
} from './portal-invite-limit'

const log = logger.child({ component: 'portal-invites' })

/** Magic-link token lifetime — matches the invite's full lifetime so a
 *  link emailed and opened days later still works. The 10-minute sign-in
 *  default would strand invitees who don't click immediately; the invite
 *  row's own `expiresAt` still governs long-term access. */
const PORTAL_INVITE_MAGIC_LINK_TTL_SECONDS = PORTAL_INVITE_EXPIRY_MS / 1000

/** The magic-link callback path a portal invitee lands on to accept. Shared by
 *  the mint and copy-link paths so the two always build the same URL. */
const portalInviteCallbackPath = (inviteId: string) => `/portal-invite/${inviteId}`

// ---------------------------------------------------------------------------

type Inviter = { user: { id: string }; settings: { name: string } }
type Context = { auth: Inviter; actor: AuditActor; headers: Headers }
export async function mintPortalInviteMagicLink(
  email: string,
  inviteId: string,
  portalUrl: string,
  // Defaults to the full lifetime (see PORTAL_INVITE_MAGIC_LINK_TTL_SECONDS).
  // Copy-link passes the invite's *remaining* lifetime so a re-minted token
  // can't outlive the invite row it belongs to.
  expiresInSeconds: number = PORTAL_INVITE_MAGIC_LINK_TTL_SECONDS
): Promise<{ url: string; token: string; sealedAddress: string }> {
  const { mintMagicLinkUrl } = await import('@/lib/server/auth/magic-link-mint')
  return mintMagicLinkUrl({
    email,
    callbackPath: portalInviteCallbackPath(inviteId),
    portalUrl,
    expiresInSeconds,
  })
}

// ---------------------------------------------------------------------------
// sendOnePortalInvite — per-email helper used by sendPortalInviteFn
// ---------------------------------------------------------------------------

type SendOnePortalInviteArgs = {
  email: string
  message: string | undefined
  batchId: string | undefined
  auth: Inviter
  headers: Headers
  actor: AuditActor
}

type SentPortalInvite = { inviteId: string; emailSent: boolean; held?: true }

async function sendOnePortalInvite({
  email,
  message,
  batchId,
  auth,
  headers,
  actor,
}: SendOnePortalInviteArgs): Promise<SentPortalInvite> {
  // Reject if the email already belongs to a team member. Match
  // case-insensitively: better-auth normalises on the way in, but older
  // rows or OAuth providers can store mixed-case addresses, and `email`
  // here is always lower-cased by the caller.
  const existingTeamUser = await db.query.user.findFirst({
    where: sql`lower(${user.email}) = ${email}`,
  })
  if (existingTeamUser) {
    const existingPrincipal = await db.query.principal.findFirst({
      where: eq(principal.userId, existingTeamUser.id),
    })
    if (
      existingPrincipal &&
      (existingPrincipal.role === 'admin' || existingPrincipal.role === 'member')
    ) {
      throw new ConflictError(
        'ALREADY_MEMBER',
        'This person is already a team member and has access to the portal.'
      )
    }
  }

  // Reject if a non-expired pending or held portal invite already exists.
  // Same case-insensitive match — an old mixed-case invite row would
  // otherwise sneak past the dedup check.
  const now = new Date()
  const existingInvite = await db.query.invitation.findFirst({
    where: and(
      sql`lower(${invitation.email}) = ${email}`,
      eq(invitation.kind, 'portal'),
      awaitingInvitee(),
      gt(invitation.expiresAt, now)
    ),
  })
  if (existingInvite) {
    throw new ConflictError(
      'INVITE_PENDING',
      'A pending portal invitation has already been sent to this email address.'
    )
  }

  const inviteId = generateId('invite')
  const portalUrl = getBaseUrl()
  const { portalInvitesPerDay: limit } = await getTierLimits()

  let minted: Awaited<ReturnType<typeof mintPortalInviteMagicLink>>
  let expiresAt: Date
  let sentAt: Date
  if (limit === null) {
    sentAt = now
    expiresAt = new Date(now.getTime() + PORTAL_INVITE_EXPIRY_MS)

    // Mint before the insert so the row records its token in its token set
    // (cancel revokes every token in the set). inviteId is fixed above, so the
    // callback path is known.
    minted = await mintPortalInviteMagicLink(email, inviteId, portalUrl)
    const magicLinkToken = minted.token

    try {
      await db.transaction(async (tx) => {
        // Two editors can pass the initial check together. Serialize the
        // insert per address without holding a connection during SMTP.
        await lockInviteAddress(tx, email)
        await assertNoInviteAwaiting(tx, email)
        await tx.insert(invitation).values({
          id: inviteId,
          email,
          name: null,
          role: null,
          kind: 'portal',
          status: 'pending',
          expiresAt,
          createdAt: now,
          lastSentAt: now,
          inviterId: auth.user.id as UserId,
          magicLinkTokens: [magicLinkToken],
        })
        // Recorded without a limit too, so one that arrives later counts it.
        await recordInviteSend(tx, inviteId as InviteId, now)
      })
    } catch (error) {
      const { revokeMagicLinkToken } = await import('@/lib/server/auth/magic-link-mint')
      await revokeMagicLinkToken(magicLinkToken)
      throw error
    }
  } else {
    const placed = await placePortalInvite({
      inviteId: inviteId as InviteId,
      email,
      message,
      batchId,
      inviterId: auth.user.id as UserId,
      limit,
      actor,
      headers,
      mint: () => mintPortalInviteMagicLink(email, inviteId, portalUrl),
    })
    if (placed.held) return { inviteId, emailSent: false, held: true }
    ;({ minted, expiresAt, sentAt } = placed)
  }
  const inviteLink = minted.url

  // Sealed class: no account exists for the invitee.
  const { sealedRecipient } = await import('@/lib/server/email/recipient')
  // The invitee has no account yet and the request is the inviter's, so the
  // invitation is in the language visitors get: never the inviter's browser.
  const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
  // If the email fails, the invitation stays pending with its link, to be
  // resent, copied or canceled, and gives back its place in the daily limit.
  const delivery = await sendOrGiveBack(inviteId as InviteId, sentAt, async () =>
    sendPortalInviteEmail({
      to: sealedRecipient(minted),
      i18n: await recipientEmailLocale({ email }),
      workspaceName: auth.settings.name,
      inviteLink,
      personalMessage: message,
    })
  )

  await recordAuditEvent({
    event: 'portal.invite.sent',
    outcome: 'success',
    actor,
    headers,
    target: { type: 'invitation', id: inviteId },
    metadata: {
      email,
      expiresAt: expiresAt.toISOString(),
      hasMessage: !!message,
      ...(batchId ? { batchId } : {}),
    },
  })

  log.info({ invite_id: inviteId, email_masked: safeEmail(email) }, 'portal invite sent')
  return { inviteId, emailSent: delivery.sent }
}

// ---------------------------------------------------------------------------
// sendPortalInviteFn
// ---------------------------------------------------------------------------

type SendPortalInviteResult = {
  results: Array<
    | { email: string; ok: true; inviteId: string; emailSent: boolean; held?: true }
    | { email: string; ok: false; error: string; code?: string }
  >
}

/**
 * Send portal-access invitations to one or more email addresses (up to 50).
 *
 * Returns a per-email result so callers can surface partial failures without
 * throwing on the first bad address. Each successful send emits a
 * `portal.invite.sent` audit event. An optional personal message is
 * forwarded to the email template.
 *
 * An address over the workspace's daily invitation limit is still `ok`: its
 * invitation is held (`held: true`, `emailSent: false`, a
 * `portal.invite.held` audit event) and sent when the limit allows.
 */
export async function inviteCustomers(
  data: z.infer<typeof sendPortalInviteSchema>,
  { auth, actor, headers }: Context
): Promise<SendPortalInviteResult> {
  const message = data.message?.trim() || undefined

  if (data.emails.length > PORTAL_INVITE_BATCH_CAP) {
    throw new ValidationError(
      'INVITE_BATCH_TOO_LARGE',
      `Send at most ${PORTAL_INVITE_BATCH_CAP} invites at a time`
    )
  }

  const batchId = data.emails.length > 1 ? `batch_${crypto.randomUUID()}` : undefined

  const results: SendPortalInviteResult['results'] = []
  for (const rawEmail of data.emails) {
    const email = rawEmail.toLowerCase().trim()
    try {
      const result = await sendOnePortalInvite({
        email,
        message,
        batchId,
        auth,
        headers,
        actor,
      })
      results.push({ email, ok: true, ...result })
    } catch (err) {
      const errorMsg =
        err instanceof DomainException
          ? err.message
          : 'Invitation delivery could not be confirmed. Check the pending list.'
      // Expose only reviewed refusal codes. Provider exceptions can include
      // credentials, an address or the sign-in link.
      const code = err instanceof DomainException ? err.code : undefined
      log.warn({ email_masked: safeEmail(email), code }, 'bulk send failed')
      results.push({ email, ok: false, error: errorMsg, ...(code ? { code } : {}) })
    }
  }
  return { results }
}
export async function cancelPortalInvitation(inviteId: InviteId, { actor, headers }: Context) {
  log.debug({ invite_id: inviteId }, 'cancel portal invite')

  const inv = await db.query.invitation.findFirst({
    where: and(eq(invitation.id, inviteId), eq(invitation.kind, 'portal')),
  })

  if (!inv) {
    throw new NotFoundError('PORTAL_INVITE_NOT_FOUND', 'Portal invitation not found.')
  }
  if (inv.status !== 'pending' && inv.status !== 'held') {
    throw new ConflictError(
      'INVITE_NOT_PENDING',
      `Cannot cancel an invitation that is already ${inv.status}.`
    )
  }

  // Pin the status read above in the WHERE clause to guard against a concurrent
  // accept (or the release of a held invite) that flips the row between the
  // SELECT above and this UPDATE. If the row was concurrently changed, affected
  // rows = 0 — treat as no-op and skip the audit event; the admin's next list
  // refresh will see the new state. A held invite's stored message goes with it.
  const updated = await db
    .update(invitation)
    .set({ status: 'canceled', heldMessage: null })
    .where(
      and(
        eq(invitation.id, inviteId),
        eq(invitation.kind, 'portal'),
        eq(invitation.status, inv.status)
      )
    )
    .returning({ id: invitation.id, magicLinkTokens: invitation.magicLinkTokens })

  if (updated.length === 0) {
    log.debug({ invite_id: inviteId }, 'cancel portal invite no-op, row concurrently mutated')
    return { inviteId, status: 'no_op_already_accepted' as const }
  }

  // Invalidate every link this invite ever minted so a cancelled invite can't
  // sign anyone in. Revoking the full set (returned atomically by the status
  // flip) closes the resend/copy/worker-restart windows where a single
  // rotating pointer could leave a token live but untracked. A held invite
  // has no links, so its set is empty.
  const { revokeMagicLinkTokens } = await import('@/lib/server/auth/magic-link-mint')
  await revokeMagicLinkTokens(updated[0].magicLinkTokens)

  await recordAuditEvent({
    event: 'portal.invite.revoked',
    actor,
    headers,
    target: { type: 'invitation', id: inviteId },
    before: { email: inv.email, status: inv.status },
    after: { email: inv.email, status: 'canceled' },
  })

  log.info({ invite_id: inviteId }, 'portal invite canceled')
  return { inviteId, status: 'canceled' as const }
}
export async function resendPortalInvitation(
  inviteId: InviteId,
  { auth, actor, headers }: Context
) {
  log.debug({ invite_id: inviteId }, 'resend portal invite')

  const inv = await db.query.invitation.findFirst({
    where: and(eq(invitation.id, inviteId), eq(invitation.kind, 'portal'), awaitingInvitee()),
  })

  if (!inv) {
    throw new NotFoundError(
      'PORTAL_INVITE_NOT_FOUND',
      'Portal invitation not found or is not pending.'
    )
  }

  // A held invitation has never been sent, so there is nothing to send again:
  // it goes out by itself when the daily limit allows.
  if (inv.status === 'held') throw heldInviteError()

  if (new Date(inv.expiresAt) < new Date()) {
    throw new ValidationError(
      'INVITE_EXPIRED',
      'This invitation has expired. Please cancel it and send a new one.'
    )
  }

  // Claim the slot FIRST, then mint + send. The previous ordering sent
  // the email before the UPDATE — if a concurrent accept/cancel/sweep
  // landed during the SMTP window, the admin saw an error while the
  // invitee already had a usable magic-link email pointing at a row
  // the server now considers terminal. Claiming first means the email
  // only ever goes out for an invite we've successfully extended.
  //
  // The UPDATE WHERE pins status='pending' AND expiresAt > now() so
  // neither a concurrent terminal-state flip nor an expiry that
  // landed between SELECT and UPDATE can be silently rescued by the
  // expiry-extension. `.returning()` surfaces the zero-row race; we
  // treat it as a terminal-state collision and abort BEFORE any
  // user-visible side effects.
  //
  // A resend is an email like any other, so with a daily limit the claim is
  // made under the allowance lock and refused once the limit is reached.
  const { portalInvitesPerDay: limit } = await getTierLimits()
  const updated = await claimPortalInviteResend(inviteId, limit)

  if (updated.length === 0) {
    // Concurrent state change — invite is no longer pending. Abort
    // before minting a magic link or sending an email — those side
    // effects would otherwise leak a live link for a terminal row.
    log.warn({ invite_id: inviteId }, 'resend toctou, invite no longer pending')
    throw new ConflictError('INVITE_NOT_PENDING', 'Portal invitation is no longer pending.')
  }

  // The claim recorded a send. A resend that sends no email, at whichever step
  // it stopped, takes that record back, so it does not use up a place in the
  // daily limit.
  let inviteLink: string
  let result: Awaited<ReturnType<typeof sendPortalInviteEmail>>
  try {
    const minted = await mintPortalInviteMagicLink(inv.email, inviteId, getBaseUrl())
    inviteLink = minted.url
    const magicLinkToken = minted.token

    // Add the new token to the invite's set (resend is additive — prior links
    // keep working until accept/cancel/expiry). Recorded the moment it's
    // minted, so a send failure or worker restart can't leave it
    // live-but-untracked.
    const { revokeMagicLinkToken } = await import('@/lib/server/auth/magic-link-mint')
    if (!(await appendInviteMagicLinkToken(inviteId, magicLinkToken))) {
      await revokeMagicLinkToken(magicLinkToken) // invite no longer pending; drop it
      throw new ConflictError(
        'INVITE_NOT_PENDING',
        'Invitation is no longer pending — refresh and try again'
      )
    }

    try {
      const { sealedRecipient } = await import('@/lib/server/email/recipient')
      // The same language as the first invitation, never the inviter's browser.
      const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
      result = await sendPortalInviteEmail({
        to: sealedRecipient(minted),
        i18n: await recipientEmailLocale({ email: inv.email }),
        workspaceName: auth.settings.name,
        inviteLink,
      })
    } catch (sendError) {
      // The new link never went out — drop it from the set and revoke it.
      await removeInviteMagicLinkToken(inviteId, magicLinkToken)
      throw sendError
    }
    if (!result.sent) await forgetInviteSend(db, inviteId, updated[0].lastSentAt).catch(() => {})
  } catch (resendError) {
    await forgetInviteSend(db, inviteId, updated[0].lastSentAt).catch(() => {})
    throw resendError
  }

  await recordAuditEvent({
    event: 'portal.invite.resent',
    outcome: 'success',
    actor,
    headers,
    target: { type: 'invitation', id: inviteId },
    metadata: { email: inv.email },
  })

  log.info(
    { invite_id: inviteId, email_sent: result.sent },
    result.sent ? 'portal invite resent' : 'portal invite regenerated, email not configured'
  )
  return { inviteId, emailSent: result.sent, inviteLink: !result.sent ? inviteLink : undefined }
}
export async function recentPortalInvitations() {
  log.debug('fetching portal invites')

  const rows = await db.query.invitation.findMany({
    where: and(
      eq(invitation.kind, 'portal'),
      inArray(invitation.status, ['pending', 'held', 'accepted', 'canceled', 'expired'])
    ),
    orderBy: [
      // Pending first — active invites are most actionable. Held ones have yet
      // to be sent, so they list with them.
      sql`CASE WHEN "invitation"."status" IN ('pending', 'held') THEN 0 ELSE 1 END`,
      // A held invitation may expire or be revoked before its first send.
      // Use its creation date among completed invitations so older rows
      // cannot push it out of the recent list.
      sql`CASE WHEN "invitation"."status" IN ('pending', 'held')
        THEN "invitation"."last_sent_at"
        ELSE COALESCE("invitation"."last_sent_at", "invitation"."created_at")
      END DESC NULLS LAST`,
      sql`"invitation"."created_at" DESC`,
      sql`"invitation"."id" DESC`,
    ],
    limit: 100,
  })

  return rows.map((inv) => ({
    id: inv.id,
    email: inv.email,
    status: inv.status,
    kind: inv.kind,
    createdAt: inv.createdAt.toISOString(),
    lastSentAt: inv.lastSentAt?.toISOString() ?? null,
    expiresAt: inv.expiresAt.toISOString(),
  }))
}
export async function portalInvitationLink(inviteId: InviteId, { actor, headers }: Context) {
  const inv = await db.query.invitation.findFirst({
    where: and(eq(invitation.id, inviteId), eq(invitation.kind, 'portal')),
  })
  if (!inv) throw new NotFoundError('PORTAL_INVITE_NOT_FOUND', 'PORTAL_INVITE_NOT_FOUND')
  // A held invitation has no link until it is sent.
  if (inv.status === 'held') throw heldInviteError()
  if (inv.status !== 'pending')
    throw new ConflictError('INVITE_NOT_PENDING', `Invite is ${inv.status}, cannot mint a link`)
  if (inv.expiresAt && inv.expiresAt < new Date())
    throw new ValidationError('INVITE_EXPIRED', 'Invite has expired')

  const portalUrl = getBaseUrl()
  const { revokeMagicLinkToken } = await import('@/lib/server/auth/magic-link-mint')

  // Mint a fresh link and add it to the set. Minting is additive — it never
  // touches the invite's other outstanding links, so copying doesn't
  // invalidate a link the invitee may already hold. Capping the token at the
  // invite's remaining lifetime keeps it from outliving the invite, and a
  // freshly-minted token always covers that full window (no stale reuse).
  const remainingSeconds = Math.floor((inv.expiresAt.getTime() - Date.now()) / 1000)
  const { url: inviteLink, token } = await mintPortalInviteMagicLink(
    inv.email,
    inv.id,
    portalUrl,
    remainingSeconds
  )
  if (!(await appendInviteMagicLinkToken(inv.id, token))) {
    await revokeMagicLinkToken(token) // invite no longer pending; drop it
    throw new ConflictError(
      'INVITE_NOT_PENDING',
      'Invite is no longer pending — refresh and try again'
    )
  }

  await recordAuditEvent({
    event: 'portal.invite.link_minted',
    outcome: 'success',
    actor,
    headers,
    target: { type: 'invitation', id: inv.id },
    metadata: { email: inv.email },
  })

  return { inviteLink, expiresAt: inv.expiresAt }
}
