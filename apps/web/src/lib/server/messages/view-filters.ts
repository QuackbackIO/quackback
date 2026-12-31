import type { FieldOrder } from './field-sort'
import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { ConversationTagId } from '@quackback/ids'
import {
  coerceTicketTypeId,
  liveTicketFields,
  ticketOptionName,
  type TicketFormField,
} from '@/lib/shared/tickets'
import type {
  ConversationAttributeFilterParam,
  TicketFieldFilter,
} from '@/lib/shared/conversation/views'
import {
  and,
  conversations,
  conversationAttributeDefinitions,
  conversationTagAssignments,
  conversationTags,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  tickets,
  ticketTypes,
} from '@/lib/server/db'
import { getOfficeHoursSchedule } from '@/lib/server/domains/settings/settings.office-hours'
import {
  ATTRIBUTE_DAY_PATTERN,
  dateTarget,
  isDateOperator,
  type DateOperator,
} from '@/lib/shared/conversation/date-rules'
import { escapeLike } from '@/lib/server/db/like'
import { MOMENT_PATTERN } from '@/lib/shared/moment'
import { dayStart, workspaceDay } from '@/lib/shared/office-hours'
import { ATTRIBUTE_SOURCES } from '@/lib/shared/conversation/attribute-values'

/** Today, in the office hours time zone that every day rule counts in. */
export interface ViewDay {
  day: string
  zone: string
}

export interface ViewFilters {
  fieldSort?: string
  fieldOrder?: FieldOrder
  fieldCursor?: string
  /** Both branches of a merged list use the same workspace day. */
  today?: ViewDay
  /** Any selected live label matches. */
  tagIds?: ConversationTagId[]
  source?: string
  waitingOnly?: boolean
  /** All predicates apply to the attributes shown on the row. */
  attributeFilters?: ConversationAttributeFilterParam[]
  ticketFieldFilters?: TicketFieldFilter[]
  /** Resolved once for both branches of the unified list. */
  ticketFieldCondition?: SQL
}

/** Rules that always read the conversation, even when listing a linked ticket. */
export function conversationViewCondition(filter: ViewFilters) {
  return and(
    filter.source ? eq(conversations.source, filter.source) : undefined,
    filter.waitingOnly ? isNotNull(conversations.waitingSince) : undefined,
    filter.tagIds && filter.tagIds.length > 0
      ? inArray(
          conversations.id,
          db
            .selectDistinct({ id: conversationTagAssignments.conversationId })
            .from(conversationTagAssignments)
            .innerJoin(
              conversationTags,
              eq(conversationTagAssignments.conversationTagId, conversationTags.id)
            )
            .where(
              and(
                inArray(conversationTagAssignments.conversationTagId, filter.tagIds),
                isNull(conversationTags.deletedAt)
              )
            )
        )
      : undefined
  )
}

// A bare value on a ticket belongs to its form if the type defines the key.
function bareWorkspaceValue(column: SQLWrapper, key: string) {
  return column !== tickets.customAttributes
    ? sql`true`
    : sql`NOT EXISTS (SELECT 1 FROM ${ticketTypes} WHERE ${ticketTypes.id} = ${tickets.ticketTypeId}
            AND ${ticketTypes.fields} @> ${JSON.stringify([{ key }])}::jsonb)`
}

/** The jsonb value at `custom_attributes -> key`, envelope-unwrapped. */
function attributeValueExpr(column: SQLWrapper, key: string) {
  return sql`(CASE
    WHEN jsonb_typeof(${column} -> ${key}) = 'object'
         AND (${column} -> ${key}) ? 'v'
    THEN ${column} -> ${key} -> 'v'
    WHEN ${bareWorkspaceValue(column, key)} THEN ${column} -> ${key}
  END)`
}

/** True when the effective value counts as set. Mirrors
 *  `attributeHasValue`: not null/undefined, not '', not []. */
function attributeIsSetExpr(v: SQL) {
  return sql`(${v} IS NOT NULL AND ${v} <> 'null'::jsonb AND ${v} <> '""'::jsonb AND ${v} <> '[]'::jsonb)`
}

