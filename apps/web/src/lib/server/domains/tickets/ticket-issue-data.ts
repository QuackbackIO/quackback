import { db, eq, and, or, asc, ne, isNull, conversationMessages } from '@/lib/server/db'
import type { TicketId } from '@quackback/ids'
import { getBaseUrl } from '@/lib/server/config'
import { contentJsonToMarkdown, mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { truncate } from '@/lib/shared/utils/string'
import { loadTicketOr404 } from './ticket.service'
import { resolvePairConversationId } from './pair-thread.service'

/** Read current customer-visible content at dispatch time, excluding removed messages and internal notes. */
export async function buildTicketIssueData(
  ticketId: TicketId,
  source?: false | { pair: Awaited<ReturnType<typeof resolvePairConversationId>> }
) {
  const ticket = await loadTicketOr404(ticketId)
  const pairConversationId =
    source === undefined ? await resolvePairConversationId(ticketId) : source ? source.pair : null
  const [firstMessage] =
    source === false
      ? []
      : await db
          .select({
            content: conversationMessages.content,
            contentJson: conversationMessages.contentJson,
          })
          .from(conversationMessages)
          .where(
            and(
              pairConversationId
                ? or(
                    eq(conversationMessages.ticketId, ticketId),
                    eq(conversationMessages.conversationId, pairConversationId)
                  )
                : eq(conversationMessages.ticketId, ticketId),
              ne(conversationMessages.senderType, 'system'),
              eq(conversationMessages.isInternal, false),
              isNull(conversationMessages.deletedAt)
            )
          )
          .orderBy(asc(conversationMessages.createdAt), asc(conversationMessages.id))
          .limit(1)
  const narrative = firstMessage
    ? truncate(
        // The issue lives outside the product: a teammate mention reads as @Label.
        mentionDirectivesToText(
          contentJsonToMarkdown(firstMessage.contentJson, firstMessage.content)
        ),
        2000
      )
    : ''
  const bodyMarkdown = [
    narrative,
    `---`,
    `Created from Quackback ticket #${ticket.number}: ${getBaseUrl()}/admin/inbox?i=${ticketId}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  return { title: ticket.title, bodyMarkdown }
}
