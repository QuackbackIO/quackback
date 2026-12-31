/**
 * The ONE write path for conversation/ticket attribute values. Every source
 * (teammate inline editor, macro, workflow action, AI, customer forms) goes
 * through here, so validation against the definition and the provenance
 * envelope `{ v, src, at }` can never be skipped. AI writes obey the
 * precedence rule: AI never overwrites a value another source set (including
 * bare legacy values of unknown provenance), only its own.
 */
import {
  db,
  eq,
  and,
  isNull,
  sql,
  conversations,
  tickets,
  ticketTypes,
  conversationAttributeDefinitions,
} from '@/lib/server/db'
import type { ConversationAttributeOption, Ticket, Transaction } from '@/lib/server/db'
import type { ConversationId, TicketId } from '@quackback/ids'
import { writtenDay } from '@/lib/shared/conversation/date-rules'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { JsonValue } from '@/lib/shared/json'
import { writtenMoment } from '@/lib/shared/moment'
import {
  attributeHasValue,
  readAttributeValue,
  type ConversationAttributeEnvelope,
  type ConversationAttributeSource,
} from '@/lib/shared/conversation/attribute-values'
import type { EventContext } from '@/lib/server/events/envelope'
import type { EventActor } from '@/lib/server/events/types'
import type { Actor } from '@/lib/server/policy/types'
import { conversationFilter } from '@/lib/server/policy/conversations'
import { ticketFilter } from '@/lib/server/policy/tickets'
import {
  attributePairs,
  ticketIdentity,
  pairedTicketIdentity,
  attributeKeys,
  pairAttributesPending,
  copyPendingAttributes,
  rememberPairClear,
  sharedValues,
  ticketAttributeValues,
} from '../tickets/pair-attributes'
import { dispatchConversationAttributeChanged } from '@/lib/server/events/dispatch'

/** Attributes live on conversations AND tickets; one writer serves both. */
export type SetAttributeTarget = { conversationId: ConversationId } | { ticketId: TicketId }

interface AttributeAction {
  tx?: Transaction
  principalId: string | null
  workflowId?: string
  cause?: Partial<EventContext>
}

interface AttributeDefinitionShape {
  key: string
  fieldType: string
  options: ConversationAttributeOption[] | null
  archivedAt: Date | null
}

/**
 * Validate + normalize a value against its definition. Pure. Returns the
 * value to store, or null when the write is an unset ('' and [] normalize to
 * unset so inline editors can clear without a special path).
 */
export function validateAttributeValue(
  def: Pick<AttributeDefinitionShape, 'key' | 'fieldType' | 'options'>,
  value: unknown
): unknown | null {
  if (value === null || value === undefined || value === '') return null
  const fail = (expected: string): never => {
    throw new ValidationError('VALIDATION_ERROR', `Attribute '${def.key}' expects ${expected}`)
  }
  switch (def.fieldType) {
    case 'text':
      return typeof value === 'string' ? value.trim() || null : fail('a text value')
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : fail('a number')
    case 'checkbox':
      return typeof value === 'boolean' ? value : fail('true or false')
    case 'date':
      return writtenDay(value) ?? fail('a date')
    case 'date_time':
      return writtenMoment(value) ?? fail('a date and time with a time zone')
    case 'select': {
      const ids = new Set((def.options ?? []).map((o) => o.id))
      if (typeof value !== 'string' || !ids.has(value)) fail('one of its option ids')
      return value
    }
    case 'multi_select': {
      const ids = new Set((def.options ?? []).map((o) => o.id))
      if (!Array.isArray(value)) fail('an array of option ids')
      const list = value as unknown[]
      if (!list.every((v) => typeof v === 'string' && ids.has(v))) fail('an array of option ids')
      const deduped = [...new Set(list as string[])]
      return deduped.length === 0 ? null : deduped
    }
    default:
      return fail('a supported field type')
  }
}

/** The order of a multi-select's options is not part of the answer. */
function sameAnswer(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b
  return a.length === b.length && a.every((id) => b.includes(id))
}

/** The conversation.attribute_changed event actor, derived from `src` alone.
 *  AI writes use the configured V2 assistant identity.
 *  Consumers of this event's actor (e.g. the notification handler's
 *  `event.actor.displayName`) show it verbatim to a human, so a renamed
 *  assistant must actually carry through here, not merely omit the field.
 *  Teammate and customer writes are 'user' actors, matching how
 *  conversation.webhooks.ts's toEventActor treats every non-service principal
 *  (including anonymous visitors) as 'user'. */
