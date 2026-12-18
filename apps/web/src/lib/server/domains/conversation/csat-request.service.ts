/**
 * The one rule for asking a customer to rate a conversation: a conversation is
 * asked at most once. Every path that asks reads the same signals:
 *
 *   - a rating on file (`conversations.csat_rating`),
 *   - a csat block posted in the thread (an answered or pending in-thread ask),
 *   - a `CsatRequestEmail` in the email log (the rating email a csat block
 *     sends on channels with no in-thread ask).
 *
 * A workflow's csat block posts only on a closed conversation and only when
 * none is present, checked under the conversation row lock in the same
 * transaction as the post (`mayAskForCsat`), so two workflows asking at once
 * post one block, and an open conversation (where a rating is refused) is
 * never asked. The close email adds rating links unless the conversation is
 * rated or a rating email already went out (`claimCloseEmailRatingAsk`).
 *
 * One ask per close: the close email's links and a workflow's rating step
 * would otherwise both ask on the same close. Each claims a mark for this
 * close (keyed by the conversation's `resolved_at`) under the conversation row
 * lock before it asks, and whichever claims first asks; the other stays
 * quiet. A reopen and a later close make a new mark, so the close email may
 * ask again then, as it always has. The mark lives in the kv store with a
 * long expiry: it only has to outlast the gap between the two asks.
 *
 * A rating given in the thread (a matched reply to a csat block) is recorded
 * when it is sent (sendVisitorMessage), whether or not a workflow run is
 * waiting on the block. A run that resumes on it skips its
 * `record_csat` when the conversation is already rated.
 */
import { db, eq, sql, conversations } from '@/lib/server/db'
import type { Database, Transaction } from '@/lib/server/db'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import { kvDel, kvSetNx } from '@/lib/server/kv/pg-kv'

type Executor = Database | Transaction

type CsatSignals = {
  closed: boolean
  rated: boolean
  asked: boolean
  emailed: boolean
  resolvedAt: Date | null
}

/** Long enough to outlast any wait between a close and a workflow's ask. */
const RATING_ASK_MARK_SECONDS = 30 * 24 * 60 * 60

/** The mark for one close of a conversation. */
function ratingAskKey(conversationId: ConversationId, resolvedAt: Date | null): string {
  return `csat:ask:${conversationId}:${resolvedAt ? resolvedAt.toISOString() : 'none'}`
}

/** Claim this close's one rating ask on the caller's locked transaction. */
async function claimRatingAsk(
  conversationId: ConversationId,
  resolvedAt: Date | null,
  by: 'close_email' | 'workflow',
  tx: Transaction
): Promise<string | null> {
  const key = ratingAskKey(conversationId, resolvedAt)
  const claimed = await kvSetNx(key, { by }, RATING_ASK_MARK_SECONDS, { executor: tx })
  return claimed ? key : null
}

async function readCsatSignals(
  conversationId: ConversationId,
  executor: Executor
): Promise<CsatSignals | null> {
  // One round trip. Column names are raw because a select-list expression
  // would drop the table prefix and self-correlate the subqueries.
  const [row] = await executor
    .select({
      closed: sql<boolean>`${conversations.status} = 'closed'`,
      rated: sql<boolean>`${conversations.csatRating} is not null`,
      asked: sql<boolean>`exists (
        select 1 from conversation_messages m
        where m.conversation_id = conversations.id
          and m.deleted_at is null
          and m.metadata -> 'block' ->> 'kind' = 'csat')`,
      emailed: sql<boolean>`exists (
        select 1 from email_log e
        where e.conversation_id = conversations.id
          and e.email_type = 'CsatRequestEmail')`,
      resolvedAt: conversations.resolvedAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  return row ?? null
}

/** Whether this conversation was already asked for a rating, or already rated. */
export async function isCsatAlreadyRequested(
  conversationId: ConversationId,
  executor: Executor = db
): Promise<boolean> {
  const signals = await readCsatSignals(conversationId, executor)
  return !!signals && (signals.rated || signals.asked || signals.emailed)
}

/**
 * Claim this close's rating ask for the close email's rating links. Null when
 * the close email should carry no links: the conversation is not closed, is
 * rated, a rating email already went out, or a workflow's rating step already
 * asked during this close. An unanswered csat block from an earlier close does
 * not count: the visitor may have left the widget and still needs a way to
 * rate. The caller passes the returned claim to `releaseRatingAsk` when the
 * email does not go out, so a workflow may still ask.
 */
export async function claimCloseEmailRatingAsk(
  conversationId: ConversationId
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update')
    const signals = await readCsatSignals(conversationId, tx)
    if (!signals || !signals.closed || signals.rated || signals.emailed) return null
    return claimRatingAsk(conversationId, signals.resolvedAt, 'close_email', tx)
  })
}

/** Give back a claimed ask that was never made (the email did not go out). */
export async function releaseRatingAsk(claim: string): Promise<void> {
  await kvDel(claim)
}

/** Whether the conversation already has a rating on file. */
export async function isConversationRated(conversationId: ConversationId): Promise<boolean> {
  const [row] = await db
    .select({ rating: conversations.csatRating })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  return row?.rating != null
}

/**
 * The precondition for posting a csat block, run on the posting transaction
 * after it locks the conversation row: true when the conversation is closed,
 * no earlier signal exists, and this close's ask is still unclaimed (it then
 * claims it). A rating is only accepted once the
 * conversation is closed (recordCsat), so an open one is never asked: the
 * customer could tap a face that would not count.
 */
export function mayAskForCsat(conversationId: ConversationId) {
  return async (tx: Transaction): Promise<boolean> => {
    const signals = await readCsatSignals(conversationId, tx)
    if (!signals) return true
    if (!signals.closed || signals.rated || signals.asked || signals.emailed) return false
    // The close email may already have asked during this close. The claim
    // commits or rolls back with the post.
    return (await claimRatingAsk(conversationId, signals.resolvedAt, 'workflow', tx)) !== null
  }
}

/**
 * What the emailed rating link shows when it opens: whether the conversation
 * is closed, and the rating and comment on file. Read-only, so a mail scanner
 * that opens the link changes nothing. Null when the conversation is gone or
 * belongs to someone else.
 */
export async function readCsatRatingState(
  conversationId: ConversationId,
  principalId: PrincipalId
): Promise<{ closed: boolean; rating: number | null; comment: string | null } | null> {
  const [row] = await db
    .select({
      status: conversations.status,
      visitor: conversations.visitorPrincipalId,
      rating: conversations.csatRating,
      comment: conversations.csatComment,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!row || row.visitor !== principalId) return null
  return { closed: row.status === 'closed', rating: row.rating, comment: row.comment }
}
