/**
 * Subscribing to the status page with just an email address (double opt-in).
 *
 * A request stores what was asked for and the SHA-256 of a random token, then
 * emails a link carrying the token. Nothing is subscribed, and no person is
 * created, until the link's owner confirms it. Confirming turns the address
 * into a contact principal (the account that already holds it, a contact who
 * already has it, or a new contact) with an ordinary status subscription or
 * incident follow, so delivery, unsubscribe links and the plan's subscriber
 * cap work exactly as they do for everyone else.
 *
 * Asking never says whether the address is already known: every accepted
 * request gets the same answer, and an address asked for too often is
 * skipped silently.
 */
import { earlierRows } from '@/lib/server/pagination'
import { createHash, randomBytes } from 'node:crypto'
import {
  db,
  and,
  eq,
  gt,
  isNull,
  lt,
  or,
  desc,
  inArray,
  sql,
  principal,
  user,
  statusComponents,
  statusIncidents,
  statusSubscriptionRequests,
  type StatusSubscriptionRequestScope,
} from '@/lib/server/db'
import type {
  PrincipalId,
  StatusComponentId,
  StatusIncidentId,
  StatusSubscriptionRequestId,
} from '@quackback/ids'
import { realEmail } from '@/lib/shared/anonymous-email'
import { RateLimitError, ValidationError } from '@/lib/shared/errors'
import { incrementBuckets } from '@/lib/server/utils/rate-bucket'
import { logger } from '@/lib/server/logger'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import {
  ENDED_INCIDENT_STATUSES,
  subscriberLimit,
  writeIncidentFollow,
  writeSubscription,
  type StatusSubscriptionTx,
} from './status.subscription'
import type { StatusSubscriptionRequestAdminRow } from './status.types'

const log = logger.child({ component: 'status-email-subscriptions' })

/** How long a confirmation link works. The email says so. */
export const CONFIRM_LINK_TTL_MS = 24 * 60 * 60 * 1000
/**
 * How long a confirmed request is kept, so its link can say "already used".
 * An unconfirmed one is deleted once its link expires: its address is never
 * kept longer than the link works.
 */
const CONFIRMED_REQUEST_KEEP_MS = 7 * 24 * 60 * 60 * 1000

/** Requests one address may ask for per hour; past it they are skipped silently. */
export const REQUESTS_PER_EMAIL_PER_HOUR = 3
/** Requests one visitor address (IP) may make per hour; past it they are refused. */
export const REQUESTS_PER_IP_PER_HOUR = 10
/**
 * Requests the whole page may take per hour and per day, from every visitor
 * together, so visitors spread over many addresses cannot send the
 * workspace's confirmation email without limit. Past it they are refused.
 */
export const REQUESTS_PER_WORKSPACE_PER_HOUR = 100
export const REQUESTS_PER_WORKSPACE_PER_DAY = 500
/** Requests waiting to be confirmed at once; past it new ones are refused. */
export const MAX_PENDING_REQUESTS = 1000
const RATE_WINDOW_SECONDS = 60 * 60
const DAY_SECONDS = 24 * 60 * 60

/** What an email subscription asks for. */
export type EmailSubscriptionTarget =
  | { scope: 'page' }
  | { scope: 'components'; componentIds: StatusComponentId[] }
  | { scope: 'incident'; incidentId: StatusIncidentId }

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** The address as stored and compared: trimmed and lowercased. */
export function normalizeSubscriberEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * Ask for an email subscription: store the request and email its confirmation
 * link. Resolves the same way whether or not the address is known, and
 * whether or not its own hourly budget let the email go out. Throws only on
 * input that is wrong whoever sends it (a placeholder address) or when this
 * visitor's address (IP) has asked too often.
 */
