import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '@/lib/shared/errors'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { z } from 'zod'
import type { InviteId, PrincipalId, RoleId, UserId } from '@quackback/ids'
import { db, invitation, principal, user, and, eq } from '@/lib/server/db'
import { ROLE_RANK, assertNotWidgetScope, toSessionScope, type Role } from '@/lib/shared/roles'
import {
  createPrincipal,
  setPrincipalRole,
  syncPrincipalProfileById,
} from '@/lib/server/domains/principals/principal.factory'
import { lockTeamRoles } from '@/lib/server/domains/roles/role-write-lock'
import { getPublicUrlOrNull } from '@/lib/server/storage/s3'
import { getSession } from '@/lib/server/auth/session'
import { cacheDel } from '@/lib/server/cache'
import { logger } from '@/lib/server/logger'
import { publishInboxScopeChanged } from '@/lib/server/realtime/inbox-scope-invalidate'

const log = logger.child({ component: 'invitations' })

/**
 * Get invitation details for the complete-signup page.
 * Returns invite info + whether password auth is enabled.
 *
 * Note: Uses createServerFn directly instead of withAuth because this needs to be
 * accessible to newly authenticated users who may not yet have a member record.
 */
export const getInvitationDetailsFn = createServerFn({ method: 'GET' })
  .validator((invitationId: string) => invitationId)
  .handler(async ({ data: invitationId }) => {
    log.debug({ invitation_id: invitationId }, 'get invitation details: entry')

    const session = await getSession()
    if (!session?.user) {
      log.warn('get invitation details: no session')
      throw new UnauthorizedError('Not authenticated')
    }

    log.debug({ user_id: session.user.id }, 'get invitation details: session resolved')

    const [inv, settings, authConfig] = await Promise.all([
      db.query.invitation.findFirst({
        where: and(eq(invitation.id, invitationId as InviteId), eq(invitation.kind, 'team')),
        with: { inviter: true },
      }),
      db.query.settings.findFirst(),
      import('@/lib/server/domains/settings/settings.service').then((m) => m.getPublicAuthConfig()),
    ])

    if (!inv) {
      log.warn({ invitation_id: invitationId }, 'get invitation details: invitation not found')
      throw new NotFoundError(
        'INVITATION_NOT_FOUND',
        'This invitation could not be found. It may have been cancelled. Please contact your administrator.'
      )
    }

    log.debug(
      { invitation_id: invitationId, status: inv.status },
      'get invitation details: invitation found'
    )

    if (inv.status !== 'pending') {
      log.warn(
        { invitation_id: invitationId, status: inv.status },
        'get invitation details: invalid status'
      )
      throw new ConflictError(
        'INVITATION_NOT_PENDING',
        inv.status === 'accepted'
          ? "This invitation has already been accepted. If you're having trouble accessing the dashboard, try signing in."
          : 'This invitation has been cancelled. Please ask your administrator to send a new one.'
      )
    }

    if (new Date(inv.expiresAt) < new Date()) {
      log.warn({ invitation_id: invitationId }, 'get invitation details: invitation expired')
      throw new ConflictError(
        'INVITATION_EXPIRED',
        'This invitation has expired. Please ask your administrator to resend it.'
      )
    }

    // Verify the authenticated user's email matches the invitation
    if (inv.email.toLowerCase() !== session.user.email?.toLowerCase()) {
      log.warn(
        { invitation_id: invitationId, user_id: session.user.id },
        'get invitation details: email mismatch'
      )
      throw new ForbiddenError(
        'INVITATION_EMAIL_MISMATCH',
        'This invitation was sent to a different email address. Please sign in with the email address that received the invitation, or ask your administrator to send a new invitation to your current email.'
      )
    }

    // If the user existed before this invitation, they already have an auth method —
    // skip password setup entirely (it's just a role upgrade).
    // For new users created by the magic link, offer optional password setup.
    const isExistingUser = new Date(session.user.createdAt) < inv.createdAt
    const passwordEnabled = !isExistingUser && (authConfig.oauth.password ?? true)

    log.debug(
      {
        invitation_id: invitationId,
        password_enabled: passwordEnabled,
        is_existing_user: isExistingUser,
      },
      'get invitation details: ok'
    )

    return {
      invite: {
        name: inv.name,
        email: inv.email,
        role: inv.role,
        workspaceName: settings?.name ?? 'Quackback',
        inviterName: inv.inviter?.name ?? null,
      },
      passwordEnabled,
    }
  })

