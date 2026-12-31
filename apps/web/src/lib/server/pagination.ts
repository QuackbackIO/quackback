import { ValidationError } from '@/lib/shared/errors'

/** Clients appending pages across separate invocations can request a
 * failure when the previous page disappears. Other readers may restart. */
export interface CursorPolicy {
  strictCursor?: boolean
}

export function checkCursorAnchor(found: unknown, policy: CursorPolicy) {
  if (!found && policy.strictCursor) {
    throw new ValidationError(
      'INVALID_CURSOR',
      'The cursor is no longer available. Restart the list.'
    )
  }
}

/** Seek by (created_at, id), preserving PostgreSQL microseconds when an
 * entire batch shares a timestamp. Decode only ids validated by the route. */
export async function earlierRows(
  table: import('drizzle-orm/pg-core').AnyPgTable & {
    id: import('drizzle-orm/pg-core').AnyPgColumn
    createdAt: import('drizzle-orm/pg-core').AnyPgColumn
  },
  cursor: string | undefined,
  policy: CursorPolicy = { strictCursor: true }
) {
  if (cursor === undefined) return undefined
  const { db, sql, eq } = await import('@/lib/server/db')
  const [anchor] = await db
    .select({ at: sql<string>`${table.createdAt}::text` })
    .from(table)
    .where(eq(table.id, cursor))
    .limit(1)
  checkCursorAnchor(anchor, policy)
  if (!anchor) return undefined
  return sql`(${table.createdAt},${table.id}) < (${anchor.at}::timestamptz,${sql.param(cursor, table.id)})`
}
