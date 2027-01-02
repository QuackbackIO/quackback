import {
  db,
  conversations,
  conversationAttributeDefinitions,
  tickets,
  ticketTypes,
  eq,
  type Ticket,
  type Transaction,
} from '@/lib/server/db'
import type { TicketId } from '@quackback/ids'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { attributeHasValue, readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { dateTarget } from '@/lib/shared/conversation/date-rules'
import { ValidationError } from '@/lib/shared/errors'
import {
  liveTicketFields,
  ticketDefinition,
  ticketOptionName,
  type TicketFormField,
} from '@/lib/shared/tickets'
import { canCopyField, fieldTicketTypes } from '@/lib/shared/workflows/fields'
import {
  setConversationAttribute,
  validateAttributeValue,
} from '../conversation-attributes/set-attribute.service'
import {
  pairedTicketIdentity,
  pendingPairValue,
  type ticketIdentity,
} from '../tickets/pair-attributes'
import { setTicketFieldValue } from '../tickets/ticket-field.service'
import { publishTicketUpdated } from '../tickets/ticket-intake.service'
import { getOfficeHoursSchedule } from '../settings/settings.office-hours'
import type { SubjectContext, WorkflowAction } from './action.executor'
import { nine } from './workflow-date'
import { setFieldSchema } from './workflow.schemas'

type Action = Extract<WorkflowAction, { type: 'set_field' }>

function invalid(): never {
  throw new ValidationError('VALIDATION_ERROR', 'Invalid workflow field or value')
}

async function definition(tx: Transaction, id: string, fields: TicketFormField[]) {
  if (id.startsWith('workspace.')) {
    const key = id.slice('workspace.'.length)
    const [def] = await tx
      .select()
      .from(conversationAttributeDefinitions)
      .where(eq(conversationAttributeDefinitions.key, key))
      .for('share')
    if (!def || def.archivedAt) invalid()
    return {
      id,
      key,
      fieldType: def.fieldType,
      options: def.options,
      form: undefined,
      visibleToCustomer: false,
    }
  }
  const key = id.split('.')[2]!
  const form = fields.find((f) => f.key === key)
  if (!form) invalid()
  return {
    id,
    key,
    ...ticketDefinition(form),
    form,
    visibleToCustomer: form.visibleToCustomer,
  }
}

/** Tell open inboxes about a value the ticket holds itself. */
export async function publishTicket(id: TicketId) {
  const [row] = await db.select().from(tickets).where(eq(tickets.id, id))
  if (row) await publishTicketUpdated(row)
}

export async function setWorkflowField(action: Action, ctx: SubjectContext) {
  const { conversationId, workflowId, onFieldDecision, actor } = ctx
  if (!workflowId || actor.principalType !== 'service') invalid()
  const { today, ...input } = action
  if (!setFieldSchema.safeParse(input).success) invalid()
  const result = await db.transaction(async (tx) => {
    const typeIds = fieldTicketTypes(action)
    let shared: Record<string, unknown>
    let ticket: Pick<Ticket, keyof ReturnType<typeof ticketIdentity>> | undefined
    if (conversationId) {
      // Linkers and other pair writes take the conversation first. Check both
      // definitions under lock so a visibility change cannot expose a private answer.
      const [chat] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .for('no key update')
      if (!chat) invalid()
      await ctx.lockFieldRun?.(tx)
      ctx.beforeWrite?.(chat)
      shared = chat.customAttributes
      if (typeIds.length)
        [ticket] = await pairedTicketIdentity(tx, conversationId).for('no key update', {
          of: tickets,
        })
    } else {
      // With no conversation, the ticket holds its own workspace fields too.
      await ctx.lockFieldRun?.(tx)
      const [own] = await tx.select().from(tickets).where(eq(tickets.id, ctx.ticketId))
      if (!own) invalid()
      shared = own.customAttributes
      ticket = own
    }
    if (typeIds.some((id) => ticket?.ticketTypeId !== id)) {
      await onFieldDecision?.(tx, ticket ? 'wrong_type' : 'no_ticket')
      return null
    }
    let fields: TicketFormField[] = []
    if (ticket?.ticketTypeId) {
      const [type] = await tx
        .select()
        .from(ticketTypes)
        .where(eq(ticketTypes.id, ticket.ticketTypeId))
        .for('share')
      if (!type || type.deletedAt) invalid()
      fields = liveTicketFields(type.fields)
    }
    const target = await definition(tx, action.field, fields)
    const { value } = action
    let answer: unknown
    switch (value.kind) {
      case 'clear':
        answer = null
        break
      case 'days':
        if (target.fieldType !== 'date' && target.fieldType !== 'date_time') invalid()
        answer = dateTarget('on', value.days, today) ?? invalid()
        // The same hour as a reminder on a date.
        if (target.fieldType === 'date_time') {
          const { timezone } = await getOfficeHoursSchedule(tx)
          answer = new Date(nine(answer as string, timezone)).toISOString()
        }
        break
      case 'fixed':
        answer = value.value
        break
      case 'copy': {
        const source = await definition(tx, value.field, fields)
        if (!canCopyField(source, target)) invalid()
        const values =
          source.form && ticket
            ? (
                await tx
                  .select({ attrs: tickets.customAttributes })
                  .from(tickets)
                  .where(eq(tickets.id, ticket.id))
              )[0]!.attrs
            : shared
        const pending =
          source.form || !conversationId
            ? undefined
            : await pendingPairValue(tx, conversationId, source.key)
        const raw = pending ?? (Object.hasOwn(values, source.key) ? values[source.key] : undefined)
        const read = readAttributeValue(raw)
        if (source.form && read?.src) invalid()
        if (!attributeHasValue(raw) || (typeof read?.v === 'string' && !read.v.trim())) {
          await onFieldDecision?.(tx, 'empty')
          return null
        }
        const current =
          source.form && typeof read?.v === 'string'
            ? ticketOptionName(source.form, read.v)
            : read?.v
        if (
          !setFieldSchema.safeParse({ ...input, value: { kind: 'fixed', value: current } }).success
        )
          invalid()
        answer = validateAttributeValue(source, current)
        break
      }
    }
    if (target.form && typeof answer === 'string') answer = ticketOptionName(target.form, answer)
    const normalized = validateAttributeValue(target, answer)
    const write = { tx, workflowId, cause: ctx.workflowCause }
    let changed = null
    if (target.form) {
      if (!ticket) invalid()
      const writer = boundedServiceActor(
        new Set([PERMISSIONS.TICKET_SET_STATUS]),
        actor.principalId
      )
      changed = await setTicketFieldValue(ticket.id, target.key, normalized, writer, write)
    } else {
      await setConversationAttribute(
        conversationId ? { conversationId } : { ticketId: ctx.ticketId },
        target.key,
        normalized,
        'workflow',
        undefined,
        { ...write, principalId: actor.principalId }
      )
    }
    await onFieldDecision?.(tx)
    return { changed }
  })
  if (result?.changed) await publishTicketUpdated(result.changed)
  else if (result && !conversationId) await publishTicket(ctx.ticketId)
  return { label: result ? 'field updated' : null }
}