export async function viewToday({
  attributeFilters,
  ticketFieldFilters,
  today,
}: ViewFilters): Promise<ViewDay | undefined> {
  if (
    today ||
    ![...(attributeFilters ?? []), ...(ticketFieldFilters ?? [])].some((f) =>
      isDateOperator(f.operator)
    )
  )
    return today
  const zone = (await getOfficeHoursSchedule()).timezone
  return { day: workspaceDay(zone, new Date()), zone }
}

/** An archived attribute matches nothing, so a view that uses it is empty
 *  rather than wider. A key with no definition still reads the stored value. */
export function attributeFilterCondition(
  column: SQLWrapper,
  filter: ConversationAttributeFilterParam,
  today?: ViewDay
) {
  return and(
    sql`NOT EXISTS (SELECT 1 FROM ${conversationAttributeDefinitions}
      WHERE key = ${filter.key} AND archived_at IS NOT NULL)`,
    attributeRule(column, filter, today)
  )
}

function attributeRule(
  column: SQLWrapper,
  { key, operator, value }: ConversationAttributeFilterParam,
  today?: ViewDay
) {
  // Ignore incomplete rules.
  const v = attributeValueExpr(column, key)
  if (isDateOperator(operator)) {
    const target = dateTarget(operator, value, today?.day)
    if (!target || !today) return sql`false`
    // Bare dates were written before the provenance envelope existed. On a
    // ticket, a key of its own form is the customer's answer instead.
    const raw = sql`(${column} -> ${key})`
    const sources = sql.join(
      ATTRIBUTE_SOURCES.map((src) => sql`${src}`),
      sql`, `
    )
    const text = sql`(CASE WHEN ${raw} ->> 'src' IN (${sources})
      THEN ${raw} ->> 'v' WHEN ${bareWorkspaceValue(column, key)} THEN ${raw} #>> '{}' END)`
    return sql`CASE (SELECT field_type FROM ${conversationAttributeDefinitions} WHERE key = ${key})
      WHEN 'date' THEN ${dateCondition(text, operator, target, today)}
      WHEN 'date_time' THEN ${momentCondition(text, operator, target, today)}
      ELSE false END`
  }
  return valueCondition(v, { operator, value })
}

function dateCondition(text: SQL, operator: DateOperator, target: string, today: ViewDay) {
  const day = sql`substring(${text} from ${ATTRIBUTE_DAY_PATTERN.source})`
  switch (operator) {
    case 'before':
      return sql`${day} < ${target}`
    case 'after':
      return sql`${day} > ${target}`
    case 'on':
      return sql`${day} = ${target}`
    case 'in_next_days':
      return sql`${day} >= ${today.day} AND ${day} < ${target}`
  }
}

/** A day is every moment from its start to the start of the next one. */
function momentCondition(text: SQL, operator: DateOperator, target: string, today: ViewDay) {
  const at = sql`substring(${text} from ${MOMENT_PATTERN})`
  const start = dayStart(target, today.zone)
  const end = dayStart(target, today.zone, 1)
  switch (operator) {
    case 'before':
      return sql`${at} < ${start}`
    case 'after':
      return sql`${at} >= ${end}`
    case 'on':
      return sql`${at} >= ${start} AND ${at} < ${end}`
    case 'in_next_days':
      return sql`${at} >= ${dayStart(today.day, today.zone)} AND ${at} < ${start}`
  }
}

