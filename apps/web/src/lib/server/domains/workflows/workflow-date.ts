import type { ConversationId, TicketId, TicketTypeId } from '@quackback/ids'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  desc,
  eq,
  events,
  gt,
  or,
  sql,
  ticketActivity,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import { kvGet, kvSet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { notTestPrincipal } from '@/lib/server/test-data'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { attributeDay, dateTarget, MAX_DATE_OFFSET } from '@/lib/shared/conversation/date-rules'
import { ValidationError } from '@/lib/shared/errors'
import { workspaceDay, zonedWallClockToUtc } from '@/lib/shared/office-hours'
import { fieldTicketType } from '@/lib/shared/workflows/fields'
import { getOfficeHoursSchedule } from '../settings/settings.office-hours'
import { pendingPairValue } from '../tickets/pair-attributes'
import { triggerSettingsSchema } from './workflow.schemas'

// A reminder may run late, after an outage or in a long queue, but only on its
// own day: from 09:00 to midnight.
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

async function activeDate(tx: Transaction, { typeId, key }: Rule) {
  if (typeId) {
    const [type] = await tx
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, typeId))
      .for('share')
    return (
      type &&
      !type.deletedAt &&
      type.category === 'customer' &&
      type.fields.some((f) => f.key === key && f.type === 'date' && !f.archivedAt)
    )
  }
  const [def] = await tx
    .select()
    .from(conversationAttributeDefinitions)
    .where(eq(conversationAttributeDefinitions.key, key))
    .for('share')
  return def && !def.archivedAt && def.fieldType === 'date'
}

export const approvalKey = (id: Workflow['id']) => 'workflow:date:approved:' + id

// An older server can still PATCH settings without the new read check. Only the
// field that passed it may start. A rename there must not stop the workflow.
export async function approveDateTrigger(tx: Transaction, workflow: Workflow) {
  const rule = dateRule(workflow.triggerSettings)
  if (!rule || !(await activeDate(tx, rule)))
    throw new ValidationError('VALIDATION_ERROR', 'Choose a date field.')
  await kvSet(approvalKey(workflow.id), workflow.triggerSettings.dateField, RECEIPT_SECONDS, {
    executor: tx,
  })
}

export function nine(day: string, zone: string) {
  const [year, month, date] = day.split('-').map(Number)
  return zonedWallClockToUtc(year, month, date, 9, 0, zone).getTime()
}

interface Reminder {
  conversationId: ConversationId
  ticketId?: TicketId
  day: string
  zone: string
  revision: number
}

async function currentDate(tx: Transaction, reminder: Reminder, rule: Rule) {
  const { conversationId, ticketId } = reminder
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
  if (!(await activeDate(tx, rule))) return
  const { key, typeId } = rule
  if (typeId) {
    if (!ticket || ticket.id !== ticketId || ticket.ticketTypeId !== typeId) return
    const value = ticket.customAttributes[key]
    if (attributeDay(value) !== reminder.day) return
    // Form answers are bare strings. Only a change to this answer counts
    // as setting it inside the window. Ticket updates also include replies.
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
    return { ticketId, at: (edit?.at ?? ticket.createdAt).getTime(), automated: edit?.automated }
  }
  const pending = ticket && (await pendingPairValue(tx, conversationId, key))
  const read = readAttributeValue(pending ?? chat.customAttributes[key])
  if (!read || attributeDay(read.v) !== reminder.day) return
  return {
    ticketId: ticket?.id,
    at: read.at ? Date.parse(read.at) : chat.createdAt.getTime(),
    automated: read.src === 'workflow',
  }
}

// Called inside the start transaction, after locking the workflow and conversation.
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
  const target = nine(dateTarget('on', rule.offset, day)!, zone)
  const lateWrite = current.at > target
  if (lateWrite && (rule.offset >= 0 || day < workspaceDay(zone, now))) return false
  const due = lateWrite ? current.at : target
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
          transition('conversation', conversationId),
          current.ticketId ? transition('ticket', current.ticketId) : undefined
        ),
        gt(events.occurredAt, new Date(due)),
        sql`${events.payload}->>'previousStatus' = 'closed'`
      )
    )
    .limit(1)
  if (reopened) return false

  const key = `workflow:date:${workflow.id}:${conversationId}`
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
