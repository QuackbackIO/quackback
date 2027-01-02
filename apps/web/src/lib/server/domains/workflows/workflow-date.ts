import type { ConversationId, TicketId, TicketTypeId } from '@quackback/ids'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  desc,
  eq,
  events,
  gt,
  isNull,
  or,
  sql,
  ticketActivity,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
  type Ticket,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import { kvGet, kvSet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { notTestPrincipal, notTestTicket } from '@/lib/server/test-data'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { attributeDay, dateTarget, MAX_DATE_OFFSET } from '@/lib/shared/conversation/date-rules'
import { ValidationError } from '@/lib/shared/errors'
import { savedMoment } from '@/lib/shared/moment'
import { shiftDays, workspaceDay, zonedWallClockToUtc } from '@/lib/shared/office-hours'
import { fieldTicketType } from '@/lib/shared/workflows/fields'
import { getOfficeHoursSchedule } from '../settings/settings.office-hours'
import { pendingPairValue } from '../tickets/pair-attributes'
import { triggerSettingsSchema } from './workflow.schemas'

// A reminder may run late, after an outage or in a long queue, but only on its
// own day: from 09:00 to midnight. A date and time gets as long.
export const DATE_GRACE_MS = 15 * 60 * 60_000
// Even a move from the earliest "before" to the latest "after" cannot reuse a receipt.
const RECEIPT_SECONDS = (2 * MAX_DATE_OFFSET + 3) * 86400

export function dateRule(settings: Workflow['triggerSettings']) {
  const field = triggerSettingsSchema.shape.dateField.safeParse(settings.dateField)
  const days = triggerSettingsSchema.shape.dateDays.safeParse(settings.dateDays)
  if (!field.success || !field.data || !days.success) return null
  const typeId = fieldTicketType(field.data) as TicketTypeId | undefined
  const key = typeId ? field.data.split('.')[2]! : field.data.slice('workspace.'.length)
  return { typeId, key, offset: days.data ?? 0 }
}
type Rule = NonNullable<ReturnType<typeof dateRule>>

type DateType = 'date' | 'date_time'
const dateType = (type: string): DateType | undefined =>
  type === 'date' || type === 'date_time' ? type : undefined

/** The date a stored value holds: a day, or one moment. */
const readDate = (type: DateType, value: unknown) =>
  type === 'date' ? attributeDay(value) : savedMoment(value)

/** The field's type while it can start a workflow. */
export async function activeDate(tx: Transaction, { typeId, key }: Rule) {
  if (typeId) {
    const [type] = await tx
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, typeId))
      .for('share')
    const field = !type?.deletedAt && type?.fields.find((f) => f.key === key && !f.archivedAt)
    return field ? dateType(field.type) : undefined
  }
  const [def] = await tx
    .select()
    .from(conversationAttributeDefinitions)
    .where(eq(conversationAttributeDefinitions.key, key))
    .for('share')
  return def && !def.archivedAt ? dateType(def.fieldType) : undefined
}

// When this server first looked at dates on tickets with no conversation. An
// earlier date passed before workflows could run on them.
const TICKETS_SINCE = 'workflow:date:tickets'

export async function startTicketDates(tx?: Transaction) {
  const opts = tx ? { executor: tx } : {}
  if ((await kvGet(TICKETS_SINCE, opts)) === null)
    await kvSetNx(TICKETS_SINCE, Date.now(), 3650 * 86400, opts)
}

export const approvalKey = (id: Workflow['id']) => 'workflow:date:approved:' + id

// An older server can still PATCH settings without the new read check. Only the
// field that passed it may start. A rename there must not stop the workflow.
export async function approveDateTrigger(tx: Transaction, workflow: Workflow) {
  const rule = dateRule(workflow.triggerSettings)
  if (!rule || !(await activeDate(tx, rule)))
    throw new ValidationError('VALIDATION_ERROR', 'Choose a date field.')
  await startTicketDates(tx)
  await kvSet(approvalKey(workflow.id), workflow.triggerSettings.dateField, RECEIPT_SECONDS, {
    executor: tx,
  })
}

export function nine(day: string, zone: string) {
  const [year, month, date] = day.split('-').map(Number)
  return zonedWallClockToUtc(year, month, date, 9, 0, zone).getTime()
}

/** When a reminder for this day or moment is due. A day starts at 09:00. */
export function dueAt(date: string, offset: number, zone: string) {
  return date.includes('T')
    ? Date.parse(shiftDays(date, offset, zone))
    : nine(dateTarget('on', offset, date)!, zone)
}

interface Reminder {
  /** Null for a ticket with no conversation. */
  conversationId: ConversationId | null
  ticketId?: TicketId
  /** The field's day, or its moment on a date and time field. */
  day: string
  zone: string
  revision: number
}

// Form answers are bare strings. Only a change to this answer counts
// as setting it inside the window. Ticket updates also include replies.
async function answeredDate(
  tx: Transaction,
  ticket: Ticket,
  key: string,
  day: string,
  type: DateType
) {
  if (readDate(type, ticket.customAttributes[key]) !== day) return
  const [edit] = await tx
    .select({
      at: ticketActivity.createdAt,
      automated: sql<boolean>`${ticketActivity.metadata}->>'workflowId' is not null`,
    })
    .from(ticketActivity)
    .where(
      and(
        eq(ticketActivity.ticketId, ticket.id),
        eq(ticketActivity.type, 'field.changed'),
        sql`${ticketActivity.metadata}->>'key' = ${key}`
      )
    )
    .orderBy(desc(ticketActivity.createdAt), desc(ticketActivity.id))
    .limit(1)
  return {
    ticketId: ticket.id,
    at: (edit?.at ?? ticket.createdAt).getTime(),
    automated: edit?.automated,
  }
}

