/**
 * Link a ticket to the conversation it was created from (unified inbox §M5's
 * create-ticket flow): inserts the `ticket_conversations` join row, announces
 * the ticket on the conversation thread as a system event (mirrors
 * ticket-links.service.ts's tracker-link note, but on the CONVERSATION side),
 * and lets that same insert/publish keep any open inbox tab in sync.
 *
 * TWO KINDS OF LINK, one join row. A CUSTOMER ticket linked to a conversation
 * IS that conversation (the convergence pair): the two are one item, share a
 * thread, and every pair reader keys off `ticket_type = 'customer'`. Any other
 * type (a back-office task spun off the conversation, a tracker) links as
 * PROVENANCE only — the conversation it came from, kept — and the pair
 * semantics below stay switched off for it. `ticket_type` is denormalized from
 * the ticket at link time so both the partial uniques and every reader can
 * tell the two apart without a join.
 *
 * AUDIENCE (B17, decided with the convergence). For the pair the announcement
 * is for BOTH sides: on the converged shared thread it is the in-thread
 * conversion marker — the conversation's visitor IS the ticket's requester, so
 * "Ticket #N created from this conversation" tells them where their thread
 * went. Customer-facing clients (messenger, portal/widget ticket threads)
 * therefore LOCALIZE it from `metadata.systemEvent` (`kind: 'ticket_created'` +
 * `ticketReference`) via SystemEventNotice; the stored English `content` is
 * only the fallback for agent surfaces, email transcripts, and legacy/
 * unknown-kind rendering — never the display string a customer sees. A
 * provenance link announces TEAM-ONLY instead: internal work is never the
 * customer's business, and nothing about their own thread has changed.
 *
 * The pair is 1:1 (convergence Phase 0): the partial-unique indexes
 * (`ticket_conversations_customer_uq`, `ticket_conversations_customer_ticket_uq`)
 * allow at most one CUSTOMER ticket per conversation AND at most one
 * conversation per CUSTOMER ticket — a violation of either surfaces here as a
 * friendly `ConflictError` instead of a raw constraint violation should two
 * teammates race to link the same conversation or ticket. Both indexes are
 * partial, so provenance links are free-form: several per conversation, several
 * per ticket, and one repeated pair trips only the composite primary key, which
 * reads as the same friendly conflict.
 *
 * SLA handoff (support platform §4.6, "applied first time" semantics): when
 * the conversation has an active SLA whose policy tracks time-to-resolve, the
 * freshly linked CUSTOMER ticket starts its OWN TTR clock under that same
 * policy, ticking from the LINK instant (not the ticket's creation — the row
 * may precede the link by a dialog's worth of drafting). Workflow conversions commit
 * the link, notice, clock and history together. Other links announce and
 * transfer the policy after commit. Neither path starts a clock for an
 * internal task. A customer deadline
 * on internal work would measure a promise the customer never
 * asked for.
 *
 * A NOTE CAN BE SENT BACK ALONG A PROVENANCE LINK (`crossPostTicketNote`).
 * Keeping the originating conversation is only half of what makes a spun-off
 * task useful: the teammate who later reads that conversation needs to know
 * what came of the task. So an internal note on a provenance-linked ticket can
 * be carried onto each conversation it was opened from, as an internal note of
 * its own — a per-note choice its author makes, never the default, since a
 * back-office thread is mostly the specialist's own working chatter and the
 * conversation is the customer's record. The pair is excluded — a customer
 * ticket and its conversation are one thread through the union read, so a
 * carried copy would show twice — and every carried note is stamped with its
 * origin ticket, which is what stops a note travelling in circles.
 */
import {
  db,
  eq,
  gt,
  ne,
  and,
  isNull,
  sql,
  conversations,
  ticketActivity,
  ticketConversations,
  tickets,
  type Ticket,
  type Transaction,
  type ConversationMessageMetadata,
} from '@/lib/server/db'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import type { ConversationId, PrincipalId, TicketId } from '@quackback/ids'
import { can } from '@/lib/server/policy/authorize'
import { ticketFilter } from '@/lib/server/policy/tickets'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError, ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isUniqueViolation } from '@/lib/server/utils'
import { formatTicketNumber } from '@/lib/shared/tickets'
import { copyLinkedAttributes } from './pair-attributes'
import { logger } from '@/lib/server/logger'
import { notTestTicket, notTestConversation } from '@/lib/server/test-data'
import { loadSlaApplied } from '../sla/sla.service'
import { applySlaToTicket, type TicketSlaApplied } from '../sla/ticket-sla.service'
import { syncTicketFirstResponse } from './ticket-first-response'

const log = logger.child({ component: 'ticket-conversation-link' })

