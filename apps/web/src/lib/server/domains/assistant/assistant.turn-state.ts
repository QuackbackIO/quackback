import type { SQL } from 'drizzle-orm'
import type { ConversationId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import {
  and,
  assistantInvolvements,
  conversationMessages,
  db,
  eq,
  ne,
  principal,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'

function publicTeammateReply(assistant: SQL) {
  const m = conversationMessages
  // Tracker and incident updates keep the author of the broadcast.
  // Neither means a teammate has answered this particular question.
  // Both kinds of API key speak as services. A card shared on its own
  // also leaves the question unanswered. Keep attachments and inline
  // images, including those sent alongside a card without a caption.
  return sql`${m.senderType} = 'agent' and (${assistant}) is not true
    and ${m.deletedAt} is null
    and ${m.metadata}->>'statusIncidentLinkId' is null
    and ${m.metadata}->>'repliedAllFromTicketId' is null
    and ${principal.serviceMetadata}->>'kind' is distinct from 'api_key'
    and (
      ${m.content} ~ '[^[:space:]]' or ${m.attachments}->0 is not null
      or (${m.contentJson} @? '$.**.type ? (@ == "quackbackEmbed")') is not true
      or ${m.contentJson} @? '$.** ? (
        (@.type == "chatImage" || @.type == "image" || @.type == "resizableImage")
        && @.attrs.src != ""
      )'
    )`
}

export type TurnAudience = { team: string[]; handoffs: number }

/** Use the same test for a teammate's public reply as the final write.
 * Check when publishing and on reconnect. A slow reply can commit after
 * the request started with an earlier timestamp. */
export function mayPreview(
  conversationId: ConversationId,
  assistantId: PrincipalId | null,
  before: TurnAudience
) {
  const m = conversationMessages
  const teammate = publicTeammateReply(assistantId ? eq(m.principalId, assistantId) : sql`false`)
  // readTurnState returns UUIDs as text. Unnest the array once: a generic
  // query plan can otherwise parse the entire list for each message.
  const earlier = before.team.length
    ? sql`and ${m.id} not in (select unnest(string_to_array(${before.team.join(',')}, ',')::uuid[]))`
    : sql``
  return sql`
    not exists (
      select 1 from ${m}
      left join ${principal} on ${principal.id} = ${m.principalId}
      where ${eq(m.conversationId, conversationId)}
        and not ${m.isInternal} and ${m.metadata}->'block' is null
        ${earlier} and ${teammate}
    )
    and (select count(*) from ${assistantInvolvements}
      where ${eq(assistantInvolvements.conversationId, conversationId)}
      and ${assistantInvolvements.status} = 'handed_off') <= ${before.handoffs}
  `
}

// A send can start its transaction before the model call and commit while
// it runs. Compare the IDs of visible teammate replies. Deleting an old
// reply and sending a new one can leave the count unchanged.
export async function readTurnState(
  conversationId: ConversationId,
  assistantId: PrincipalId,
  tx?: Transaction,
  ownReply?: ConversationMessageId
) {
  const m = conversationMessages
  const assistant = eq(m.principalId, assistantId)
  const teammate = publicTeammateReply(assistant)
  const [row] = await (tx ?? db)
    .select({
      // Keep microseconds for requests that share a displayed timestamp.
      startedAt: sql<string>`(extract(epoch from statement_timestamp())*1000000)::bigint::text`,
      team: sql<string[]>`coalesce(array_agg(${m.id}::text) filter (where ${teammate}), '{}')`,
      ai: sql<number>`count(*) filter (where ${m.senderType} = 'agent' and ${assistant})::int`,
      customer: sql<number>`count(*) filter (where ${m.senderType} = 'visitor'
        and ${m.metadata} #>> '{blockReply,kind}' is distinct from 'csat')::int`,
      handoffs: sql<number>`(select count(*)::int from ${assistantInvolvements}
        where ${eq(assistantInvolvements.conversationId, conversationId)}
        and ${assistantInvolvements.status} = 'handed_off')`,
    })
    .from(m)
    .leftJoin(principal, eq(principal.id, m.principalId))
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
  const earlierReplies = new Set(before.team)
  if (now.handoffs > before.handoffs || now.team.some((id) => !earlierReplies.has(id))) return false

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
