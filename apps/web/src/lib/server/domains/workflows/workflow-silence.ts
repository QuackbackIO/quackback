import type { ConversationId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  conversations,
  db,
  count,
  eq,
  principal,
  sql,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import { DEFAULT_INACTIVITY_MINUTES, parseInactivityMinutes } from './workflow.schemas'

// The sweep runs every five minutes. It looks back three ticks for silences
// it has not queued yet. Once queued, a late job still runs if it is valid.
export const SILENCE_GRACE_MS = 15 * 60_000

export function inactivityMs(workflow: Pick<Workflow, 'triggerSettings'>): number {
  const minutes = parseInactivityMinutes(workflow.triggerSettings.inactivityMinutes)
  return (minutes ?? DEFAULT_INACTIVITY_MINUTES) * 60_000
}

/** Only inactivity runs read this conversation's public reply count.
 * Reminders change lastMessageAt, and now() records transaction start so
 * timestamps and UUIDs can sort a late commit before an earlier reply.
 * Deleted messages stay in the transcript as tombstones and still count. */
export async function publicReplyCount(
  executor: Transaction | typeof db,
  conversationId: ConversationId
) {
  const [row] = await executor
    .select({ replies: count() })
    .from(conversationMessages)
    .leftJoin(principal, eq(conversationMessages.principalId, principal.id))
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        sql`(${conversationMessages.senderType} = 'visitor' OR
        (${conversationMessages.senderType} = 'agent' AND ${principal.type} IS DISTINCT FROM 'service'))`
      )
    )
  return row!.replies
}

export class SilenceEnded extends Error {}

/** Lock until the run and its receipt commit. A reply that wins the row
 * lock first must be visible to this check, even if the reply's own event
 * is still behind the timer in the queue. */
export async function silenceSkipReason(
  tx: Transaction,
  workflow: Workflow,
  conversationId: ConversationId,
  sinceAt: string
) {
  const [row] = await tx
    .select({
      status: conversations.status,
      waitingSince: conversations.waitingSince,
      lastMessageAt: conversations.lastMessageAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('share')

  if (!row || row.status === 'closed' || row.status === 'snoozed') return 'conversation_inactive'
  const anchor =
    workflow.triggerType === 'conversation.teammate_unresponsive'
      ? row.waitingSince
      : row.waitingSince === null
        ? row.lastMessageAt
        : null
  if (!anchor || anchor.getTime() !== Date.parse(sinceAt)) return 'silence_ended'
  const lateBy = Date.now() - anchor.getTime() - inactivityMs(workflow)
  if (lateBy < 0) return 'silence_not_due'
  return null
}
