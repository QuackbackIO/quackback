/**
 * Count conversations by their visible attribute values. Access to aggregate
 * analytics alone does not entitle a teammate to see free-text answers.
 */
import {
  and,
  db,
  eq,
  gte,
  lt,
  isNull,
  sql,
  conversations,
  conversationAttributeDefinitions,
} from '@/lib/server/db'
import { conversationFilter } from '@/lib/server/policy/conversations'
import type { Actor } from '@/lib/server/policy/types'
import { notTestConversation } from '@/lib/server/test-data'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'

export interface AttributeValueBreakdownCount {
  /** The stored value's string form — an option id for select/multi_select,
   *  the stringified value for text/number/checkbox/date. */
  value: string
  count: number
}

export interface AttributeBreakdown {
  /** Conversations created in the window with no value at all for this key
   *  (key absent, or an explicit null/''/[] — mirrors `attributeHasValue`). */
  unset: number
  /** Per-value counts, most-frequent first (ties broken alphabetically). A
   *  multi_select conversation contributes to every one of its selected
   *  values — this is "how many conversations touched this value", not a
   *  partition, so the counts across `values` need not sum to the window's
   *  total conversation count. */
  values: AttributeValueBreakdownCount[]
}

// Twice the maximum number of options on a definition. A text or number
// attribute can have a different value on every single conversation.
const MAX_VALUES = 200

export async function attributeValueBreakdown(
  key: string,
  from: Date,
  to: Date,
  actor: Actor
): Promise<AttributeBreakdown> {
  const definition = await db.query.conversationAttributeDefinitions.findFirst({
    columns: { id: true },
    where: and(
      eq(conversationAttributeDefinitions.key, key),
      isNull(conversationAttributeDefinitions.archivedAt)
    ),
  })
  if (!definition)
    throw new NotFoundError('ATTRIBUTE_NOT_FOUND', 'Conversation attribute not found')

  // Read the current envelope and legacy bare values. Unnest each selection
  // once per conversation. A left join retains one unset row even when the
  // value is missing, an empty list or contains no usable scalar.
  const field = sql`${conversations.customAttributes} -> ${key}::text`
  const rows = await db.execute<{ value: string | null; count: number }>(sql`
    WITH visible AS (
      SELECT CASE WHEN jsonb_typeof(${field}) = 'object' THEN ${field} -> 'v' ELSE ${field} END AS stored
      FROM ${conversations}
      WHERE ${gte(conversations.createdAt, from)}
        AND ${lt(conversations.createdAt, to)}
        AND ${conversationFilter(actor)}
        AND ${notTestConversation(conversations.id)}
    )
    SELECT picked.value, count(*)::int AS count
    FROM visible
    LEFT JOIN LATERAL (
      SELECT DISTINCT element #>> '{}' AS value
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(stored) = 'array' THEN stored ELSE jsonb_build_array(stored) END
      ) AS choices(element)
      WHERE jsonb_typeof(element) IN ('string', 'number', 'boolean') AND element <> '""'::jsonb
    ) AS picked ON true
    GROUP BY picked.value
    LIMIT ${MAX_VALUES + 2}
  `)

  // Reserve one row for unset and one for overflow. Never report an
  // incomplete list of counts as if it were the full distribution.
  let unset = 0
  const values: AttributeValueBreakdownCount[] = []
  for (const { value, count } of rows) {
    if (value === null) unset = count
    else values.push({ value, count })
  }
  if (values.length > MAX_VALUES)
    throw new ValidationError(
      'VALIDATION_ERROR',
      `This report has more than ${MAX_VALUES} distinct values. Choose a shorter date range or another attribute.`,
      { reason: 'ATTRIBUTE_VALUE_LIMIT', limit: MAX_VALUES }
    )

  values.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  return { unset, values }
}