function sharedDate(
  value: unknown,
  day: string,
  type: DateType,
  createdAt: Date,
  ticketId?: TicketId
) {
  const read = readAttributeValue(value)
  if (!read || readDate(type, read.v) !== day) return
  return {
    ticketId,
    at: read.at ? Date.parse(read.at) : createdAt.getTime(),
    automated: read.src === 'workflow',
  }
}

// The run's start has locked the ticket and found no conversation.
async function currentTicketDate(tx: Transaction, id: TicketId, day: string, rule: Rule) {
  const [row] = await tx
    .select({ ticket: tickets, category: ticketStatuses.category })
    .from(tickets)
    .innerJoin(ticketStatuses, eq(ticketStatuses.id, tickets.statusId))
    .where(and(eq(tickets.id, id), isNull(tickets.deletedAt), notTestTicket(tickets.id)))
  if (!row) return
  const { ticket, category } = row
  if (ticket.resolvedAt || category === 'closed') return 'closed'
  const type = await activeDate(tx, rule)
  if (!type) return
  if (!rule.typeId)
    return sharedDate(ticket.customAttributes[rule.key], day, type, ticket.createdAt, id)
  return ticket.ticketTypeId === rule.typeId
    ? answeredDate(tx, ticket, rule.key, day, type)
    : undefined
}

async function currentDate(tx: Transaction, reminder: Reminder, rule: Rule) {
  const { conversationId, ticketId } = reminder
  if (!conversationId) return ticketId && currentTicketDate(tx, ticketId, reminder.day, rule)
  const [chat] = await tx
    .select()
    .from(conversations)
    .where(
      and(eq(conversations.id, conversationId), notTestPrincipal(conversations.visitorPrincipalId))
    )
  if (!chat || chat.endReason === 'spam' || chat.endReason === 'merged') return
  if (chat.status === 'closed') return 'closed'
  const [pair] = await tx
    .select({
      ticket: tickets,
      category: ticketStatuses.category,
      real: notTestPrincipal(tickets.requesterPrincipalId).as('real'),
    })
    .from(ticketConversations)
    .innerJoin(tickets, eq(tickets.id, ticketConversations.ticketId))
    .innerJoin(ticketStatuses, eq(ticketStatuses.id, tickets.statusId))
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .for('share')
  const ticket = pair?.ticket
  if (ticket && (!pair.real || ticket.deletedAt || ticket.type !== 'customer')) return
  if (ticket?.resolvedAt || pair?.category === 'closed') return 'closed'
  const type = await activeDate(tx, rule)
  if (!type) return
  const { key, typeId } = rule
  if (typeId) {
    if (!ticket || ticket.id !== ticketId || ticket.ticketTypeId !== typeId) return
    return answeredDate(tx, ticket, key, reminder.day, type)
  }
  const pending = ticket && (await pendingPairValue(tx, conversationId, key))
  const value = pending ?? chat.customAttributes[key]
  return sharedDate(value, reminder.day, type, chat.createdAt, ticket?.id)
}

// Called inside the start transaction, after locking the workflow and
// the conversation, or the ticket that has none.
export async function claimDate(tx: Transaction, workflow: Workflow, reminder: Reminder) {
  const { conversationId, day, zone, revision } = reminder
  const rule = dateRule(workflow.triggerSettings)
  if (!rule || workflow.updatedAt.getTime() !== revision) return false
  const current = await currentDate(tx, reminder, rule)
  // The moment passed while this was closed. Reopening it later is too late, and
  // a reply reopens without an event.
  if (current === 'closed') return 'closed'
  if (
    !current ||
    !Number.isFinite(current.at) ||
    (await getOfficeHoursSchedule(tx)).timezone !== zone
  )
    return false
  const now = new Date()
  const since = conversationId ? null : await kvGet<number>(TICKETS_SINCE, { executor: tx })
  const target = dueAt(day, rule.offset, zone)
  const today = day.includes('T') ? now.toISOString() : workspaceDay(zone, now)
  const lateWrite = current.at > target
  if (lateWrite && (rule.offset >= 0 || day < today)) return false
  const due = lateWrite ? current.at : target
  if (since !== null && due < since) return false
  if (due < revision || due > now.getTime() || due < now.getTime() - DATE_GRACE_MS) return false

  // A close and reopen can both happen between ticks, including during downtime.
  const transition = (entity: 'conversation' | 'ticket', id: string) =>
    and(
      eq(events.entityType, entity),
      eq(events.entityId, id),
      eq(events.type, entity + '.status_changed')
    )
  const [reopened] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        or(
          conversationId ? transition('conversation', conversationId) : undefined,
          current.ticketId ? transition('ticket', current.ticketId) : undefined
        ),
        gt(events.occurredAt, new Date(due)),
        sql`${events.payload}->>'previousStatus' = 'closed'`
      )
    )
    .limit(1)
  if (reopened) return false

  const key = `workflow:date:${workflow.id}:${conversationId ?? reminder.ticketId}`
  const opts = { executor: tx }
  // Allow a workflow to plan a later reminder, but stop after four consecutive
  // workflow-written dates. A human, customer or import starts a new chain.
  const depth = current.automated ? ((await kvGet<number>(key, opts)) ?? 0) + 1 : 0
  const receipt = key + ':' + day
  if (depth > 4 || (await kvGet(receipt, opts))) return false
  if (
    current.ticketId &&
    !(await kvSetNx(
      `workflow:date:${workflow.id}:${current.ticketId}:${day}`,
      true,
      RECEIPT_SECONDS,
      opts
    ))
  )
    return false
  await kvSet(receipt, true, RECEIPT_SECONDS, opts)
  await kvSet(key, depth, RECEIPT_SECONDS, opts)
  return true
}