export async function attributeChangeActor(src: ConversationAttributeSource): Promise<EventActor> {
  if (src !== 'ai') return { type: 'user' }
  const { getAssistantRuntimeConfig } =
    await import('@/lib/server/domains/settings/settings.assistant')
  const assistant = await getAssistantRuntimeConfig()
  return { type: 'service', displayName: assistant.config.identity.name }
}

/** The visible refusal thrown when a customer-sourced write loses the
 *  write-once precedence rule (see setConversationAttribute's doc). Distinct
 *  from the AI rule (a silent no-op): a customer submitting a collect block
 *  is a caller that needs to know its write didn't happen, not one that can
 *  poll for a state change. */
export const CUSTOMER_ATTRIBUTE_LOCKED_CODE = 'ATTRIBUTE_LOCKED'

/**
 * Set (or unset, with null) one attribute on a conversation or ticket.
 * Validates against the registry definition, wraps the value in a
 * `{ v, src, at }` envelope, and merges it into custom_attributes atomically
 * (sibling keys written concurrently are preserved). Returns the row's
 * updated attributes.
 *
 * Two source-specific precedence rules gate the write:
 *   - AI (`src: 'ai'`) onto a slot another source filled is a SILENT no-op
 *     (classifier runs must not error), returning the current state.
 *   - customer (`src: 'customer'`, the conversational-block collect/
 *     collect_reply resume) onto a slot already holding a non-'ai',
 *     non-empty value is a VISIBLE refusal (throws ATTRIBUTE_LOCKED) — a
 *     collect block's write-once semantics ("only our team can change this
 *     now"): teammate/workflow writes always win over the customer, and the
 *     customer may still fill an empty slot or one only AI has touched.
 *     A workflow handles the refusal according to its action failure
 *     policy. Continuing leaves the existing value intact.
 */
export async function setConversationAttribute(
  target: SetAttributeTarget,
  key: string,
  value: unknown,
  src: ConversationAttributeSource,
  viewer?: Actor,
  action?: AttributeAction
): Promise<Record<string, JsonValue>> {
  return (await writeConversationAttribute(target, key, value, src, { viewer, action })).attributes
}

/** A teammate's value for one of many tickets. A ticket that already holds it
 *  is left alone, unless AI chose it: the teammate's choice then sticks. */
export async function setTicketAttribute(
  ticketId: TicketId,
  key: string,
  value: unknown,
  viewer: Actor
): Promise<void> {
  await writeConversationAttribute({ ticketId }, key, value, 'teammate', {
    viewer,
    skipUnchanged: true,
  })
}

/** Only the classifier needs to know whether its write won. A concurrent
 * teammate may have chosen exactly the same option. */
export async function applyAiClassification(
  conversationId: ConversationId,
  key: string,
  optionId: string | null,
  classification?: { tx: Transaction; actor: EventActor }
): Promise<boolean> {
  const result = await writeConversationAttribute({ conversationId }, key, optionId, 'ai', {
    skipUnchanged: true,
    classification,
  })
  return result.written
}