/** How long after creating a ticket its creator may still link it unseen. */
const OWN_CREATE_LINK_WINDOW_MS = 10 * 60 * 1000

/**
 * Whether the actor may link this ticket although its ticket filter hides it:
 * only in the link step of the actor's own create. The ticket has no
 * conversation link yet, and its `ticket.created` activity row names the
 * actor. A new ticket takes the source conversation's assignee and no team,
 * so its creator may not see it; any other ticket needs the filter.
 *
 * The create must be recent (`OWN_CREATE_LINK_WINDOW_MS`): the link step
 * follows the create within a request or two, so a ticket the actor filed long
 * ago and that has since left their scope is not reachable this way.
 */
async function isOwnUnlinkedCreate(
  exec: Pick<typeof db, 'select'>,
  ticketId: TicketId,
  actor: Actor
): Promise<boolean> {
  if (!actor.principalId) return false
  const [link] = await exec
    .select({ ticketId: ticketConversations.ticketId })
    .from(ticketConversations)
    .where(eq(ticketConversations.ticketId, ticketId))
    .limit(1)
  if (link) return false
  const [created] = await exec
    .select({ id: ticketActivity.id })
    .from(ticketActivity)
    .where(
      and(
        eq(ticketActivity.ticketId, ticketId),
        eq(ticketActivity.type, 'ticket.created'),
        eq(ticketActivity.principalId, actor.principalId),
        gt(ticketActivity.createdAt, new Date(Date.now() - OWN_CREATE_LINK_WINDOW_MS))
      )
    )
    .limit(1)
  return !!created
}

function ticketNotice(ticket: Ticket) {
  const reference = formatTicketNumber(ticket.number)
  const content =
    ticket.type === 'customer'
      ? `Ticket ${reference} created from this conversation`
      : `Internal ticket ${reference} opened from this conversation`
  return { content, event: { kind: 'ticket_created' as const, ticketReference: reference } }
}

/**
 * Link `ticketId` to `conversationId`. Gated on `ticket.create` — this is only
 * ever called as the second step of the create-ticket flow (createTicketFn
 * then linkTicketToConversationFn), never as a standalone re-link action. A
 * customer ticket links as the conversation's PAIR (see the module doc); any
 * other type links as provenance, which is the join row and a team-only note
 * and nothing else.
 *
 * Both items must be visible to the actor, else NotFound. The one exception is
 * the ticket side of the actor's own create (see `isOwnUnlinkedCreate`).
 */
export async function linkTicketToConversation(
  ticketId: TicketId,
  conversationId: ConversationId,
  actor: Actor
): Promise<void> {
  assertCanLink(actor)
  await assertConversationVisible(conversationId, actor)
  const ticket = await db.transaction(async (tx) => {
    // Sign-in moves the conversation before its tickets. Lock it first here too.
    // A ticket sync can hold this ticket while it adds a notice to the
    // conversation, so leave room for new messages.
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('no key update')
    if (!conversation) throw new NotFoundError('NOT_FOUND', 'Conversation not found')
    const [currentTicket] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt)))
      .for('update')
    if (!currentTicket) {
      throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    }
    // Under the row lock, so a second link cannot slip in between the
    // check and the insert.
    const [visible] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.id, ticketId), ticketFilter(actor)))
      .limit(1)
    if (!visible && !(await isOwnUnlinkedCreate(tx, ticketId, actor))) {
      throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    }
    await insertLink(tx, currentTicket, conversationId, actor)
    return currentTicket
  })
  const isPair = ticket.type === 'customer'
  if (isPair) await syncPair(ticketId, conversationId)
  // Teammate and API links keep their best-effort announcement and
  // policy transfer. Provenance notices are only for the team.
  const { emitSystemMessage } =
    await import('@/lib/server/domains/conversation/conversation.service')
  const { content, event } = ticketNotice(ticket)
  await emitSystemMessage(conversationId, content, event, { internal: !isPair })
  if (isPair) await handoffConversationSlaToTicket(ticketId, conversationId)
  log.info(
    { ticket_id: ticketId, conversation_id: conversationId, ticket_type: ticket.type },
    'ticket linked to conversation'
  )
}

function assertCanLink(actor: Actor) {
  if (!can(actor, PERMISSIONS.TICKET_CREATE)) {
    throw new ForbiddenError('FORBIDDEN', 'You cannot link a ticket to a conversation')
  }
}

/**
 * Internal to createTicketCore. Pass only the row it just inserted in tx.
 * This is the caller's own create by convention. Existing tickets must use
 * linkTicketToConversation so the normal visibility checks run.
 */
