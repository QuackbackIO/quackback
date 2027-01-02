import { isValidTypeId, toUuid, type TicketTypeId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import type { ViewDay } from './view-filters'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  db,
  eq,
  isNull,
  sql,
  tickets,
  ticketTypes,
} from '@/lib/server/db'
import { getOfficeHoursSchedule } from '@/lib/server/domains/settings/settings.office-hours'
import { ATTRIBUTE_SOURCES } from '@/lib/shared/conversation/attribute-values'
import { ATTRIBUTE_DAY_PATTERN } from '@/lib/shared/conversation/date-rules'
import { MOMENT_PATTERN } from '@/lib/shared/moment'
import { workspaceDay } from '@/lib/shared/office-hours'
import { parseFieldSort, type SortField } from '@/lib/shared/conversation/field-sort'
import { ticketOptionName } from '@/lib/shared/tickets'

type Key = string | number | boolean | null
export interface FieldOrder {
  sort: string
  key: string
  descending: boolean
  label: string
  type: SortField['type']
  ticketTypeId?: TicketTypeId
  labels: string[]
  ranks: Record<string, number>
  now?: string
}

export interface FieldPage {
  sortFields?: Record<string, SortField>
  fieldKeys?: Record<string, Key>
  movedIds?: string[]
}

export async function resolveFieldOrder(
  sort?: string,
  today?: ViewDay
): Promise<FieldOrder | undefined> {
  const parsed = parseFieldSort(sort)
  if (!sort || !parsed) return
  const { key, direction } = parsed
  const base = { sort, key, descending: direction === 'desc' }
  // What a value must be before to be overdue: this day, or this moment.
  const now = async (type: SortField['type']) =>
    type === 'date'
      ? (today?.day ?? workspaceDay((await getOfficeHoursSchedule()).timezone, new Date()))
      : type === 'date_time'
        ? new Date().toISOString()
        : undefined
  if (parsed.ticketTypeId) {
    const ticketTypeId = parsed.ticketTypeId as TicketTypeId
    const [type] = await db
      .select({ fields: ticketTypes.fields })
      .from(ticketTypes)
      .where(and(eq(ticketTypes.id, ticketTypeId), isNull(ticketTypes.deletedAt)))
    const field = type?.fields.find((f) => f.key === key)
    if (!field || field.archivedAt) return
    const labels = field.options ?? []
    const names = [...labels, ...Object.keys(field.optionAliases ?? {})]
    const ranks = Object.fromEntries(
      names
        .map((name) => [name, labels.indexOf(ticketOptionName(field, name))])
        .filter(([, rank]) => rank !== -1)
    )
    return {
      ...base,
      ticketTypeId,
      label: field.label,
      type: field.type,
      labels,
      ranks,
      now: await now(field.type),
    }
  }
  const [def] = await db
    .select()
    .from(conversationAttributeDefinitions)
    .where(
      and(
        eq(conversationAttributeDefinitions.key, key),
        isNull(conversationAttributeDefinitions.archivedAt)
      )
    )
  if (!def || def.fieldType === 'multi_select') return
  const options = def.options ?? []
  return {
    ...base,
    label: def.label,
    type: def.fieldType,
    labels: options.map((o) => o.label),
    ranks: Object.fromEntries(options.map((o, i) => [o.id, i])),
    now: await now(def.fieldType),
  }
}

function fieldValue(order: FieldOrder, conversation: boolean) {
  const { key, ticketTypeId } = order
  if (ticketTypeId)
    return sql`(case when ${eq(tickets.ticketTypeId, ticketTypeId)} then ${tickets.customAttributes} -> ${key} end)`
  const column = conversation ? conversations.customAttributes : tickets.customAttributes
  const raw = sql`(${column} -> ${key})`
  const sources = sql.join(
    ATTRIBUTE_SOURCES.map((s) => sql`${s}`),
    sql`, `
  )
  // A bare ticket answer that collides with a workspace key belongs to the form.
  const bare = conversation
    ? sql`true`
    : sql`(${tickets.ticketTypeId} is null or ${tickets.ticketTypeId} not in (
    select id from ${ticketTypes} where fields @> ${JSON.stringify([{ key }])}::jsonb))`
  return sql`(case when ${raw} is null then null
    when ${raw} ->> 'src' in (${sources}) then ${raw} -> 'v'
    when ${bare} then ${raw} end)`
}

function fieldKey(order: FieldOrder, value: SQL) {
  const text = sql`(${value} #>> '{}')`
  switch (order.type) {
    case 'date':
      return sql`substring(${text} from ${ATTRIBUTE_DAY_PATTERN.source})`
    case 'date_time':
      return sql`substring(${text} from ${MOMENT_PATTERN})`
    case 'number':
      return sql`case when jsonb_typeof(${value})='number' then ${text}::numeric end`.mapWith(
        Number
      )
    case 'checkbox':
      return sql`case ${value} when 'true'::jsonb then true when 'false'::jsonb then false end`
    case 'select':
      return sql`case when jsonb_typeof(${value})='string' then (${JSON.stringify(order.ranks)}::jsonb ->> ${text})::int end`
    default:
      // The cursor carries this key, so keep it short. The id settles longer ties.
      return sql`(case when jsonb_typeof(${value})='string' then left(lower(nullif(${text},'')),200) end) collate "C"`
  }
}

