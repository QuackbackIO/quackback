/**
 * Ticket → webhook event bridge (support platform §4.2). Maps ticket rows to
 * sanitized event payloads and dispatches them on the shared event bus. Called
 * fire-and-forget from ticket.service after a write commits: a dispatch failure
 * must never break the write (mirrors conversation.webhooks).
 *
 * These are the agent/integration-facing lifecycle signals. The customer-facing
 * status signal (the requester's bell + the thread status event) rides the
 * public_stage crossing inside ticket.service and is deliberately not a webhook.
 *
 * A requester reply DOES fire ticket.replied (with senderType 'visitor'): a
 * customer reply is activity the team's integrations want, distinct from the
 * customer's own bell. Internal-note content ships in full (see the note on
 * EventTicketMessageData): ticket events only ever reach admin-configured
 * consumers, never a per-user or public subscription.
 */
import type { CollectEvent } from '@/lib/server/events/outbox-dispatch'
import {
  db,
  eq,
  and,
  isNull,
  tickets,
  type Ticket,
  type ConversationMessage,
  type ConversationAttachment,
} from '@/lib/server/db'
import { attachmentForClient } from '@/lib/server/messages/message-core'
import type { TicketId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import type {
  EventActor,
  EventTicketData,
  EventTicketMessageAttachment,
  EventTicketRef,
} from '@/lib/server/events/types'
import {
  dispatchTicketCreated,
  dispatchTicketStatusChanged,
  dispatchTicketAssigned,
  dispatchTicketReplied,
  dispatchTicketNoteAdded,
  dispatchTicketExternalStatusChanged,
  dispatchTicketDueChanged,
  dispatchTicketSubscriberAdded,
  dispatchTicketSubscriberRemoved,
  dispatchTicketUpdated,
  dispatchTicketPriorityChanged,
  dispatchTicketReplyUpdated,
  dispatchTicketReplyDeleted,
  dispatchTicketAttachmentChanged,
} from '@/lib/server/events/dispatch'
import { contentJsonToMarkdown, mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { logger } from '@/lib/server/logger'
import { makeSafeDispatch } from '@/lib/server/events/safe-dispatch'
import { loadAuthors } from '../principals/principal-display'
import { ticketSlaRefFor } from './ticket.dto'

const log = logger.child({ component: 'ticket-webhooks' })
const safe = makeSafeDispatch(log)

/** The actor is the teammate/requester who acted, never the ticket's requester
 *  (they differ when a teammate files on someone's behalf). No author email is
 *  carried: unlike a conversation message, a ticket write has no author record. */
function toEventActor(actor: Actor): EventActor {
  const principalId = actor.principalId ?? undefined
  if (actor.principalType === 'service') return { type: 'service', principalId }
  return { type: 'user', principalId }
}

/** The minimal ticket ref every ticket event embeds. Exported for the
 *  ticket-due sweep, which builds the same ref for its timer events. */
export function ticketRef(t: Ticket): EventTicketRef {
  return {
    id: t.id,
    number: t.number,
    type: t.type,
    ticketTypeId: t.ticketTypeId ?? null,
    priority: t.priority,
    assignedPrincipalId: t.assigneePrincipalId ?? null,
    assignedTeamId: t.assigneeTeamId ?? null,
    dueAt: t.dueAt ? t.dueAt.toISOString() : null,
  }
}

function ticketData(
  t: Ticket,
  status: { category: 'open' | 'pending' | 'closed'; stage: string | null }
): EventTicketData {
  return {
    ...ticketRef(t),
    title: t.title,
    status: status.category,
    stage: status.stage,
    requesterPrincipalId: t.requesterPrincipalId ?? null,
    companyId: t.companyId ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
    sla: ticketSlaRefFor(t.slaApplied, status.category),
  }
}

/** Ticket-message attachments as the sanitized event shape, or null when none. */
function messageAttachments(m: ConversationMessageDTO): EventTicketMessageAttachment[] | null {
  if (!m.attachments || m.attachments.length === 0) return null
  return m.attachments.map((a) => ({
    name: a.name,
    url: a.url,
    contentType: a.contentType,
    size: a.size,
  }))
}

export async function emitTicketCreated(
  actor: Actor,
  ticket: Ticket,
  status: { category: 'open' | 'pending' | 'closed'; stage: string | null }
): Promise<void> {
  await safe('ticket.created', () =>
    dispatchTicketCreated(toEventActor(actor), ticketData(ticket, status))
  )
}

export async function emitTicketStatusChanged(
  actor: Actor,
  ticket: Ticket,
  previousStatus: 'open' | 'pending' | 'closed',
  newStatus: 'open' | 'pending' | 'closed',
  stage: string | null,
  // Unrecoverable after the UPDATE commits — the caller must capture it off
  // the pre-write status row and pass it through (see setTicketStatus).
  previousStage: string | null,
  requesterPrincipalId: string | null
): Promise<void> {
  await safe('ticket.status_changed', () =>
    dispatchTicketStatusChanged(
      toEventActor(actor),
      ticketRef(ticket),
      previousStatus,
      newStatus,
      stage,
      previousStage,
      requesterPrincipalId,
      ticket.title
    )
  )
}

/** A linked tracker issue changed status upstream. Fired by the inbound
 *  integration webhook path per linked ticket, before (and regardless of)
 *  status-mapping resolution — the mapped ticket.status_changed, when a
 *  mapping applies, is a separate signal with its own audience. */
export async function emitTicketExternalStatusChanged(
  actor: Actor,
  ticket: Ticket,
  external: {
    integrationType: string
    externalDisplayId: string | null
    externalUrl: string | null
    externalStatus: string
    transition: 'closed' | 'reopened' | null
  }
): Promise<void> {
  await safe('ticket.external_status_changed', () =>
    dispatchTicketExternalStatusChanged(
      toEventActor(actor),
      ticketRef(ticket),
      ticket.title,
      external.integrationType,
      external.externalDisplayId,
      external.externalUrl,
      external.externalStatus,
      external.transition
    )
  )
}

export async function emitTicketAssigned(
  actor: Actor,
  ticket: Ticket,
  previousPrincipalId: string | null,
  previousTeamId: string | null
): Promise<void> {
  await safe('ticket.assigned', () =>
    dispatchTicketAssigned(
      toEventActor(actor),
      ticketRef(ticket),
      ticket.assigneePrincipalId ?? null,
      previousPrincipalId,
      ticket.assigneeTeamId ?? null,
      previousTeamId
    )
  )
}

/** The ticket was renamed (setTicketTitle). Only fired on an actual change. */
export async function emitTicketUpdated(
  actor: Actor,
  ticket: Ticket,
  previousTitle: string
): Promise<void> {
  await safe('ticket.updated', () =>
    dispatchTicketUpdated(toEventActor(actor), ticketRef(ticket), ticket.title, previousTitle, [
      'title',
    ])
  )
}

/** The triage priority moved (setTicketPriority). Only fired on an actual change. */
export async function emitTicketPriorityChanged(
  actor: Actor,
  ticket: Ticket,
  previousPriority: string
): Promise<void> {
  await safe('ticket.priority_changed', () =>
    dispatchTicketPriorityChanged(
      toEventActor(actor),
      ticketRef(ticket),
      ticket.title,
      previousPriority,
      ticket.priority
    )
  )
}

/**
 * A message's content for a ticket event: markdown with images restored from
 * the stored doc, and each teammate mention written as `@Label`. Consumers get
 * the mentioned name, never the mention directive or the principal id inside it.
 */
function eventContent(message: ConversationMessageDTO): string {
  return mentionDirectivesToText(contentJsonToMarkdown(message.contentJson, message.content))
}

/** A reply on a customer ticket thread — an agent reply or the requester's own
 *  reply. senderType disambiguates the two for consumers. */
export async function emitTicketReplied(
  actor: Actor,
  ticket: Ticket,
  message: ConversationMessageDTO,
  outbox?: { collect: CollectEvent; authorName: string | null }
): Promise<void> {
  const write = async () => {
    // Requester replies notify only other watchers, so keep the support name.
    // Agent replies also notify the requester and must use the public label.
    let author = message.author
    if (!outbox && author && message.senderType !== 'visitor') {
      author = (await loadAuthors([author.principalId])).get(author.principalId) ?? null
    }
    return dispatchTicketReplied(
      toEventActor(actor),
      ticketRef(ticket),
      message.id,
      eventContent(message),
      messageAttachments(message),
      message.senderType === 'visitor' ? 'visitor' : 'agent',
      ticket.title,
      outbox ? outbox.authorName : (author?.displayName ?? null),
      ticket.requesterPrincipalId ?? null,
      outbox?.collect
    )
  }
  if (outbox) return write()
  await safe('ticket.replied', write)
}

/** An agent-only internal note added to a ticket thread (never customer-visible). */
export async function emitTicketNoteAdded(
  actor: Actor,
  ticket: Ticket,
  message: ConversationMessageDTO
): Promise<void> {
  await safe('ticket.note_added', () =>
    dispatchTicketNoteAdded(
      toEventActor(actor),
      ticketRef(ticket),
      message.id,
      eventContent(message),
      messageAttachments(message),
      'agent',
      ticket.title,
      message.author?.displayName ?? null
    )
  )
}

/** The due date was set, moved or cleared. Called only when the value actually
 *  changed; a due date given at creation rides ticket.created's ticket ref. */
export async function emitTicketDueChanged(
  actor: Actor,
  ticket: Ticket,
  previousDueAt: Date | null
): Promise<void> {
  await safe('ticket.due_changed', () =>
    dispatchTicketDueChanged(
      toEventActor(actor),
      ticketRef(ticket),
      ticket.title,
      ticket.dueAt ? ticket.dueAt.toISOString() : null,
      previousDueAt ? previousDueAt.toISOString() : null
    )
  )
}

/**
 * A watch changed by hand: `actor` is whoever changed it, `subscriberPrincipalId`
 * whose watch it is (the same person for a self watch or unwatch). Automatic
 * watches never come through here.
 */
export async function emitTicketSubscriberAdded(
  actor: Actor,
  ticket: Ticket,
  subscriberPrincipalId: string,
  reason: string | null,
  /** Who added them, as the person added sees it (the shared-ticket email). */
  actorName?: string | null
): Promise<void> {
  await safe('ticket.subscriber_added', () =>
    dispatchTicketSubscriberAdded(
      { ...toEventActor(actor), ...(actorName ? { displayName: actorName } : {}) },
      ticketRef(ticket),
      ticket.title,
      subscriberPrincipalId,
      reason
    )
  )
}

export async function emitTicketSubscriberRemoved(
  actor: Actor,
  ticket: Ticket,
  subscriberPrincipalId: string,
  reason: string | null
): Promise<void> {
  await safe('ticket.subscriber_removed', () =>
    dispatchTicketSubscriberRemoved(
      toEventActor(actor),
      ticketRef(ticket),
      ticket.title,
      subscriberPrincipalId,
      reason
    )
  )
}

/** The live ticket row a reply edit/delete is announced against, or null when
 *  the ticket is gone (a deleted ticket's thread changes are not announced). */
async function liveTicket(ticketId: TicketId): Promise<Ticket | null> {
  const [row] = await db
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)))
    .limit(1)
  return row ?? null
}

