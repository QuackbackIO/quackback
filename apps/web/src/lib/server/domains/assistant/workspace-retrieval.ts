import type { Actor } from '@/lib/server/policy/types'
import { conversationFilter, conversationOwnerJoin } from '@/lib/server/policy/conversations'
import {
  db,
  conversations,
  conversationMessages,
  and,
  eq,
  isNull,
  isNotNull,
  sql,
  desc,
} from '@/lib/server/db'
import type { KnowledgeSource } from './retrieval-sources'
import { KNOWLEDGE_SNIPPET_CHARS } from './retrieval-sources'

/** Explicit member-only adapter; never relax the customer-scoped summary adapter. */
export function workspaceConversationSource(
  includeInternalNotes = false,
  notesOnly = false,
  actor?: Actor
): KnowledgeSource {
  return {
    sourceType: 'summary',
    async retrieve(query, ceiling, { topK }) {
      if (ceiling !== 'team' || !actor) return []
      const limit = Math.min(topK, 60)
      if (limit <= 0) return []

      // Limit raw messages *before* text search. Seeking the latest matches
      // directly can scan the entire inbox for a once-common historical term.
      const newest = db
        .select({
          id: conversationMessages.id,
          conversationId: conversationMessages.conversationId,
          createdAt: conversationMessages.createdAt,
          content: conversationMessages.content,
          searchVector: conversationMessages.searchVector,
          isInternal: conversationMessages.isInternal,
          deletedAt: conversationMessages.deletedAt,
        })
        .from(conversationMessages)
        .orderBy(
          desc(conversationMessages.createdAt),
          conversationMessages.conversationId,
          desc(conversationMessages.id)
        )
        .limit(2048)
        .as('newest')

      const matches = (m: typeof newest | typeof conversationMessages) =>
        and(
          isNotNull(m.conversationId),
          isNull(m.deletedAt),
          notesOnly
            ? eq(m.isInternal, true)
            : includeInternalNotes
              ? undefined
              : eq(m.isInternal, false),
          sql`${m.searchVector} @@ websearch_to_tsquery('english', ${query})`
        )

      // Join each recent thread only once. Use the final result order at
      // both cutoffs so an older hit cannot displace a returned thread.
      const latest = db
        .selectDistinctOn([newest.conversationId], {
          id: newest.id,
          conversationId: newest.conversationId,
          createdAt: newest.createdAt,
          content: newest.content,
        })
        .from(newest)
        .where(matches(newest))
        .orderBy(newest.conversationId, desc(newest.createdAt), desc(newest.id))
        .as('latest')
      // Bound the number of possible owner lookups even when all messages
      // came from different threads. Neither cap limits the fallback.
      const candidates = db
        .select()
        .from(latest)
        .orderBy(desc(latest.createdAt), latest.conversationId)
        .limit(384)
        .as('candidates')

      const load = (recentOnly: boolean) => {
        const messages = recentOnly ? candidates : conversationMessages
        const matching = db
          .selectDistinctOn([conversations.id], {
            id: conversations.id,
            title: conversations.subject,
            content: messages.content,
            updatedAt: messages.createdAt,
          })
          .from(messages)
          .innerJoin(conversations, eq(conversations.id, messages.conversationId))
          .leftJoin(...conversationOwnerJoin())
          .where(
            and(
              conversationFilter(actor, { ownerJoined: true }),
              recentOnly ? undefined : matches(conversationMessages)
            )
          )
          .orderBy(conversations.id, desc(messages.createdAt), desc(messages.id))
          .as('matching_conversations')
        return db
          .select()
          .from(matching)
          .orderBy(desc(matching.updatedAt), matching.id)
          .limit(limit)
      }

      const recent = await load(true)
      // Old results, one very busy thread or restricted visibility can
      // leave the window short. Re-run the full policy-filtered search.
      const rows = recent.length < limit ? await load(false) : recent
      return rows.map((row) => ({
        id: row.id,
        sourceType: 'summary' as const,
        title: row.title ?? 'Support conversation',
        excerpt: row.content.slice(0, KNOWLEDGE_SNIPPET_CHARS),
        score: 0,
        updatedAt: row.updatedAt?.toISOString(),
        citation: {
          type: 'summary' as const,
          id: row.id,
          title: row.title ?? 'Support conversation',
          url: `/admin/inbox?i=${row.id}`,
          internal: true,
        },
      }))
    },
  }
}
