import { sendWorkflowNotificationEmail } from '@quackback/email'
import { withEmailIdempotencyKey } from '@quackback/email/idempotency'
import type { ConversationId, PrincipalId, TeamId, TicketId } from '@quackback/ids'
import {
  and,
  conversations,
  db,
  eq,
  inArray,
  isNull,
  jobQueue,
  principal,
  sql,
  teamMembers,
  teams,
  ticketConversations,
  tickets,
  user,
  type Transaction,
} from '@/lib/server/db'
import { recipientEmailLocale } from '@/lib/server/email/email-locale'
import { buildHookContext } from '@/lib/server/events/hook-context'
import { isTestEvent } from '@/lib/server/events/test-event'
import { enqueueJobs, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { kvGet, kvSet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { currentOwnerSql } from '@/lib/server/policy/current-owner'
import { realEmail } from '@/lib/shared/anonymous-email'
import { interpolate } from '@/lib/shared/workflows/interpolate'
import { createNotificationsBatch } from '../notifications/notification.service'
import { teammateView } from '../notifications/recipient-scope'
import { withoutPausedSeats } from '../plan-limits/plan-limits.seats'
import { shouldNotify } from '../subscriptions/notification-matrix'
import { batchGetNotificationPreferences } from '../subscriptions/subscription.service'
import type { SubjectContext } from './action.executor'
import { logRunEvent } from './workflow-run-events'
import { resolveTicketVariables, resolveWorkflowVariables } from './workflow-variables'
import {
  MAX_NOTIFICATION_PEOPLE,
  MAX_NOTIFICATION_LENGTH,
  type NotifyTeammatesAction,
} from './workflow.schemas'

const type = 'workflow_notification'
const hourlyLimit = 100

interface Target {
  /** Null for a run on a ticket with no conversation. */
  conversationId: ConversationId | null
  ticketId?: TicketId
  workflowId: string
}

async function linkedTicket(conversationId: ConversationId, executor: Transaction | typeof db) {
  const [row] = await executor
    .select({ id: ticketConversations.ticketId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
  return row?.id
}

async function standaloneTicket(id: TicketId | undefined, tx: Transaction) {
  if (!id) return
  const [row] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .leftJoin(
      ticketConversations,
      and(
        eq(ticketConversations.ticketId, tickets.id),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt), isNull(ticketConversations.ticketId)))
  return row?.id
}

// A linked ticket and its conversation can move independently. Message variables
// refer to the conversation even when a ticket date started the workflow.
async function recipients(target: Target, ids: PrincipalId[], tx: Transaction) {
  const { conversationId, workflowId } = target
  // A ticket linked since then is checked too; one that was replaced ends it.
  // So does a conversation linked to a ticket that had none.
  const ticketId = conversationId
    ? await linkedTicket(conversationId, tx)
    : await standaloneTicket(target.ticketId, tx)
  if (
    !ids.length ||
    (!conversationId && !ticketId) ||
    (target.ticketId && target.ticketId !== ticketId) ||
    (await isTestEvent({ payload: target }, tx))
  )
    return []
  const people = await tx
    .select({ id: principal.id, type: principal.type, role: principal.role, email: user.email })
    .from(principal)
    .innerJoin(user, eq(principal.userId, user.id))
    .where(
      and(
        inArray(principal.id, ids),
        isNull(principal.blockedAt),
        isNull(principal.testOwnerPrincipalId)
      )
    )
    .for('share')
  const chat = conversationId
    ? await teammateView({ kind: 'conversation', id: conversationId }, people, tx)
    : null
  const ticket = ticketId ? await teammateView({ kind: 'ticket', id: ticketId }, people, tx) : null
  const prefs = await batchGetNotificationPreferences(ids, tx)
  return people.flatMap(({ id, email }) => {
    if ((chat && !chat.visible.has(id)) || (ticket && !ticket.visible.has(id))) return []
    const preferences = prefs.get(id)!
    const allows = (channel: 'inApp' | 'email') =>
      shouldNotify(preferences, type, channel) &&
      shouldNotify(preferences, 'workflow.' + workflowId, channel)
    const inApp = allows('inApp')
    const address = allows('email') ? realEmail(email) : null
    return inApp || address ? [{ id, inApp, address }] : []
  })
}

async function audience(action: NotifyTeammatesAction, ctx: SubjectContext, ticketId?: TicketId) {
  const ids = new Set((action.principalIds ?? []) as PrincipalId[])
  const groups = new Set<TeamId>()
  if (action.teamId) groups.add(action.teamId as TeamId)
  if (action.assignee) {
    const [owner] =
      ticketId && (ctx.ticketNotification || !ctx.conversationId)
        ? await db
            .select({
              id: currentOwnerSql(tickets.assigneePrincipalId),
              team: tickets.assigneeTeamId,
            })
            .from(tickets)
            .where(eq(tickets.id, ticketId))
        : await db
            .select({
              id: currentOwnerSql(conversations.assignedAgentPrincipalId),
              team: conversations.assignedTeamId,
            })
            .from(conversations)
            .where(eq(conversations.id, ctx.conversationId!))
    if (owner?.id) ids.add(owner.id)
    else if (owner?.team) groups.add(owner.team)
  }
  const members = groups.size
    ? await db
        .select({ id: teamMembers.principalId, team: teams.id })
        .from(teams)
        .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
        .where(and(inArray(teams.id, [...groups]), isNull(teams.deletedAt)))
        .limit(MAX_NOTIFICATION_PEOPLE * 2 + 1)
    : []
  for (const row of members) if (row.id) ids.add(row.id)
  const named = action.principalIds as PrincipalId[] | undefined
  const present = named?.length
    ? await db
        .select({ id: principal.id })
        .from(principal)
        .where(
          and(
            inArray(principal.id, named),
            eq(principal.type, 'user'),
            inArray(principal.role, ['admin', 'member'])
          )
        )
    : []
  return {
    ids: [...ids],
    missingTeam: !!action.teamId && !members.some((m) => m.team === action.teamId),
    missingAgent: named?.some((id) => !present.some((p) => p.id === id)),
  }
}

export async function notifyTeammates(
  action: NotifyTeammatesAction & { nodeId?: string },
  ctx: SubjectContext
) {
  const { conversationId, runId, workflowId, workflowName, subjectPrincipalId, onNotification } =
    ctx
  if (!runId || !workflowId || !action.nodeId || !workflowName || !onNotification)
    throw new Error('Notification requires a workflow run')
  const key = 'workflow:notification:' + runId + ':' + action.nodeId
  const ticketId = conversationId ? await linkedTicket(conversationId, db) : ctx.ticketId
  const target = { conversationId, ticketId, workflowId }
  const requested = await audience(action, ctx, ticketId)
  const oversized = requested.ids.length > MAX_NOTIFICATION_PEOPLE
  const ids =
    oversized || (!ticketId && ctx.ticketNotification)
      ? []
      : await withoutPausedSeats(requested.ids)
  const variables = conversationId
    ? await resolveWorkflowVariables(conversationId)
    : await resolveTicketVariables(ctx.ticketId!)
  const message = interpolate(action.message, variables).trim().slice(0, MAX_NOTIFICATION_LENGTH)
  const subject = subjectPrincipalId ?? null
  return db.transaction(async (tx) => {
    const executor = { executor: tx }
    // Serialize just this workflow. The rolling window holds at most 100 timestamps.
    const bucket = 'workflow:notification:hour:' + workflowId
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${bucket},0))`)
    if (!(await kvSetNx(key, true, 30 * 86400, executor))) {
      await onNotification(tx, false)
      return false
    }
    const people = message ? await recipients(target, ids, tx) : []
    const now = Date.now()
    const recent = ((await kvGet<number[]>(bucket, executor)) ?? []).filter(
      (at) => at > now - 3600000
    )
    const limited = oversized || recent.length + people.length > hourlyLimit
    const delivered = !limited && people.length > 0
    await onNotification(tx, delivered)
    if (requested.missingTeam)
      await logRunEvent(runId, workflowId, subject, 'assignment_skipped:missing_team', tx)
    if (requested.missingAgent)
      await logRunEvent(runId, workflowId, subject, 'assignment_skipped:missing_agent', tx)
    if (!delivered) {
      if (limited) await logRunEvent(runId, workflowId, subject, 'notification_skipped:limit', tx)
      else if (!requested.missingTeam && !requested.missingAgent)
        await logRunEvent(runId, workflowId, subject, 'notification_skipped:empty', tx)
      return false
    }
    await kvSet(bucket, [...recent, ...people.map(() => now)], 3600, executor)
    await createNotificationsBatch(
      people
        .filter((p) => p.inApp)
        .map(({ id }) => ({
          principalId: id,
          type,
          title: workflowName,
          body: message,
          metadata: { ...target, audience: 'admin' },
        })),
      tx
    )
    await enqueueJobs(
      people
        .filter((p) => p.address)
        .map(({ id }) => ({
          // An older worker would drop mail about a ticket with no conversation.
          queue: conversationId ? 'workflow-notification' : 'workflow-ticket-notification',
          maxAttempts: 4,
          dedupeKey: key + ':' + id,
          payload: { ...target, principalId: id, workflowName, message },
        })),
      { executor: tx, transactionTime: true }
    )
    await logRunEvent(runId, workflowId, subject, 'teammates_notified', tx)
    return true
  })
}

export async function runWorkflowNotification(job: ClaimedJob) {
  const { conversationId, ticketId, workflowId, principalId, workflowName, message } =
    job.payload as unknown as Target & {
      principalId: PrincipalId
      workflowName: string
      message: string
    }
  const context = await buildHookContext()
  if (!context) throw new Error('Missing workspace settings')
  const i18n = await recipientEmailLocale({ principalId })
  const ids = await withoutPausedSeats([principalId])
  const to = await db.transaction(async (tx) => {
    const [person] = await recipients({ conversationId, ticketId, workflowId }, ids, tx)
    if (!person?.address) return
    // A provider can accept mail just before the worker loses its lease.
    // Fence the attempt even on transports without idempotency support.
    const [claim] = await tx
      .update(jobQueue)
      .set({ payload: sql`${jobQueue.payload} || '{"sending":true}'::jsonb` })
      .where(
        and(
          eq(jobQueue.jobId, job.jobId),
          eq(jobQueue.leaseToken, job.leaseToken),
          sql`not (${jobQueue.payload} ? 'sending')`
        )
      )
      .returning({ id: jobQueue.id })
    return claim ? person.address : undefined
  })
  if (!to) return
  const { portalBaseUrl, workspaceName, logoUrl } = context
  try {
    await withEmailIdempotencyKey(job.dedupeKey ?? job.jobId, () =>
      sendWorkflowNotificationEmail({
        to,
        workflowName,
        message,
        workspaceName,
        logoUrl: logoUrl ?? undefined,
        i18n,
        inboxUrl: portalBaseUrl + '/admin/inbox?i=' + (ticketId ?? conversationId),
        preferencesUrl: portalBaseUrl + '/admin/settings/notifications#' + workflowId,
      })
    )
  } catch (error) {
    // A refused send is safe to try again. Only a lost worker leaves the fence up.
    await db
      .update(jobQueue)
      .set({ payload: sql`${jobQueue.payload} - 'sending'` })
      .where(and(eq(jobQueue.jobId, job.jobId), eq(jobQueue.leaseToken, job.leaseToken)))
    throw error
  }
}