export async function requestEmailSubscription(input: {
  email: string
  target: EmailSubscriptionTarget
  ip: string
}): Promise<void> {
  const email = normalizeSubscriberEmail(input.email)
  if (!realEmail(email)) {
    throw new ValidationError('INVALID_EMAIL', 'Enter a valid email address')
  }

  const tooMany = () =>
    new RateLimitError(RATE_WINDOW_SECONDS, 'Too many requests. Please try again later.')
  const countsUnread = () => {
    log.warn('status email subscription refused: its rate counters could not be read')
    return tooMany()
  }
  const [ipCount, emailCount] = await incrementBuckets([
    { key: `status-subscribe:ip:${input.ip}`, windowSeconds: RATE_WINDOW_SECONDS },
    { key: `status-subscribe:email:${sha256(email)}`, windowSeconds: RATE_WINDOW_SECONDS },
  ])
  // Each request sends an email to an address nobody has proven: a count
  // that could not be read refuses it (fails closed).
  if (ipCount === null || emailCount === null) throw countsUnread()
  if (ipCount > REQUESTS_PER_IP_PER_HOUR) throw tooMany()
  if (emailCount > REQUESTS_PER_EMAIL_PER_HOUR) {
    log.info('status email subscription skipped: address asked too often')
    return
  }
  // The page's caps count only requests that would send, so one visitor's
  // refused or skipped requests never use them up for everyone.
  const [hourCount, dayCount] = await incrementBuckets([
    { key: 'status-subscribe:page:hour', windowSeconds: RATE_WINDOW_SECONDS },
    { key: 'status-subscribe:page:day', windowSeconds: DAY_SECONDS },
  ])
  if (hourCount === null || dayCount === null) throw countsUnread()
  if (hourCount > REQUESTS_PER_WORKSPACE_PER_HOUR || dayCount > REQUESTS_PER_WORKSPACE_PER_DAY) {
    log.warn('status email subscription refused: the page asked too often')
    throw tooMany()
  }

  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  await db
    .delete(statusSubscriptionRequests)
    .where(
      or(
        and(
          isNull(statusSubscriptionRequests.confirmedAt),
          lt(statusSubscriptionRequests.expiresAt, new Date(now))
        ),
        lt(statusSubscriptionRequests.expiresAt, new Date(now - CONFIRMED_REQUEST_KEEP_MS))
      )
    )
  if ((await countPendingSubscriptionRequests()) >= MAX_PENDING_REQUESTS) {
    log.warn('status email subscription refused: too many requests wait to be confirmed')
    throw tooMany()
  }
  await db.insert(statusSubscriptionRequests).values({
    email,
    tokenHash: sha256(token),
    scope: input.target.scope,
    componentIds: input.target.scope === 'components' ? input.target.componentIds : [],
    incidentId: input.target.scope === 'incident' ? input.target.incidentId : null,
    expiresAt: new Date(now + CONFIRM_LINK_TTL_MS),
  })

  try {
    await sendConfirmEmail(email, token, input.target)
  } catch (err) {
    // The answer must not depend on the send: an address that bounces would
    // otherwise read differently from one that does not.
    log.error({ err }, 'status subscribe confirmation email failed')
  }
}

async function sendConfirmEmail(
  email: string,
  token: string,
  target: EmailSubscriptionTarget
): Promise<void> {
  const [{ sendStatusSubscribeConfirmEmail }, { buildHookContext }, { sectionUrl }] =
    await Promise.all([
      import('@quackback/email'),
      import('@/lib/server/events/hook-context'),
      import('@/lib/shared/section-links'),
    ])
  const { hookOrigins } = await import('@/lib/server/events/hook-origins')
  const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
  const { resolveSender } = await import('@/lib/server/domains/channel-accounts/sender-resolver')
  const context = await buildHookContext()
  if (!context) throw new Error('workspace settings missing')
  const confirmUrl = sectionUrl(
    'status',
    `/status/confirm?token=${encodeURIComponent(token)}`,
    hookOrigins(context)
  )
  const [scope, i18n, sender] = await Promise.all([
    describeTarget(target),
    recipientEmailLocale({ email }),
    resolveSender({ surface: 'status' }),
  ])
  await sendStatusSubscribeConfirmEmail({
    to: email,
    workspaceName: context.workspaceName,
    scope,
    confirmUrl,
    logoUrl: context.logoUrl ?? undefined,
    i18n,
    from: sender?.from,
    fromDisplayName: sender?.senderName ?? undefined,
  })
}

/** What the email and the confirm page say the subscription is for. */
async function describeTarget(
  target: EmailSubscriptionTarget
): Promise<
  { kind: 'page' } | { kind: 'components'; names: string[] } | { kind: 'incident'; title: string }
