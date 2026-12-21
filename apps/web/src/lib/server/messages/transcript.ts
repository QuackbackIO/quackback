import type { TicketId, ConversationId } from '@quackback/ids'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import type { Actor } from '@/lib/server/policy/types'
import { ValidationError } from '@/lib/shared/errors'
import {
  renderConversationTranscript,
  type TranscriptMeta,
} from '../domains/conversation/conversation.transcript'
import { assertConversationVisible } from '../domains/conversation/conversation-visibility'
import { listMessages } from '../domains/conversation/conversation.query'
import { getTicketForActor } from '../domains/tickets/ticket.service'
import { listTicketMessages } from '../domains/tickets/ticket-message.service'

type Page = { messages: ConversationMessageDTO[]; hasMore: boolean }
const tooLong = () =>
  new ValidationError(
    'TRANSCRIPT_TOO_LARGE',
    'The transcript is too large. Use paginated messages for this thread.'
  )

/** The browser and CLI use the same bounded export. A partial file must
 * never look complete. Keep individual pages oldest first, reverse page order. */
async function render(
  meta: TranscriptMeta,
  filename: string,
  read: (before?: string) => Promise<Page>
) {
  const pages: ConversationMessageDTO[][] = []
  const seen = new Set<string>()
  let before: string | undefined,
    bytes = 0
  for (let i = 0; i < 500; i++) {
    const page = await read(before)
    if ((before || page.hasMore) && page.messages.length === 0)
      throw new ValidationError('INVALID_CURSOR', 'The thread changed. Restart the export.')
    for (const message of page.messages) {
      if (seen.has(message.id))
        throw new ValidationError('INVALID_CURSOR', 'The thread changed. Restart the export.')
      seen.add(message.id)
    }
    bytes += Buffer.byteLength(JSON.stringify(page.messages))
    if (bytes > 32 * 1024 * 1024) throw tooLong()
    pages.push(page.messages)
    if (!page.hasMore) {
      const content = renderConversationTranscript(meta, pages.reverse().flat())
      if (Buffer.byteLength(JSON.stringify(content)) > 12 * 1024 * 1024) throw tooLong()
      return { filename, content, count: seen.size, mimeType: 'text/markdown' as const }
    }
    before = page.messages[0].id
  }
  throw tooLong()
}

export async function conversationTranscript(
  conversationId: ConversationId,
  actor: Actor,
  includeInternal: boolean
) {
  const conversation = await assertConversationVisible(conversationId, actor)
  return render(
    {
      id: conversationId,
      subject: conversation.subject,
      status: conversation.status,
      channel: conversation.channel,
      createdAt: conversation.createdAt,
    },
    `conversation-${conversationId}.md`,
    (before) =>
      listMessages(conversationId, {
        includeInternal,
        preferAccountName: true,
        linkedTicketViewer: actor,
        limit: 100,
        before,
        strictCursor: true,
      })
  )
}
export async function ticketTranscript(ticketId: TicketId, actor: Actor, includeInternal: boolean) {
  const ticket = await getTicketForActor(ticketId, actor)
  return render(
    {
      id: ticketId,
      heading: `Ticket ${ticket.reference}`,
      subject: ticket.title,
      status: ticket.status.name,
      createdAt: ticket.createdAt,
    },
    `ticket-${ticket.number}.md`,
    (before) =>
      listTicketMessages(ticketId, {
        includeInternal,
        preferAccountName: true,
        before,
        strictCursor: true,
      })
  )
}