async function writeConversationAttribute(
  target: SetAttributeTarget,
  key: string,
  value: unknown,
  src: ConversationAttributeSource,
  {
    viewer,
    action,
    skipUnchanged,
    classification,
  }: {
    viewer?: Actor
    action?: AttributeAction
    skipUnchanged?: boolean
    classification?: { tx: Transaction; actor: EventActor }
  }
) {
  const scope = viewer
    ? 'conversationId' in target
      ? conversationFilter(viewer)
      : ticketFilter(viewer)
    : undefined
  const save = async (
    connection: Transaction,
    pairId?: ConversationId,
    targetTicket?: Pick<Ticket, keyof ReturnType<typeof ticketIdentity>>
  ) => {
    const conversationId = 'conversationId' in target ? target.conversationId : pairId
    const table = conversationId ? conversations : tickets
    const id = pairId ?? ('conversationId' in target ? target.conversationId : target.ticketId)
    // A ticket edit always rechecks ticket scope, even when the UPDATE lands on its pair.
    const writeScope =
      pairId && scope && 'ticketId' in target
        ? sql`exists (select 1 from ${tickets} where ${eq(tickets.id, target.ticketId)} and ${scope})`
        : scope
    const targetRow = and(eq(table.id, id), writeScope)
    const selection = connection
      .select({
        customAttributes: table.customAttributes,
        ...(src === 'customer' && conversationId
          ? { visitor: conversations.visitorPrincipalId }
          : {}),
      })
      .from(table)
      .where(targetRow)
    const pending = conversationId && (await pairAttributesPending(connection))
    // Serialize the previous value with the update and both outbox records.
    const [row] = await selection.for('no key update')
    const missingTarget = () =>
      'conversationId' in target
        ? new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
        : new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    if (!row) throw missingTarget()

    // A rename may have committed while we waited for the value lock.
    const [def] = await connection
      .select()
      .from(conversationAttributeDefinitions)
      .where(eq(conversationAttributeDefinitions.key, key))
      .for('share')
    if (!def) {
      throw new NotFoundError('ATTRIBUTE_NOT_FOUND', `No attribute definition for key '${key}'`)
    }
    if (def.archivedAt) {
      throw new ValidationError('ATTRIBUTE_ARCHIVED', `Attribute '${key}' is archived`)
    }
    const normalized = validateAttributeValue(def, value)

    // jsonb is JSON-safe by construction, hence the serializable value type.
    let current = (row.customAttributes ?? {}) as Record<string, JsonValue>
    let rememberClear = false
    if (conversationId && pending) {
      const pairs = await attributePairs(connection, eq(conversations.id, conversationId))
      if (pairs.length) {
        const changes = await copyPendingAttributes(connection, pairs)
        if (changes) {
          current = { ...current, ...changes.get(conversationId) }
          rememberClear = normalized === null && Object.hasOwn(pairs[0].ticketValues ?? {}, key)
        }
      }
    }
    // Live and handoff classifications can agree after reading the same
    // snapshot. Only the first writer should get an event and a note.
    const stored = readAttributeValue(current[key])
    // A teammate also takes over a value AI set, or one from before sources
    // were stored, which a linked ticket does not show.
    const takesOver = stored?.src === 'ai' ? src !== 'ai' : !stored?.src && src === 'teammate'
    if (
      skipUnchanged &&
      (normalized === null
        ? !Object.hasOwn(current, key)
        : !takesOver && sameAnswer(stored?.v, normalized))
    ) {
      return { attributes: current, written: false }
    }
    if (src === 'ai' && attributeHasValue(current[key])) {
      // Occupied by teammate/workflow/customer or a legacy value of unknown
      // provenance: AI only overwrites its own writes.
      if (readAttributeValue(current[key])?.src !== 'ai')
        return { attributes: current, written: false }
    }
    if (src === 'customer' && attributeHasValue(current[key])) {
      // Occupied by teammate/workflow/customer or a legacy value of unknown
      // provenance: a customer write may only fill an empty slot or one only
      // AI has touched. Unlike the AI rule above, this is a VISIBLE refusal —
      // see the doc comment.
      if (readAttributeValue(current[key])?.src !== 'ai') {
        throw new ValidationError(
          CUSTOMER_ATTRIBUTE_LOCKED_CODE,
          `Attribute '${key}' is already set and can no longer be changed by the customer`
        )
      }
    }

    const changedAt = new Date()
    const patch =
      normalized === null
        ? sql`${table.customAttributes} - ${key}::text`
        : sql`${table.customAttributes} || ${JSON.stringify({
            [key]: {
              v: normalized,
              src,
              at: changedAt.toISOString(),
            } satisfies ConversationAttributeEnvelope,
          })}::jsonb`

    const [updated] = await connection
      .update(table)
      .set({ customAttributes: patch, updatedAt: changedAt })
      .where(targetRow)
      .returning({ customAttributes: table.customAttributes })

    if (!updated) throw missingTarget()
    if (conversationId && rememberClear) await rememberPairClear(connection, conversationId, key)

    const ticket =
      targetTicket ??
      (conversationId && (await pairedTicketIdentity(connection, conversationId))[0])
    if (ticket) {
      const { emitTicketFieldChange } = await import('../tickets/ticket-field-event')
      const principalId =
        src === 'customer'
          ? row.visitor
          : (viewer?.principalId ?? action?.principalId ?? classification?.actor.principalId)
      await emitTicketFieldChange(
        connection,
        ticket,
        { source: 'workspace', key, label: def.label, type: def.fieldType, options: def.options },
        readAttributeValue(current[key])?.v,
        normalized,
        {
          // Only a workflow run names its workflow. A macro applied with an API
          // key also writes as a service, and must not pass for one.
          source:
            (viewer?.principalType === 'service' && src === 'teammate') ||
            (src === 'workflow' && !action?.workflowId)
              ? 'api'
              : src,
          principalId: principalId ?? null,
          ...(src === 'workflow' && action?.workflowId ? { workflowId: action.workflowId } : {}),
        },
        changedAt,
        src === 'workflow' ? action?.cause : undefined
      )
    }

    return {
      attributes: updated.customAttributes as Record<string, JsonValue>,
      written: true,
      normalized,
    }
  }

  const emitChange = async (
    conversationId: ConversationId,
    normalized: unknown,
    tx?: Transaction
  ) => {
    const actor = classification?.actor ?? (await attributeChangeActor(src))
    const [conversation] = await (tx ?? db)
      .select({
        id: conversations.id,
        status: conversations.status,
        channel: conversations.channel,
        priority: conversations.priority,
        assignedTeamId: conversations.assignedTeamId,
      })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    if (!conversation) {
      if (tx) throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
      return
    }
    const change = [actor, conversation, key, normalized as JsonValue | null, src] as const
    if (tx) await dispatchConversationAttributeChanged(...change, tx)
    else void dispatchConversationAttributeChanged(...change)
  }

  if ('ticketId' in target) {
    const match = eq(tickets.id, target.ticketId)
    // Linkers lock the conversation first. If a link appeared while waiting
    // on an unpaired ticket, release the ticket and start in that order.
    const attempt = async (tx: Transaction) => {
      const [pair] = await attributePairs(tx, match).for('no key update', { of: conversations })
      const [ticket] = await tx
        .select({ ...ticketIdentity(), attributes: tickets.customAttributes })
        .from(tickets)
        .where(and(match, scope))
        .for('no key update')
      if (!ticket) throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
      const type = ticket.ticketTypeId
        ? await tx.query.ticketTypes.findFirst({
            columns: { fields: true },
            where: eq(ticketTypes.id, ticket.ticketTypeId),
          })
        : undefined
      if (!pair) {
        if ((await attributePairs(tx, match)).length) return null
        if (type?.fields.some((field) => field.key === key)) {
          throw new ValidationError(
            'VALIDATION_ERROR',
            `A ticket field already uses the key '${key}'.`
          )
        }
        const saved = await save(tx, undefined, ticket)
        return {
          ...saved,
          attributes: ticketAttributeValues(saved.attributes, undefined, type?.fields)
            .customAttributes,
        }
      }
      const saved = await save(tx, pair.conversationId, ticket)
      if (saved.written && src !== 'workflow')
        await emitChange(pair.conversationId, saved.normalized, tx)
      const shared = sharedValues(saved.attributes, await attributeKeys(tx))
      const { customAttributes } = ticketAttributeValues(ticket.attributes, shared, type?.fields)
      return { ...saved, attributes: customAttributes }
    }
    // A workflow holds the ticket and has checked that it has no conversation.
    // It saves its receipt with this write, and tells open inboxes afterwards.
    if (action?.tx) {
      const result = await attempt(action.tx)
      if (!result) throw new ConflictError('TICKET_LINKED', 'Ticket has a conversation')
      return result
    }
    for (;;) {
      const result = await db.transaction(attempt)
      if (!result) continue
      if (result.written) {
        // Other open inboxes only learn of a ticket's own values from this.
        const row = await db.query.tickets.findFirst({
          where: and(match, isNull(tickets.deletedAt)),
        })
        const { publishTicketUpdated } = await import('../tickets/ticket-intake.service')
        if (row) await publishTicketUpdated(row)
      }
      return result
    }
  }

  // Keep the conversation locked through event insertion so a later edit
  // cannot overtake the customer or teammate write.
  if (classification || src === 'teammate' || src === 'customer') {
    const write = async (tx: Transaction) => {
      const result = await save(tx)
      if (result.written) await emitChange(target.conversationId, result.normalized, tx)
      return result
    }
    return classification ? write(classification.tx) : db.transaction(write)
  }

  if (src === 'workflow' && action?.tx) return save(action.tx)
  const result = await db.transaction(save)
  // Workflow writes must never trigger themselves. AI edits keep their
  // existing post-write dispatch and actor lookup.
  if (result.written && src !== 'workflow') {
    await emitChange(target.conversationId, result.normalized)
  }

  return result
}