const acceptInvitationSchema = z.object({
  invitationId: z.string(),
  name: z.string().min(2).optional(),
})

/**
 * Accept a team invitation.
 *
 * This server function replaces Better Auth's organization plugin acceptInvitation.
 * Every rejection (expired, email mismatch, terminal states) is validated before
 * the invite is claimed, so a rejected accept never mutates the invite's status.
 * The claim and its principal/user side effects then commit atomically in one
 * transaction, so a failure rolls the claim back rather than resetting it by hand.
 *
 * A session whose email is not verified is refused with a returned value
 * (`ok: false`), the same rule the portal invite accept applies.
 *
 * Note: Uses createServerFn directly instead of withAuth because this needs to be
 * accessible to newly authenticated users who may not yet have a member record.
 */
export const acceptInvitationFn = createServerFn({ method: 'POST' })
  .validator(acceptInvitationSchema)
  .handler(async ({ data }) => {
    const { invitationId, name } = data
    log.debug({ invitation_id: invitationId }, 'accept invitation: entry')
    // Get current session
    const session = await getSession()
    if (!session?.user) {
      log.warn('accept invitation: no session')
      throw new UnauthorizedError(
        'Your session has expired. Please sign in again using the invitation link.'
      )
    }

    const userId = session.user.id as UserId
    const userEmail = session.user.email?.toLowerCase()
    log.debug({ user_id: userId }, 'accept invitation: session resolved')

    if (!userEmail) {
      throw new ValidationError(
        'ACCOUNT_EMAIL_MISSING',
        'Your account is missing an email address. Please contact your administrator.'
      )
    }

    // Validate everything up front. The `kind='team'` guard ensures portal
    // invites cannot be consumed here.
    const inv = await db.query.invitation.findFirst({
      where: and(eq(invitation.id, invitationId as InviteId), eq(invitation.kind, 'team')),
    })

    if (!inv) {
      log.warn({ invitation_id: invitationId }, 'accept invitation: not found')
      throw new NotFoundError(
        'INVITATION_NOT_FOUND',
        'This invitation could not be found. It may have been cancelled.'
      )
    }

    if (inv.status === 'accepted') {
      throw new ConflictError(
        'INVITATION_ALREADY_ACCEPTED',
        'This invitation has already been accepted'
      )
    }

    // Accepting takes proof of the invited mailbox, and a session's matching
    // address alone is not that proof. The emailed link verifies the address
    // as it signs the person in, so a session that is not verified did not
    // come through it. Returned as a value, before any write, so the page can
    // say what to do. It sits after the accepted check so a returning
    // teammate still reads the accepted state.
    if (!session.user.emailVerified) {
      log.warn({ invitation_id: invitationId }, 'accept invitation: email not verified')
      return { ok: false as const, code: 'EMAIL_NOT_VERIFIED' as const }
    }

    const isExpired = inv.status === 'expired' || new Date(inv.expiresAt) < new Date()
    if (isExpired) {
      // Mark a stale pending invite as expired (guarded on status='pending'
      // so a concurrent accept is never clobbered). Never reopen to 'pending'.
      if (inv.status === 'pending') {
        await db
          .update(invitation)
          .set({ status: 'expired' })
          .where(and(eq(invitation.id, invitationId as InviteId), eq(invitation.status, 'pending')))
      }
      throw new ConflictError(
        'INVITATION_EXPIRED',
        'This invitation has expired. Please ask your administrator to resend it.'
      )
    }

    if (inv.status !== 'pending') {
      log.warn(
        { invitation_id: invitationId, status: inv.status },
        'accept invitation: invalid status'
      )
      throw new ConflictError(
        'INVITATION_CANCELLED',
        'This invitation has been cancelled. Please ask your administrator to send a new one.'
      )
    }

    if (inv.email.toLowerCase() !== userEmail) {
      throw new ForbiddenError(
        'INVITATION_EMAIL_MISMATCH',
        'This invitation was sent to a different email address. Please sign in with the correct email.'
      )
    }

    const role = (inv.role || 'member') as Role
    const displayName = name?.trim() || undefined

    // Past the plan's custom-role cap (after the plan limits grace) the
    // invite's custom role goes to nobody new: it lands as the plain member.
    // Decided here, before the transaction: the plan check reads through the
    // shared pool, which must not be asked for a second connection while the
    // transaction holds one.
    const invitedRoleId =
      role === 'member' ? ((inv.roleId as RoleId | null) ?? undefined) : undefined
    let invitedRoleHeld = false
    if (invitedRoleId) {
      const { isCustomRoleHeld } = await import('@/lib/server/domains/roles/role.plan-lock')
      invitedRoleHeld = await isCustomRoleHeld(invitedRoleId)
    }

    // Claim the invite and apply the membership side effects atomically:
    // a partial failure rolls the claim back, so a claimed invite can never
    // be left without its principal/user writes. The seat backstop runs
    // inside this transaction (settings row lock + member count) so two
    // racing accepts cannot both create a seat.
    const cacheKeysToBust: string[] = []
    // A role write inside this transaction says whose inbox scope it moved;
    // the signal goes out only after the commit, so a reload reads the new rows.
    const scopeChangedFor: PrincipalId[] = []
    const claimed = await db.transaction(async (tx) => {
      const { lockSeatLedger, enforceSeatLimit } =
        await import('@/lib/server/domains/principals/seat-limit')
      await lockSeatLedger(tx)
      await lockTeamRoles(tx)
      // Removal may have finished while the person was accepting. Only an
      // existing teammate can use the invitation without taking a new seat.
      const existingPrincipal = await tx.query.principal.findFirst({
        where: eq(principal.userId, userId),
      })
      if (existingPrincipal?.role !== 'admin' && existingPrincipal?.role !== 'member') {
        await enforceSeatLimit({ convertingInvite: true, executor: tx })
      }

      // Conditional update prevents double-accept races (double-click,
      // network retry): zero rows means someone else changed it first.
      const [row] = await tx
        .update(invitation)
        .set({ status: 'accepted' })
        .where(
          and(
            eq(invitation.id, invitationId as InviteId),
            eq(invitation.status, 'pending'),
            eq(invitation.kind, 'team')
          )
        )
        .returning()

      if (!row) {
        const fresh = await tx.query.invitation.findFirst({
          where: and(eq(invitation.id, invitationId as InviteId), eq(invitation.kind, 'team')),
        })
        log.warn(
          { invitation_id: invitationId, status: fresh?.status },
          'accept invitation: claim failed'
        )
        throw new ConflictError(
          'INVITATION_NOT_PENDING',
          fresh?.status === 'accepted'
            ? 'This invitation has already been accepted'
            : 'This invitation has been cancelled. Please ask your administrator to send a new one.'
        )
      }

      // A custom-role invite (row.roleId) rides role='member'; the role
      // writer records the workspace assignment in the same transaction.
      // SET NULL on role deletion means a stale invite degrades to its
      // plain legacy role.
      // Defense-in-depth: a roleId only ever rides a member invite (send
      // enforces it); drop it for any other stored role.
      let assignRoleId =
        role === 'member' ? ((row.roleId as RoleId | null) ?? undefined) : undefined
      // A held custom role lands as the plain member. A role that changed
      // since the check above was not checked, so it is treated as held.
      if (assignRoleId) {
        if (invitedRoleHeld || assignRoleId !== invitedRoleId) {
          log.info(
            { invitation_id: invitationId },
            'accept invitation: custom role held by the plan'
          )
          assignRoleId = undefined
        }
      }

      if (existingPrincipal) {
        // Promote only when the invite grants a strictly higher role. An
        // unrankable stored role sorts lowest, so it always upgrades. A
        // custom grant also applies to an existing member (the inviter
        // chose that role for them) — but never demotes an admin.
        const existingRank = ROLE_RANK[existingPrincipal.role as Role] ?? -1
        const promotes = ROLE_RANK[role] > existingRank
        const grantsCustom =
          assignRoleId != null && role === 'member' && existingPrincipal.role !== 'admin'
        if (promotes || grantsCustom) {
          const result = await setPrincipalRole(
            { principalId: existingPrincipal.id as PrincipalId },
            promotes ? role : 'member',
            { executor: tx, assignRoleId }
          )
          cacheKeysToBust.push(...result.cacheKeysToBust)
          if (result.scopeChangedFor) scopeChangedFor.push(result.scopeChangedFor)
        }
        if (displayName) {
          await syncPrincipalProfileById(existingPrincipal.id as PrincipalId, { displayName }, tx)
        }
      } else {
        // Create new principal (the user row already exists from magic-link).
        // Plain create — NOT ensure — so a racing lazy 'user' create can't
        // silently swallow the invited member/admin role.
        const created = await createPrincipal(
          { userId, role, displayName: displayName ?? null },
          tx
        )
        if (assignRoleId) {
          const result = await setPrincipalRole({ principalId: created.id as PrincipalId }, role, {
            executor: tx,
            assignRoleId,
            knownUserId: userId,
          })
          cacheKeysToBust.push(...result.cacheKeysToBust)
          if (result.scopeChangedFor) scopeChangedFor.push(result.scopeChangedFor)
        }
      }

      // Update user name if provided
      if (displayName) {
        await tx.update(user).set({ name: displayName }).where(eq(user.id, userId))
      }

      return row
    })

    // Bust the principal cache only after the role write is committed.
    await Promise.all(cacheKeysToBust.map((key) => cacheDel(key)))
    publishInboxScopeChanged(scopeChangedFor)

    log.debug({ invitation_id: invitationId, role: claimed.role }, 'accept invitation: claimed')

    // The invite is accepted — revoke every token in its set so no other
    // emailed/copied link for this invite can still sign anyone in. (The link
    // just used was already consumed by the magic-link verify; siblings from
    // resends/copies would otherwise stay live until their 30-day expiry.)
    // Best-effort: the membership is already committed, so a cleanup failure
    // here must NOT fail the accept: log it and move on (the stray tokens
    // still expire with the invite).
    try {
      const { revokeMagicLinkTokens } = await import('@/lib/server/auth/magic-link-mint')
      await revokeMagicLinkTokens(claimed.magicLinkTokens)
    } catch (revokeError) {
      log.error({ err: revokeError }, 'token revoke failed')
    }

    log.info({ invitation_id: invitationId }, 'accept invitation: accepted')
    return { ok: true as const, invitationId: invitationId as InviteId }
  })