function valueCondition(
  v: SQL,
  { operator, value }: Pick<ConversationAttributeFilterParam, 'operator' | 'value'>
) {
  switch (operator) {
    case 'is_set':
      return attributeIsSetExpr(v)
    case 'is_empty':
      return sql`NOT ${attributeIsSetExpr(v)}`
    case 'eq':
      if (value === undefined) return undefined
      return sql`${v} = ${JSON.stringify(value)}::jsonb`
    case 'neq':
      if (value === undefined) return undefined
      return sql`(${v} IS DISTINCT FROM ${JSON.stringify(value)}::jsonb)`
    case 'contains':
    case 'not_contains': {
      if (typeof value !== 'string' || value === '') return undefined
      // Guard the NULL case explicitly (unset attribute): `NOT (NULL ILIKE …)`
      // is SQL NULL (excluded either way), but the workflow evaluator treats
      // an unset value as "doesn't contain" so not_contains must still
      // match it. text IS NOT NULL AND … / its negation keeps both arms
      // consistent with `applyOp`'s contains/not_contains in
      // condition.evaluator.ts.
      const text = sql`(${v} #>> '{}')`
      const matches = sql`(${text} IS NOT NULL AND ${text} ILIKE ${`%${escapeLike(value)}%`})`
      return operator === 'contains' ? matches : sql`NOT (${matches})`
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof value !== 'number') return undefined
      const cast = sql`CASE WHEN jsonb_typeof(${v}) = 'number' THEN (${v} #>> '{}')::numeric END`
      switch (operator) {
        case 'gt':
          return sql`${cast} > ${value}`
        case 'gte':
          return sql`${cast} >= ${value}`
        case 'lt':
          return sql`${cast} < ${value}`
        case 'lte':
          return sql`${cast} <= ${value}`
      }
      break
    }
    case 'includes_any':
    case 'excludes_all': {
      const values = Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === 'string')
        : []
      if (values.length === 0) return undefined
      // jsonb_array_elements_text unnests the stored option-id array so a
      // plain IN-list (parameter-bound, same idiom as company_attr's 'in'
      // operator in segment.evaluation.ts) can match against it.
      const placeholders = sql.join(
        values.map((val) => sql`${val}`),
        sql`, `
      )
      // Missing values contain no options. A different stored type matches
      // neither operator, even when a ticket form uses the same key.
      const anyMatch = sql`CASE COALESCE(jsonb_typeof(${v}), 'null')
        WHEN 'array' THEN EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(${v}) elem WHERE elem IN (${placeholders})
        )
        WHEN 'null' THEN false
      END`
      return operator === 'includes_any' ? anyMatch : sql`NOT (${anyMatch})`
    }
    default:
      return sql`false`
  }
}

/** All rules must describe the same live type. Resolve its fields before
 * building either branch, never once per ticket. */
export async function resolveTicketFieldCondition(
  { ticketFieldCondition, ticketFieldFilters: filters }: ViewFilters,
  today?: ViewDay
) {
  if (ticketFieldCondition || !filters?.length) return ticketFieldCondition
  const id = coerceTicketTypeId(filters[0]?.ticketTypeId)
  if (!id || filters.some((f) => f.ticketTypeId !== id)) return sql`false`
  const [type] = await db
    .select({ fields: ticketTypes.fields })
    .from(ticketTypes)
    .where(and(eq(ticketTypes.id, id), isNull(ticketTypes.deletedAt)))
  if (!type) return sql`false`
  return and(
    eq(tickets.ticketTypeId, id),
    ...filters.map((filter) => {
      const field = liveTicketFields(type.fields).find((f) => f.key === filter.key)
      return (field && answerCondition(field, filter, today)) ?? sql`false`
    })
  )
}

function answerCondition(
  field: TicketFormField,
  { key, operator, value }: TicketFieldFilter,
  today?: ViewDay
) {
  const raw = sql`(${tickets.customAttributes} -> ${key})`
  const timed =
    field.type === 'date' ? dateCondition : field.type === 'date_time' ? momentCondition : undefined
  const expected =
    field.type === 'checkbox' ? 'boolean' : field.type === 'number' ? 'number' : 'string'
  const answer = sql`(CASE WHEN jsonb_typeof(${raw}) = ${expected} THEN ${raw} END)`
  if (operator === 'is_set' || operator === 'is_empty')
    return valueCondition(answer, { operator, value })
  if (isDateOperator(operator)) {
    const target = dateTarget(operator, value, today?.day)
    if (!timed || !target || !today) return
    return timed(sql`(${answer} #>> '{}')`, operator, target, today)
  }
  if (typeof value !== expected || timed) return
  if (operator === 'contains' || operator === 'not_contains') {
    if (field.type !== 'text' && field.type !== 'long_text') return
  } else if (
    operator !== 'eq' &&
    operator !== 'neq' &&
    (field.type !== 'number' || !['gt', 'gte', 'lt', 'lte'].includes(operator))
  )
    return
  if (field.type === 'select' && typeof value === 'string') {
    const name = ticketOptionName(field, value)
    const names = [
      name,
      ...Object.keys(field.optionAliases ?? {}).filter(
        (alias) => ticketOptionName(field, alias) === name
      ),
    ]
    const matches = sql`COALESCE(${JSON.stringify(names)}::jsonb ? (${answer} #>> '{}'),false)`
    return operator === 'eq' ? matches : sql`NOT ${matches}`
  }
  return valueCondition(answer, { operator, value })
}