export async function stageWorkflowConversion(
  tx: Transaction,
  currentTicket: Ticket,
  conversationId: ConversationId,
  actor: Actor
) {
  if (currentTicket.type !== 'customer') {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Only a customer ticket can convert a conversation'
    )
  }
  assertCanLink(actor)
  await assertConversationVisible(conversationId, actor, tx)
  const ticketId = currentTicket.id
  await insertLink(tx, currentTicket, conversationId, actor)
  const at = new Date()
  const { stageSystemMessage } =
    await import('@/lib/server/domains/conversation/conversation.service')
  const { content, event } = ticketNotice(currentTicket)
  const publishNotice = await stageSystemMessage(tx, conversationId, content, event)
  const policy = await loadSlaApplied(conversationId, tx)
  const applied = policy ? await applySlaToTicket(ticketId, policy.policyId, at, { tx }) : null

  return {
    linkedTicket: applied
      ? { ...currentTicket, slaApplied: applied, updatedAt: at }
      : currentTicket,
    async publish() {
      // stageSystemMessage handles disconnected clients. Like the notice,
      // first-response sync is best effort once the pair has committed.
      await publishNotice()
      await syncPair(ticketId, conversationId)
      log.info(
        { ticket_id: ticketId, conversation_id: conversationId, ticket_type: currentTicket.type },
        'ticket linked to conversation'
      )
    },
  }
}

async function insertLink(
  tx: Transaction,
  currentTicket: Ticket,
  conversationId: ConversationId,
  actor: Actor
) {
  const ticketId = currentTicket.id
  try {
    // Both parents remain locked while their current provenance is checked and linked.
    const [classification] = await tx
      .select({
        realTicket: sql<boolean>`${notTestTicket(tickets.id)}`,
        realConversation: sql<boolean>`${notTestConversation(conversations.id)}`,
      })
      .from(tickets)
      .innerJoin(conversations, eq(conversations.id, conversationId))
      .where(eq(tickets.id, ticketId))
    if (classification.realTicket !== classification.realConversation) {
      throw new ConflictError(
        'TEST_DATA_LINK_CONFLICT',
        'Test and real conversations need separate tickets.'
      )
    }
    await tx.insert(ticketConversations).values({
      ticketId,
      conversationId,
      // Denormalized from the ticket so the partial uniques and every pair
      // reader can tell a pair from provenance without a join.
      ticketType: currentTicket.type,
      linkedByPrincipalId: actor.principalId ?? null,
    })
    await copyLinkedAttributes(tx, currentTicket, conversationId)
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Three constraints can fire: the two partial uniques guarding the 1:1
      // pair (see the module doc) and the composite primary key, the only one
      // a provenance link can trip. Discriminate which. Drizzle wraps the
      // driver error; the pg fields live on `cause`, and the driver may expose
      // the violated index as `constraint`, `constraint_name`, or only in the
      // `detail` text (same idiom as company.service's translateUniqueError).
      const pgErr = (err as { cause?: unknown }).cause ?? err
      const e = pgErr as { constraint?: string; constraint_name?: string; detail?: string }
      const marker = `${e.constraint ?? ''} ${e.constraint_name ?? ''} ${e.detail ?? ''}`
      if (marker.includes('ticket_conversations_pkey')) {
        throw new ConflictError(
          'ALREADY_LINKED',
          'This ticket is already linked to this conversation'
        )
      }
      if (marker.includes('ticket_conversations_customer_ticket_uq')) {
        throw new ConflictError('ALREADY_LINKED', 'This ticket is already linked to a conversation')
      }
      throw new ConflictError('ALREADY_LINKED', 'This conversation already has a linked ticket')
    }
    throw err
  }
}

async function syncPair(ticketId: TicketId, conversationId: ConversationId) {
  // The next message or reconciliation pass can repair this after commit.
  try {
    await syncTicketFirstResponse(ticketId)
  } catch (err) {
    log.warn(
      { err, ticket_id: ticketId, conversation_id: conversationId },
      'ticket first response recompute after a link failed'
    )
  }
}

/**
 * The conversations a ticket links to as PROVENANCE — the ones it was opened
 * from. The customer pair is excluded by the `ticket_type` predicate, the same
 * denormalized column every pair reader keys off; provenance links are
 * free-form, so a ticket may carry several.
 */
export async function resolveProvenanceConversationIds(
  ticketId: TicketId
): Promise<ConversationId[]> {
  const links = await db
    .select({ conversationId: ticketConversations.conversationId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.ticketId, ticketId),
        ne(ticketConversations.ticketType, 'customer')
      )
    )
  return links.map((link) => link.conversationId)
}