interface FieldCursor {
  sort: string
  ids: string[]
  key: Key
}

export function readFieldCursor(cursor: string | undefined, sort: string): FieldCursor | undefined {
  if (!cursor) return
  try {
    const { ids, key, sort: saved } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      saved === sort &&
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 1000 &&
      ids.every(
        (id) =>
          typeof id === 'string' &&
          (isValidTypeId(id, 'ticket') || isValidTypeId(id, 'conversation'))
      ) &&
      (key === null ||
        typeof key === 'boolean' ||
        (typeof key === 'number' && Number.isFinite(key)) ||
        (typeof key === 'string' && !key.includes('\0')))
    )
      return { ids, key, sort }
  } catch {
    return
  }
}

export function fieldCursor(
  order: FieldOrder,
  page: string[],
  keys: Record<string, Key>,
  moved: string[] = []
) {
  const ids = [...moved, ...page]
  const key = keys[page[page.length - 1]]
  return Buffer.from(JSON.stringify({ sort: order.sort, ids, key })).toString('base64url')
}

// The two branches share one frozen position. Equal keys put conversations
// before tickets, then use the row id in the same direction as the key.
function afterField(order: FieldOrder, key: SQL, conversation: boolean, last?: FieldCursor) {
  if (!last) return
  const anchor = last.ids[last.ids.length - 1]
  const id = conversation ? conversations.id : tickets.id
  const sameKind = isValidTypeId(anchor, conversation ? 'conversation' : 'ticket')
  const op = order.descending ? sql`<` : sql`>`
  const tie = sameKind
    ? sql`${id} ${op} ${toUuid(anchor)}::uuid`
    : conversation
      ? sql`false`
      : sql`true`
  if (last.key === null) return sql`${key} is null and ${tie}`
  const expected =
    order.type === 'number' || order.type === 'select'
      ? 'number'
      : order.type === 'checkbox'
        ? 'boolean'
        : 'string'
  if (typeof last.key !== expected) return
  if (
    order.type === 'select' &&
    (!Number.isInteger(last.key) || Number(last.key) < 0 || Number(last.key) >= order.labels.length)
  )
    return
  const after = sameKind
    ? sql`(${key},${id}) ${op} (${last.key},${toUuid(anchor)}::uuid)`
    : sql`${key} ${conversation ? op : order.descending ? sql`<=` : sql`>=`} ${last.key}`
  return sql`coalesce(${after},true)`
}

// Bring any previous-page rows that moved past the frozen key to the front.
// Remove them before applying the limit and carry only those exceptions forward.
export function fieldWindow<T>(
  rows: T[],
  previous: string[] | undefined,
  idOf: (row: T) => string
) {
  if (!previous?.length) return { rows, movedIds: [] }
  const seen = new Set(previous)
  const movedIds: string[] = []
  const remaining = rows.filter((row) => {
    const id = idOf(row)
    if (!seen.has(id)) return true
    movedIds.push(id)
    return false
  })
  return { rows: remaining, movedIds }
}

export function fieldOrdering(order: FieldOrder, conversation: boolean, cursor?: string) {
  const last = readFieldCursor(cursor, order.sort)
  const previous =
    last?.ids.filter((id) => isValidTypeId(id, conversation ? 'conversation' : 'ticket')) ?? []
  const value = fieldValue(order, conversation)
  const key = fieldKey(order, value)
  const id = conversation ? conversations.id : tickets.id
  const direction = order.descending ? sql`desc` : sql`asc`
  return {
    select: {
      fieldKey: key.as('field_key'),
      fieldText:
        order.type === 'text' || order.type === 'long_text'
          ? sql<string>`${value} #>> '{}'`
          : sql`null`,
    },
    previous,
    after: afterField(order, key, conversation, last),
    orderBy: [
      ...(previous.length
        ? [sql`(${id} = any(${sql.param(previous.map((id) => toUuid(id)))}::uuid[])) desc`]
        : []),
      sql`field_key ${direction} nulls last`,
      sql`${id} ${direction}`,
    ],
  }
}

export function fieldPage<T extends { fieldKey?: unknown; fieldText?: unknown }>(
  order: FieldOrder,
  rows: T[],
  idOf: (row: T) => string
): FieldPage {
  const sortFields: Record<string, SortField> = {}
  const fieldKeys: Record<string, Key> = {}
  for (const row of rows) {
    const id = idOf(row)
    const key = row.fieldKey as Key
    fieldKeys[id] = key
    if (key == null) continue
    const { label, type } = order
    const value =
      type === 'select'
        ? order.labels[Number(key)]
        : typeof row.fieldText === 'string'
          ? row.fieldText
          : key
    sortFields[id] = {
      label,
      type,
      value,
      ...(order.now && { overdue: String(value) < order.now }),
    }
  }
  return { sortFields, fieldKeys }
}

export function compareFieldKeys(a: Key, b: Key, order: FieldOrder) {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  // Match the SQL C collation even outside the BMP.
  const cmp =
    typeof a === 'string' && typeof b === 'string'
      ? Buffer.compare(Buffer.from(a), Buffer.from(b))
      : Number(a) - Number(b)
  return order.descending ? -cmp : cmp
}