> {
  if (target.scope === 'components') {
    const { componentPublicName, componentReadFilter } = await import('@/lib/server/policy/status')
    const rows = await db
      .select({ id: statusComponents.id, name: componentPublicName() })
      .from(statusComponents)
      .where(and(inArray(statusComponents.id, target.componentIds), componentReadFilter('public')))
    const byId = new Map(rows.map((r) => [String(r.id), r.name]))
    return {
      kind: 'components',
      names: target.componentIds.flatMap((id) => byId.get(String(id)) ?? []),
    }
  }
  if (target.scope === 'incident') {
    const [row] = await db
      .select({ title: statusIncidents.title })
      .from(statusIncidents)
      .where(eq(statusIncidents.id, target.incidentId))
      .limit(1)
    return { kind: 'incident', title: row?.title ?? '' }
  }
  return { kind: 'page' }
}

type StoredRequest = typeof statusSubscriptionRequests.$inferSelect

function targetOf(row: StoredRequest): EmailSubscriptionTarget {
  if (row.scope === 'incident' && row.incidentId) {
    return { scope: 'incident', incidentId: row.incidentId }
  }
  if (row.scope === 'components') {
    return { scope: 'components', componentIds: row.componentIds as StatusComponentId[] }
  }
  return { scope: 'page' }
}

/** Why a link cannot be confirmed. */
export type ConfirmLinkProblem = 'invalid' | 'expired' | 'used'

/** What a confirmation link would do, read without changing anything. */
export type ConfirmLinkPreview =
  | {
      state: 'confirm'
      email: string
      scope: StatusSubscriptionRequestScope
      componentNames: string[]
      incidentTitle: string | null
    }
  | { state: ConfirmLinkProblem }

function problemOf(row: StoredRequest | undefined, now: Date): ConfirmLinkProblem | null {
  if (!row) return 'invalid'
  if (row.confirmedAt) return 'used'
  if (row.expiresAt <= now) return 'expired'
  return null
}

async function findRequest(token: string): Promise<StoredRequest | undefined> {
  const [row] = await db
    .select()
    .from(statusSubscriptionRequests)
    .where(eq(statusSubscriptionRequests.tokenHash, sha256(token)))
    .limit(1)
  return row
}

/**
 * What confirming this link would subscribe its owner to. Read-only: mail
 * scanners open every link in a message, so opening one must change nothing.
 */
export async function previewConfirmLink(token: string): Promise<ConfirmLinkPreview> {
  const row = await findRequest(token)
  const problem = problemOf(row, new Date())
  if (problem || !row) return { state: problem ?? 'invalid' }
  const described = await describeTarget(targetOf(row))
  return {
    state: 'confirm',
    email: row.email,
    scope: row.scope,
    componentNames: described.kind === 'components' ? described.names : [],
    incidentTitle: described.kind === 'incident' ? described.title : null,
  }
}

/** The outcome of confirming a link. */
export type ConfirmLinkResult =
  | {
      state: 'confirmed'
      principalId: PrincipalId
      requestId: StatusSubscriptionRequestId
      scope: StatusSubscriptionRequestScope
      incidentId: StatusIncidentId | null
      componentCount: number
    }
  | { state: ConfirmLinkProblem }
  /** The incident it follows has ended (or is gone) since the link was sent. */
  | { state: 'incident_ended' }
  /** The workspace's plan has no room for another subscriber. */
  | { state: 'full' }

/**
 * Confirm an email subscription: the address becomes a contact principal and
 * the subscription it asked for is made. The link works once.
 */
export async function confirmEmailSubscription(token: string): Promise<ConfirmLinkResult> {
  // Read before the transaction opens: the read uses its own connection.
  const limit = await subscriberLimit()
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(statusSubscriptionRequests)
        .where(eq(statusSubscriptionRequests.tokenHash, sha256(token)))
        .limit(1)
        .for('update')
      const problem = problemOf(row, new Date())
      if (problem || !row) return { state: problem ?? 'invalid' }

      const target = targetOf(row)
      if (target.scope === 'incident' && !(await isIncidentOpen(tx, target.incidentId))) {
        return { state: 'incident_ended' as const }
      }

      const principalId = await contactPrincipalFor(tx, row.email)
      if (target.scope === 'incident') {
        await writeIncidentFollow(tx, limit, principalId, target.incidentId, 'email')
      } else {
        await writeSubscription(
          tx,
          limit,
          principalId,
          target.scope,
          target.scope === 'components' ? target.componentIds : [],
          'email'
        )
      }
      await tx
        .update(statusSubscriptionRequests)
        .set({ confirmedAt: new Date() })
        .where(eq(statusSubscriptionRequests.id, row.id))
      return {
        state: 'confirmed' as const,
        principalId,
        requestId: row.id,
        scope: row.scope,
        incidentId: row.incidentId,
        componentCount: row.componentIds.length,
      }
    })
  } catch (err) {
    if (err instanceof TierLimitError) return { state: 'full' }
    throw err
  }
}