/**
 * Carry a ticket's internal note back along its provenance links, on its
 * author's explicit ask (`addTicketNote`'s `shareWithConversation` — a note is
 * the ticket's own until someone decides otherwise). The note lands on each
 * conversation the ticket was opened from as an internal note of
 * its own, authored by the same teammate, written through the conversation
 * domain's own note path (`addAgentNote`) so it gets the whole note pipeline —
 * the updatedAt touch, the agent-channel broadcast, the note event — rather
 * than a bare row insert. The note itself never moves: the ticket thread stays
 * its home, and the conversation gets a copy that names the ticket it came
 * from.
 *
 * PAIR EXCLUSION. A customer ticket's notes are never carried. The pair is one
 * thread already (pair-thread.service's union read serves both parents), so a
 * copy there would show the note twice.
 *
 * LOOP SAFETY. Every carried copy is stamped `crossPostedFromTicketId`, and a
 * note that already carries the stamp is never carried again — the stamp
 * outranks the ask, since sharing is a choice a human makes about an original
 * and not a licence the copy inherits. A copy that finds its way back onto a
 * ticket thread — a relay, an integration replaying it, either of them asking
 * to share as eagerly as the note it echoes — therefore lands once and stops,
 * instead of the two threads bouncing it between them.
 *
 * Best-effort per conversation, like the link announcement: the note has
 * already landed on the ticket, so a copy that fails (the conversation was
 * deleted, the author may note tickets but not act as an agent on
 * conversations, or the conversation is outside the author's scope, which
 * `addAgentNote` answers NotFound) is logged, never surfaced to the caller.
 * So a copy goes only to the provenance conversations the author can see.
 */
export async function crossPostTicketNote(
  ticket: Ticket,
  note: {
    content: string
    authorPrincipalId: PrincipalId
    metadata?: ConversationMessageMetadata
  },
  actor: Actor
): Promise<void> {
  if (ticket.type === 'customer') return
  if (note.metadata?.crossPostedFromTicketId) return
  const conversationIds = await resolveProvenanceConversationIds(ticket.id)
  if (conversationIds.length === 0) return

  // Dynamic, the same precedent the link announcement sets: the conversation
  // domain imports nothing from this one, and the lazy edge keeps it that way.
  const { addAgentNote } = await import('@/lib/server/domains/conversation/conversation.service')
  const reference = formatTicketNumber(ticket.number)
  for (const conversationId of conversationIds) {
    try {
      await addAgentNote(
        conversationId,
        `Note on internal ticket ${reference}: ${note.content}`,
        { principalId: note.authorPrincipalId },
        actor,
        // Plain text: the copy is an echo for context, and the ticket thread
        // keeps the note's full fidelity (rich doc, mentions, attachments).
        null,
        undefined,
        { crossPostedFromTicketId: ticket.id }
      )
    } catch (err) {
      log.warn(
        { err, ticket_id: ticket.id, conversation_id: conversationId },
        'ticket note cross-post failed (note already landed)'
      )
    }
  }
}

/**
 * The SLA handoff itself (support platform §4.6, "applied first time"
 * semantics): when the conversation has an active SLA whose policy tracks
 * time-to-resolve, the ticket starts its OWN TTR clock under that same policy,
 * ticking from the LINK instant. Shared by `linkTicketToConversation` (the
 * create-from-a-conversation flow) and the Phase 1b intake transaction
 * (`createTicketCore`'s backing-conversation path) so the handoff rule lives
 * in ONE place — a conversation with no SLA skips silently (at intake the
 * caller awaits the conversation default SLA first, so the handoff reads it;
 * an SLA that a workflow applies later reaches the ticket only through that
 * workflow's own ticket-targeted step), and a policy without a TTR target no-ops inside
 * applySlaToTicket, which keeps the "does this policy even track TTR" check in
 * ONE place rather than duplicated at the call sites. Best-effort: the link
 * already landed, so a failure is logged, never surfaced. Returns the stamp
 * written to the ticket, or null when nothing was handed over.
 */
export async function handoffConversationSlaToTicket(
  ticketId: TicketId,
  conversationId: ConversationId
): Promise<TicketSlaApplied | null> {
  try {
    const slaApplied = await loadSlaApplied(conversationId)
    if (!slaApplied) return null
    const applied = await applySlaToTicket(ticketId, slaApplied.policyId)
    if (applied) {
      log.info(
        { ticket_id: ticketId, conversation_id: conversationId, policy_id: applied.policyId },
        'ticket TTR clock started from conversation SLA handoff'
      )
    }
    return applied
  } catch (err) {
    log.warn(
      { err, ticket_id: ticketId, conversation_id: conversationId },
      'ticket SLA handoff failed (link already landed)'
    )
    return null
  }
}
