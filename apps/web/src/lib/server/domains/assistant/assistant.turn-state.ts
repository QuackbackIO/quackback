import type { ConversationId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import {
  and,
  assistantInvolvements,
  conversationMessages,
  db,
  eq,
  ne,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'

// A send can start its transaction before the model call and commit while
// it runs. Use committed rows, not their timestamps. Keep soft-deleted rows
// in the counts so deleting an old reply cannot hide a new one.
export async function readTurnState(
  conversationId: ConversationId,
  assistantId: PrincipalId,
  tx?: Transaction,
  ownReply?: ConversationMessageId
) {
  const m = conversationMessages
  const assistant = eq(m.principalId, assistantId)
  const [row] = await (tx ?? db)
    .select({
      team: sql<number>`count(*) filter (where ${m.senderType} = 'agent' and (${assistant}) is not true)::int`,
      ai: sql<number>`count(*) filter (where ${m.senderType} = 'agent' and ${assistant})::int`,
      customer: sql<number>`count(*) filter (where ${m.senderType} = 'visitor'
        and ${m.metadata} #>> '{blockReply,kind}' is distinct from 'csat')::int`,
      handoffs: sql<number>`(select count(*)::int from ${assistantInvolvements}
        where ${eq(assistantInvolvements.conversationId, conversationId)}
        and ${assistantInvolvements.status} = 'handed_off')`,
    })
    .from(m)
    .where(
      and(
        eq(m.conversationId, conversationId),
        eq(m.isInternal, false),
        // Workflow blocks (including automatic replies) share the AI principal.
        sql`${m.metadata}->'block' is null`,
        ownReply ? ne(m.id, ownReply) : undefined
      )
    )
  return row
}

type TurnState = Awaited<ReturnType<typeof readTurnState>>

// The caller holds the conversation row until the message commits. A new
// question alone doesn't make an answer obsolete. With three questions in
// flight, an answer to the first must not suppress the answer to the second.
// Remember how far the latest committed answer got, just for overlapping
// requests. Missing or expired state is never evidence of a newer answer.
export async function acceptTurn(
  tx: Transaction,
  conversationId: ConversationId,
  before: TurnState,
  now: TurnState,
  outcome: 'answer' | 'team' | 'unable'
): Promise<boolean> {
  if (now.team > before.team || now.handoffs > before.handoffs) return false

  const key = 'assistant:answered-through:' + conversationId
  const through = now.ai > before.ai ? ((await kvGet<number>(key, { executor: tx })) ?? 0) : 0
  // An outstanding proposal or escalation still needs the team even if
  // another automated answer finished first.
  if (outcome !== 'team' && through > before.customer) return false
  if (outcome !== 'unable') {
    await kvSet(key, Math.max(through, before.customer), 24 * 60 * 60, { executor: tx })
  }
  return true
}
