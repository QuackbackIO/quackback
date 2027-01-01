import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { ConversationTagId } from '@quackback/ids'
import type { ConversationAttributeFilterParam } from '@/lib/shared/conversation/views'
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
} from '@/lib/shared/conversation/date-rules'
import { workspaceDay } from '@/lib/shared/office-hours'
import { ATTRIBUTE_SOURCES } from '@/lib/shared/conversation/attribute-values'

export interface ViewFilters {
  /** Both branches of a merged list use the same workspace day. */
  today?: string
  /** Any selected live label matches. */
  tagIds?: ConversationTagId[]
  source?: string
  waitingOnly?: boolean
  /** All predicates apply to the attributes shown on the row. */
  attributeFilters?: ConversationAttributeFilterParam[]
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

/** The jsonb value at `custom_attributes -> key`, envelope-unwrapped. */
function attributeValueExpr(column: SQLWrapper, key: string) {
  return sql`(CASE
    WHEN jsonb_typeof(${column} -> ${key}) = 'object'
         AND (${column} -> ${key}) ? 'v'
    THEN ${column} -> ${key} -> 'v'
    ELSE ${column} -> ${key}
  END)`
}

/** True when the effective value counts as set. Mirrors
 *  `attributeHasValue`: not null/undefined, not '', not []. */
function attributeIsSetExpr(v: SQL) {
  return sql`(${v} IS NOT NULL AND ${v} <> 'null'::jsonb AND ${v} <> '""'::jsonb AND ${v} <> '[]'::jsonb)`
}

export async function viewToday({ attributeFilters, today }: ViewFilters) {
  if (
    today ||
    !attributeFilters?.some((f) => isDateOperator(f.operator) && typeof f.value === 'number')
  )
    return today
  return workspaceDay((await getOfficeHoursSchedule()).timezone, new Date())
}

export function attributeFilterCondition(
  column: SQLWrapper,
  { key, operator, value }: ConversationAttributeFilterParam,
  today?: string
) {
  // Ignore incomplete rules. For complete rules, read the stored value
  // even after a definition has been archived.
  const v = attributeValueExpr(column, key)
  if (isDateOperator(operator)) {
    const target = dateTarget(operator, value, today)
    if (!target) return sql`false`
    // Bare dates were written before the provenance envelope existed. On a
    // ticket, a key of its own form is the customer's answer instead.
    const raw = sql`(${column} -> ${key})`
    const sources = sql.join(
      ATTRIBUTE_SOURCES.map((src) => sql`${src}`),
      sql`, `
    )
    const bare =
      column === conversations.customAttributes
        ? sql`true`
        : sql`NOT EXISTS (SELECT 1 FROM ${ticketTypes} WHERE ${ticketTypes.id} = ${tickets.ticketTypeId}
            AND ${ticketTypes.fields} @> ${JSON.stringify([{ key }])}::jsonb)`
    const day = sql`substring(CASE WHEN ${raw} ->> 'src' IN (${sources})
      THEN ${raw} ->> 'v' WHEN ${bare} THEN ${raw} #>> '{}' END from ${ATTRIBUTE_DAY_PATTERN.source})`
    const dateField = sql`EXISTS (SELECT 1 FROM ${conversationAttributeDefinitions}
      WHERE key = ${key} AND field_type = 'date')`
    switch (operator) {
      case 'before':
        return and(dateField, sql`${day} < ${target}`)
      case 'after':
        return and(dateField, sql`${day} > ${target}`)
      case 'on':
        return and(dateField, sql`${day} = ${target}`)
      case 'in_next_days':
        return and(dateField, sql`${day} >= ${today} AND ${day} < ${target}`)
    }
  }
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
      const matches = sql`(${text} IS NOT NULL AND ${text} ILIKE ${'%' + value + '%'})`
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
