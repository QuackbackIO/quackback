/**
 * Linking a conversation to an incident, unlinking it, and writing the reply
 * planned for an incident's linked conversations
 * (`status.conversation-links.ts` holds the model and the reads).
 *
 * Linking locks the conversation, then the target (FOR SHARE, so a resolve,
 * Post or dismiss waits for the link to commit, and the link sees it if it
 * came first). Nothing on the status side locks a conversation, so this
 * order cannot meet the status lock order the other way round.
 */
import type {
  ConversationId,
  PrincipalId,
  StatusIncidentConversationId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import {
  and,
  conversations,
  db,
  eq,
  inArray,
  statusIncidentConversations,
  statusIncidents,
  statusMonitorDowntimes,
  type Transaction,
} from '@/lib/server/db'
import { monitorWordsIn } from './status.monitor-words'
import { linkerLocale } from './status.linked-replies'
import {
  MAX_LINKED_REPLY_LENGTH,
  incidentReply,
  linkIsOpen,
  readDowntime,
  summarizeTarget,
  targetOfRow,
  type LinkRefusal,
  type LinkTarget,
} from './status.conversation-links'

/**
 * Lock the target for the link (FOR SHARE, so a resolve, Post or dismiss
 * waits for the link to commit, and the link sees it if it came first) and
 * check it is open. A downtime posted since is linked through its incident.
 */
async function lockOpenTarget(
  tx: Transaction,
  target: LinkTarget
): Promise<
  | {
      ok: true
      target: LinkTarget
      reply: string | null
    }
  | LinkRefusal
> {
  if ('downtimeId' in target) {
    const downtime = await readDowntime(target.downtimeId, tx)
    if (!downtime) return { ok: false, reason: 'not_found' }
    const [locked] = await tx
      .select({
        state: statusMonitorDowntimes.state,
        endedAt: statusMonitorDowntimes.endedAt,
        incidentId: statusMonitorDowntimes.incidentId,
        conversationReply: statusMonitorDowntimes.conversationReply,
      })
      .from(statusMonitorDowntimes)
      .where(eq(statusMonitorDowntimes.id, target.downtimeId))
      .for('share')
    if (!locked) return { ok: false, reason: 'not_found' }
    if (locked.state === 'posted' && locked.incidentId) {
      return lockOpenTarget(tx, { incidentId: locked.incidentId })
    }
    if (locked.state !== 'not_posted' || locked.endedAt !== null) {
      return { ok: false, reason: 'not_open' }
    }
    return { ok: true, target, reply: locked.conversationReply }
  }
  const [incident] = await tx
    .select({
      kind: statusIncidents.kind,
      resolvedAt: statusIncidents.resolvedAt,
      deletedAt: statusIncidents.deletedAt,
      conversationReply: statusIncidents.conversationReply,
      conversationReplyBy: statusIncidents.conversationReplyBy,
    })
    .from(statusIncidents)
    .where(eq(statusIncidents.id, target.incidentId))
    .for('share')
  if (!incident || incident.kind !== 'incident' || incident.deletedAt) {
    return { ok: false, reason: 'not_found' }
  }
  if (incident.resolvedAt) return { ok: false, reason: 'not_open' }
  const reply = await incidentReply({ id: target.incidentId, ...incident }, tx)
  return { ok: true, target, reply: reply.body }
}

async function writeReply(
  executor: Transaction | typeof db,
  target: LinkTarget,
  body: string,
  by: PrincipalId
): Promise<void> {
  const now = new Date()
  if ('incidentId' in target) {
    await executor
      .update(statusIncidents)
      .set({ conversationReply: body, conversationReplyBy: by, updatedAt: now })
      .where(eq(statusIncidents.id, target.incidentId))
  } else {
    await executor
      .update(statusMonitorDowntimes)
      .set({ conversationReply: body, conversationReplyBy: by, updatedAt: now })
      .where(eq(statusMonitorDowntimes.id, target.downtimeId))
  }
}

/**
 * Link a conversation to an open incident. Linking it again to the same
 * incident is a no-op; to another while one is open is refused. A link to
 * the same incident whose reply already went out (the incident reopened) is
 * replaced by one that waits for the next resolve.
 *
 * The first link writes the planned reply when the incident has none yet:
 * the default words in the linking teammate's language, sent as them. The
 * send translates from that language into the customer's.
 */
export async function linkConversationToIncident(input: {
  conversationId: ConversationId
  target: LinkTarget
  linkedBy: PrincipalId
}): Promise<{ ok: true; linkId: StatusIncidentConversationId } | LinkRefusal> {
  const words = await monitorWordsIn(await linkerLocale(input.linkedBy))
  const result = await db.transaction(async (tx) => {
    // The conversation first: two links racing for it take turns, and the
    // second sees the first. Nothing on the status side locks a conversation,
    // so this order cannot meet the status lock order the other way round.
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .for('no key update')
    if (!conversation) return { ok: false as const, reason: 'not_found' as const }

    const locked = await lockOpenTarget(tx, input.target)
    if (!locked.ok) return locked
    const target = locked.target

    const existing = await tx
      .select({
        id: statusIncidentConversations.id,
        incidentId: statusIncidentConversations.incidentId,
        downtimeId: statusIncidentConversations.downtimeId,
      })
      .from(statusIncidentConversations)
      .where(and(eq(statusIncidentConversations.conversationId, input.conversationId), linkIsOpen))
    const same = await sameTargetLink(tx, existing, target)
    if (same) return { ok: true as const, linkId: same }
    if (existing.length > 0) return { ok: false as const, other: targetOfRow(existing[0]) }

    // A done link to this incident (its reply went out before it reopened)
    // gives way to a new one: the reply's idempotency rides on the link id,
    // so the next resolve's reply needs a fresh id.
    await tx
      .delete(statusIncidentConversations)
      .where(
        and(
          eq(statusIncidentConversations.conversationId, input.conversationId),
          'incidentId' in target
            ? eq(statusIncidentConversations.incidentId, target.incidentId)
            : eq(statusIncidentConversations.downtimeId, target.downtimeId)
        )
      )
    const [row] = await tx
      .insert(statusIncidentConversations)
      .values({
        conversationId: input.conversationId,
        ...('incidentId' in target
          ? { incidentId: target.incidentId }
          : { downtimeId: target.downtimeId }),
        linkedBy: input.linkedBy,
      })
      .returning({ id: statusIncidentConversations.id })
    if (locked.reply === null) await writeReply(tx, target, words.linkedReply(), input.linkedBy)
    return { ok: true as const, linkId: row.id }
  })
  // Named outside the transaction: the summary reads on its own connection.
  if (!result.ok && 'other' in result) {
    const summary = result.other ? await summarizeTarget(result.other) : null
    return { ok: false, reason: 'linked_elsewhere', name: summary?.name ?? '' }
  }
  return result
}

/** An open link of the conversation already pointing at this target (directly or through Post). */
async function sameTargetLink(
  tx: Transaction,
  existing: Array<{
    id: StatusIncidentConversationId
    incidentId: StatusIncidentId | null
    downtimeId: StatusMonitorDowntimeId | null
  }>,
  target: LinkTarget
): Promise<StatusIncidentConversationId | null> {
  for (const row of existing) {
    if ('downtimeId' in target && row.downtimeId === target.downtimeId) return row.id
    if ('incidentId' in target) {
      if (row.incidentId === target.incidentId) return row.id
      if (row.downtimeId) {
        const [d] = await tx
          .select({ incidentId: statusMonitorDowntimes.incidentId })
          .from(statusMonitorDowntimes)
          .where(eq(statusMonitorDowntimes.id, row.downtimeId))
        if (d?.incidentId === target.incidentId) return row.id
      }
    }
  }
  return null
}

/** The link row, for the permission checks of the server functions. */
export async function getLink(id: StatusIncidentConversationId) {
  const [row] = await db
    .select()
    .from(statusIncidentConversations)
    .where(eq(statusIncidentConversations.id, id))
  return row ?? null
}

/**
 * Unlink. A reply that is sending or sent stays on record, so that link is
 * kept.
 */
export async function unlinkConversation(
  id: StatusIncidentConversationId
): Promise<{ ok: true } | LinkRefusal> {
  const deleted = await db
    .delete(statusIncidentConversations)
    .where(
      and(
        eq(statusIncidentConversations.id, id),
        inArray(statusIncidentConversations.replyState, ['pending', 'failed', 'skipped'])
      )
    )
    .returning({ id: statusIncidentConversations.id })
  if (deleted.length > 0) return { ok: true }
  return (await getLink(id)) ? { ok: false, reason: 'already_replied' } : { ok: true }
}

/** Write the planned reply of an open incident, sent as `by`. */
export async function setPlannedReply(input: {
  target: LinkTarget
  body: string
  by: PrincipalId
}): Promise<{ ok: true } | LinkRefusal> {
  const body = input.body.trim()
  if (!body || body.length > MAX_LINKED_REPLY_LENGTH) return { ok: false, reason: 'invalid_reply' }
  return db.transaction(async (tx) => {
    const locked = await lockOpenTarget(tx, input.target)
    if (!locked.ok) return locked
    await writeReply(tx, locked.target, body, input.by)
    return { ok: true }
  })
}

/**
 * Move the links still waiting for their reply from a Not posted downtime
 * that recovered minutes ago to the downtime a new Down opened in its place,
 * with the planned reply, so they hear back when the monitor is up again and
 * not while it is down. A conversation linked elsewhere since stays where it
 * is. On the Down's transaction, after the downtime rows it locked.
 */
export async function carryLinksToDowntime(
  tx: Transaction,
  from: StatusMonitorDowntimeId,
  to: StatusMonitorDowntimeId
): Promise<number> {
  const waiting = await tx
    .select({
      id: statusIncidentConversations.id,
      conversationId: statusIncidentConversations.conversationId,
    })
    .from(statusIncidentConversations)
    .where(
      and(
        eq(statusIncidentConversations.downtimeId, from),
        eq(statusIncidentConversations.replyState, 'pending')
      )
    )
  if (waiting.length === 0) return 0
  const linkedElsewhere = await tx
    .select({ conversationId: statusIncidentConversations.conversationId })
    .from(statusIncidentConversations)
    .where(
      and(
        inArray(
          statusIncidentConversations.conversationId,
          waiting.map((link) => link.conversationId)
        ),
        linkIsOpen
      )
    )
  const busy = new Set(linkedElsewhere.map((link) => link.conversationId))
  const moving = waiting.filter((link) => !busy.has(link.conversationId)).map((link) => link.id)
  if (moving.length === 0) return 0
  const now = new Date()
  const moved = await tx
    .update(statusIncidentConversations)
    .set({ downtimeId: to, updatedAt: now })
    // Still waiting: a send that claimed one meanwhile keeps it.
    .where(
      and(
        inArray(statusIncidentConversations.id, moving),
        eq(statusIncidentConversations.replyState, 'pending')
      )
    )
    .returning({ id: statusIncidentConversations.id })
  if (moved.length === 0) return 0
  const [reply] = await tx
    .select({
      conversationReply: statusMonitorDowntimes.conversationReply,
      conversationReplyBy: statusMonitorDowntimes.conversationReplyBy,
    })
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, from))
  if (reply?.conversationReply) {
    await tx
      .update(statusMonitorDowntimes)
      .set({ ...reply, updatedAt: now })
      .where(eq(statusMonitorDowntimes.id, to))
  }
  return moved.length
}