async function isIncidentOpen(
  tx: StatusSubscriptionTx,
  incidentId: StatusIncidentId
): Promise<boolean> {
  const [row] = await tx
    .select({ status: statusIncidents.status, deletedAt: statusIncidents.deletedAt })
    .from(statusIncidents)
    .where(eq(statusIncidents.id, incidentId))
    .limit(1)
  return (
    !!row &&
    row.deletedAt === null &&
    !(ENDED_INCIDENT_STATUSES as readonly string[]).includes(row.status)
  )
}

/**
 * The principal a confirmed address subscribes as. Its owner proved they hold
 * it, so it may be the account that already uses it, else a contact (a
 * principal with no account) that already carries it, else a new contact.
 * Serialized per address, so two confirmations at once make one contact.
 */
async function contactPrincipalFor(tx: StatusSubscriptionTx, email: string): Promise<PrincipalId> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`quackback:status_contact:${email}`}))`
  )
  const [account] = await tx
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = ${email}`)
    .limit(1)
  const { createPrincipal, ensurePrincipalForUser } =
    await import('@/lib/server/domains/principals/principal.factory')
  if (account) {
    const { principal: held } = await ensurePrincipalForUser(
      { userId: account.id, role: 'user' },
      tx
    )
    return held.id
  }
  const [contact] = await tx
    .select({ id: principal.id })
    .from(principal)
    .where(
      and(
        eq(principal.type, 'anonymous'),
        isNull(principal.userId),
        sql`lower(${principal.contactEmail}) = ${email}`
      )
    )
    .limit(1)
  if (contact) return contact.id
  const created = await createPrincipal(
    { role: 'user', type: 'anonymous', contactEmail: email },
    tx
  )
  return created.id
}

/** Email subscriptions still waiting to be confirmed, newest first, for the admin. */
export async function listPendingSubscriptionRequests(
  limit = 200,
  cursor?: StatusSubscriptionRequestId
): Promise<StatusSubscriptionRequestAdminRow[]> {
  const rows = await db
    .select({
      id: statusSubscriptionRequests.id,
      email: statusSubscriptionRequests.email,
      scope: statusSubscriptionRequests.scope,
      componentIds: statusSubscriptionRequests.componentIds,
      incidentTitle: statusIncidents.title,
      createdAt: statusSubscriptionRequests.createdAt,
      expiresAt: statusSubscriptionRequests.expiresAt,
    })
    .from(statusSubscriptionRequests)
    .leftJoin(statusIncidents, eq(statusSubscriptionRequests.incidentId, statusIncidents.id))
    .where(and(pendingRequest(), await earlierRows(statusSubscriptionRequests, cursor)))
    .orderBy(desc(statusSubscriptionRequests.createdAt), desc(statusSubscriptionRequests.id))
    .limit(limit)
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    scope: r.scope,
    componentCount: r.componentIds.length,
    incidentTitle: r.incidentTitle,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  }))
}

/** How many email subscriptions are waiting to be confirmed. */
export async function countPendingSubscriptionRequests(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(statusSubscriptionRequests)
    .where(pendingRequest())
  return row?.count ?? 0
}

function pendingRequest() {
  return and(
    isNull(statusSubscriptionRequests.confirmedAt),
    gt(statusSubscriptionRequests.expiresAt, new Date())
  )
}

/** Withdraw a waiting request: its link stops working. Returns whether one was waiting. */
export async function deletePendingSubscriptionRequest(
  id: StatusSubscriptionRequestId
): Promise<{ removed: boolean }> {
  const rows = await db
    .delete(statusSubscriptionRequests)
    .where(
      and(eq(statusSubscriptionRequests.id, id), isNull(statusSubscriptionRequests.confirmedAt))
    )
    .returning({ id: statusSubscriptionRequests.id })
  return { removed: rows.length > 0 }
}