/**
 * Set a password for the current user via Better Auth's internal API.
 *
 * Better Auth's setPassword endpoint has no HTTP path (server-side only),
 * so we must call auth.api.setPassword() from a server function.
 */
export const setPasswordFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      newPassword: z.string().min(8),
      /** Drop every session except the current one. Off by default so
       *  complete-signup can set a first password without kicking the
       *  just-minted session; the profile recovery form turns it on. */
      revokeOtherSessions: z.boolean().optional(),
    })
  )
  .handler(async ({ data }) => {
    const session = await getSession()
    if (!session?.user) {
      throw new UnauthorizedError('Not authenticated')
    }
    assertNotWidgetScope(toSessionScope(session.session.scope))
    const headers = getRequestHeaders()
    const { auth } = await import('@/lib/server/auth')
    await auth.api.setPassword({
      body: { newPassword: data.newPassword },
      headers,
    })
    if (data.revokeOtherSessions) {
      await auth.api.revokeOtherSessions({ headers })
    }
    return { status: true }
  })

/**
 * Get workspace branding for the invite page.
 * Public - no authentication required.
 */
export const getInviteBrandingFn = createServerFn({ method: 'GET' })
  .validator((invitationId: string) => invitationId)
  .handler(async ({ data: invitationId }) => {
    const [settings, inv] = await Promise.all([
      db.query.settings.findFirst(),
      db.query.invitation
        .findFirst({
          where: and(eq(invitation.id, invitationId as InviteId), eq(invitation.kind, 'team')),
          with: { inviter: true },
        })
        .catch(() => null),
    ])

    return {
      workspaceName: settings?.name ?? 'Quackback',
      logoUrl: getPublicUrlOrNull(settings?.logoKey),
      inviterName: inv?.inviter?.name ?? null,
    }
  })