/**
 * A public reply on a ticket thread was edited: a ticket-parented reply, or a
 * conversation-parented reply on a linked pair (both render in the ticket
 * thread). The caller passes only public visitor/agent replies; internal notes
 * and system lines are never announced.
 */
export async function emitTicketReplyUpdated(
  actor: Actor,
  ticketId: TicketId,
  message: ConversationMessageDTO,
  editedAt: Date
): Promise<void> {
  await safe('ticket.reply_updated', async () => {
    const ticket = await liveTicket(ticketId)
    if (!ticket) return
    return dispatchTicketReplyUpdated(
      toEventActor(actor),
      ticketRef(ticket),
      message.id,
      eventContent(message),
      messageAttachments(message),
      message.senderType === 'visitor' ? 'visitor' : 'agent',
      ticket.title,
      message.author?.displayName ?? null,
      editedAt.toISOString()
    )
  })
}

/** A public reply was deleted from a ticket thread (same audience rule as
 *  emitTicketReplyUpdated). */
export async function emitTicketReplyDeleted(
  actor: Actor,
  ticketId: TicketId,
  messageId: string,
  senderType: 'agent' | 'visitor'
): Promise<void> {
  await safe('ticket.reply_deleted', async () => {
    const ticket = await liveTicket(ticketId)
    if (!ticket) return
    return dispatchTicketReplyDeleted(
      toEventActor(actor),
      ticketRef(ticket),
      messageId,
      senderType,
      ticket.title
    )
  })
}

/** A file was added to or removed from a public reply already sent (same
 *  audience rule as emitTicketReplyUpdated). The attachment is the stored ref;
 *  it is placed on a client-reachable URL here, as replies' attachments are. */
export async function emitTicketAttachmentChanged(
  change: 'added' | 'removed',
  actor: Actor,
  ticketId: TicketId,
  message: ConversationMessage,
  attachment: ConversationAttachment
): Promise<void> {
  const type = change === 'added' ? 'ticket.attachment_added' : 'ticket.attachment_removed'
  await safe(type, async () => {
    const ticket = await liveTicket(ticketId)
    if (!ticket) return
    const client = attachmentForClient(attachment)
    return dispatchTicketAttachmentChanged(
      type,
      toEventActor(actor),
      ticketRef(ticket),
      message.id,
      message.senderType === 'visitor' ? 'visitor' : 'agent',
      ticket.title,
      { name: client.name, url: client.url, contentType: client.contentType, size: client.size }
    )
  })
}
