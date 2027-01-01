import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { ConversationTagId } from '@quackback/ids'
import type { ConversationAttributeFilterParam } from '@/lib/shared/conversation/views'
import {
  and,
  conversations,
  conversationTagAssignments,
  conversationTags,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from '@/lib/server/db'

export interface ViewFilters {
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

export function attributeFilterCondition(
  column: SQLWrapper,
  { key, operator, value }: ConversationAttributeFilterParam
) {
  // Ignore incomplete rules. For complete rules, read the stored value
  // even after a definition has been archived.
  const v = attributeValueExpr(column, key)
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
