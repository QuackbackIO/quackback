/**
 * What a conversation's own messages say about its response clocks.
 *
 * The SLA reaction runs from a queued job per event, and those jobs can run
 * late or out of order (see events/event-reactions.ts). The message rows never
 * reorder, so the clocks read them rather than trusting the order the jobs
 * arrive in.
 *
 * The split is the shared reply rule (`lib/server/messages/reply-rule.ts`),
 * the one recordSlaFromEvent applies to the message's author: a human reply
 * is a public agent message from anyone but an automated service principal
 * (the assistant, workspace API keys and workflow blocks never satisfy a
 * response clock; a personal API key's reply is its creator's), and every
 * other public message opens a next-response cycle: a visitor's, or an
 * automated service's. Internal notes and system notices are neither.
 */
import {
  db,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNull,
  notInArray,
  lt,
  lte,
  or,
  sql,
  conversationMessages,
} from '@/lib/server/db'
import { humanReply, cycleOpener } from '@/lib/server/messages/reply-rule'
import type { SQL } from 'drizzle-orm'
import type { SlaApplied } from './sla.service'
import type { ConversationId, ConversationMessageId } from '@quackback/ids'

// Reconstruct the conversation as it stood when the handoff policy
// started. A later deletion must not invalidate an answer or a deadline.
function visibleAtHandoff(appliedAt?: string) {
  if (!appliedAt) return undefined
  return or(
    isNull(conversationMessages.deletedAt),
    gt(conversationMessages.deletedAt, new Date(appliedAt))
  )
}

// A late reaction supplies its own timestamp even if the corresponding
// row was filtered out. Check that message by ID, since two messages can
// share a timestamp. Ordinary clocks do not read the row again.
export async function removedBeforeHandoff(
  conversationId: ConversationId,
  messageId: ConversationMessageId | undefined,
  appliedAt: string
): Promise<boolean> {
  if (!messageId) return false
  const [removed] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, messageId),
        eq(conversationMessages.conversationId, conversationId),
        lte(conversationMessages.deletedAt, new Date(appliedAt))
      )
    )
    .limit(1)
  return !!removed
}

async function earliestMessageTime(
  conversationId: ConversationId,
  where: (SQL | undefined)[],
  executor: Pick<typeof db, 'select'>
): Promise<Date | null> {
  const [row] = await executor
    .select({ createdAt: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        ...where
      )
    )
    .orderBy(asc(conversationMessages.createdAt))
    .limit(1)
  return row?.createdAt ?? null
}

/** When the first human reply written after `after` was written, or null when there is none yet. */
export function earliestHumanReplyAfter(
  conversationId: ConversationId,
  after: Date,
  executor: Pick<typeof db, 'select'> = db,
  handoffAppliedAt?: string
): Promise<Date | null> {
  return earliestMessageTime(
    conversationId,
    [humanReply, gt(conversationMessages.createdAt, after), visibleAtHandoff(handoffAppliedAt)],
    executor
  )
}

/** A message as the response clocks read it: a human reply, or one that opens a cycle. */
export interface ResponseMessage {
  at: Date
  kind: 'reply' | 'opener'
  // An update can displace an open customer question before a handoff.
  // Identify it from the stored row. The database can give
  // two messages the same time, or stamp an insert before it commits.
  automaticId?: ConversationMessageId
}

// A customer message wins a tie with an automatic update.
export function openerKind(messages: ResponseMessage[], at: number) {
  const openers = messages.filter((m) => m.kind === 'opener' && m.at.getTime() === at)
  if (!openers.length) return null
  return openers.every((m) => m.automaticId) ? 'automatic' : 'customer'
}

/** The conversation's human replies and cycle openers written from `since` on, oldest first. */
export async function responseMessagesSince(
  conversationId: ConversationId,
  since: Date,
  executor: Pick<typeof db, 'select'> = db,
  handoff?: Pick<SlaApplied, 'appliedAt' | 'handoffReplyCutoff' | 'handoffExcludedMessageIds'>
): Promise<ResponseMessage[]> {
  const excluded = handoff?.handoffExcludedMessageIds
  const replyCutoff = handoff?.handoffReplyCutoff ?? handoff?.appliedAt
  const rows = await executor
    .select({
      at: conversationMessages.createdAt,
      reply: sql<boolean>`${humanReply}`,
      id: conversationMessages.id,
      sender: conversationMessages.senderType,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        gte(conversationMessages.createdAt, since),
        or(
          and(humanReply, visibleAtHandoff(replyCutoff)),
          and(cycleOpener, visibleAtHandoff(handoff?.appliedAt))
        ),
        excluded?.length ? notInArray(conversationMessages.id, excluded) : undefined
      )
    )
    .orderBy(asc(conversationMessages.createdAt))
  return rows.map((row) => ({
    at: row.at,
    kind: row.reply ? 'reply' : 'opener',
    ...(!row.reply && row.sender === 'agent' ? { automaticId: row.id } : {}),
  }))
}

/**
 * The cycle openers written after `after` and before `before`, latest first,
 * at most `limit` of them: a bounded backward read of the conversation's
 * index.
 */
export async function latestOpenersBetween(
  conversationId: ConversationId,
  after: Date,
  before: Date,
  limit: number,
  executor: Pick<typeof db, 'select'> = db,
  handoffAppliedAt?: string,
  excluded?: ConversationMessageId[]
): Promise<Date[]> {
  const rows = await executor
    .select({ at: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        gt(conversationMessages.createdAt, after),
        lt(conversationMessages.createdAt, before),
        visibleAtHandoff(handoffAppliedAt),
        excluded?.length ? notInArray(conversationMessages.id, excluded) : undefined,
        cycleOpener
      )
    )
    .orderBy(desc(conversationMessages.createdAt))
    .limit(limit)
  return rows.map((row) => row.at)
}

/** A next-response cycle: the message that opened it, and the reply that answered it, if any. */
export interface ResponseCycle {
  opener: Date
  reply: Date | null
}

/**
 * The next-response cycles the messages make after the first response: the
 * one given, else the first human reply after `since`. A cycle opens at the
 * last opener before the next reply (each customer message restarts the
 * wait, so the latest wins), and that reply answers it. An opener written at
 * or before a reply is answered by it. The last cycle is open when no reply
 * follows it.
 */
export function responseCycles(
  messages: ResponseMessage[],
  since: Date,
  firstResponse: Date | null
): ResponseCycle[] {
  const ordered = [...messages].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || (a.kind === 'reply' ? -1 : 1)
  )
  let lastReply =
    firstResponse ??
    ordered.find((message) => message.kind === 'reply' && message.at > since)?.at ??
    null
  if (!lastReply) return []
  const cycles: ResponseCycle[] = []
  let opener: Date | null = null
  for (const message of ordered) {
    if (message.at <= lastReply) continue
    if (message.kind === 'opener') {
      opener = message.at
      continue
    }
    if (opener) cycles.push({ opener, reply: message.at })
    opener = null
    lastReply = message.at
  }
  if (opener) cycles.push({ opener, reply: null })
  return cycles
}
