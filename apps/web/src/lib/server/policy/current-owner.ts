/**
 * Who owns a conversation or ticket right now.
 *
 * Removing a teammate only changes their role, so their name stays stored on
 * the items they owned, and reports and history still show it. For current
 * work those items read as having no owner (`isRemovedTeammate`,
 * shared/roles.ts): they list under Unassigned, routing can take them, and
 * alerts go to the team. Re-adding the teammate gives the items back to them,
 * because nothing was cleared. Any other stored owner, including an API key
 * or the AI agent, is read as it is.
 *
 * These helpers are the SQL and batch forms of that rule. Readers of current
 * work use them; history and analytics keep reading the stored column.
 */
import { and, eq, inArray, notInArray, sql, type SQL } from 'drizzle-orm'
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core'
import type { PrincipalId } from '@quackback/ids'
import { db, principal } from '@/lib/server/db'

/**
 * True when `owner` names a removed teammate. The inner table's columns are
 * written raw so Drizzle never rewrites them onto the outer query's alias.
 */
export function ownerIsRemovedTeammateSql(owner: AnyPgColumn): SQL {
  return sql`exists (select 1 from "principal" "removed_owner" where "removed_owner"."id" = ${owner} and "removed_owner"."type" in ('user', 'support') and "removed_owner"."role" not in ('admin', 'member'))`
}

/**
 * The owner's principal row, for a query that reads the rule across many rows
 * at once (a count over the whole inbox, a sorted list). Left-join it with
 * `joinCurrentOwner(owner)` and test it with the `...Joined` helpers below:
 * one join per query, where `ownerIsRemovedTeammateSql` is a lookup per row.
 * Each call builds the same alias, so importing this module never touches
 * the schema and no state is kept.
 */
export function currentOwnerPrincipal() {
  return alias(principal, 'current_owner')
}

/** The join condition for `currentOwnerPrincipal` on an owner column. */
export function joinCurrentOwner(owner: AnyPgColumn): SQL {
  return eq(currentOwnerPrincipal().id, owner)
}

/** `ownerIsRemovedTeammateSql` for a query that left-joined `currentOwnerPrincipal`. */
export function ownerIsRemovedTeammateJoinedSql(): SQL {
  return sql`(${currentOwnerPrincipal().type} in ('user', 'support') and ${currentOwnerPrincipal().role} not in ('admin', 'member'))`
}

/** `hasNoCurrentOwnerSql` for a query that left-joined `currentOwnerPrincipal`. */
export function hasNoCurrentOwnerJoinedSql(owner: AnyPgColumn): SQL {
  return sql`(${owner} is null or ${ownerIsRemovedTeammateJoinedSql()})`
}

/** `currentOwnerSql` for a query that left-joined `currentOwnerPrincipal`. */
export function currentOwnerJoinedSql<T extends AnyPgColumn>(owner: T): SQL<T['_']['data'] | null> {
  return sql`case when ${ownerIsRemovedTeammateJoinedSql()} then null else ${owner} end`.mapWith(
    owner
  ) as SQL<T['_']['data'] | null>
}

/** True when the item has no owner for current work: none stored, or a removed teammate. */
export function hasNoCurrentOwnerSql(owner: AnyPgColumn): SQL {
  return sql`(${owner} is null or ${ownerIsRemovedTeammateSql(owner)})`
}

/** The stored owner unless it is a removed teammate, else null. Decodes like the column itself. */
export function currentOwnerSql<T extends AnyPgColumn>(owner: T): SQL<T['_']['data'] | null> {
  return sql`case when not ${ownerIsRemovedTeammateSql(owner)} then ${owner} end`.mapWith(
    owner
  ) as SQL<T['_']['data'] | null>
}

/** Which of these principals are removed teammates, in one read. */
export async function removedTeammateIds(
  ids: ReadonlyArray<PrincipalId | string | null | undefined>,
  executor: Pick<typeof db, 'select'> = db
): Promise<Set<PrincipalId>> {
  const unique = [...new Set(ids.filter((id): id is PrincipalId => !!id))]
  if (unique.length === 0) return new Set()
  const rows = await executor
    .select({ id: principal.id })
    .from(principal)
    .where(
      and(
        inArray(principal.id, unique),
        inArray(principal.type, ['user', 'support']),
        notInArray(principal.role, ['admin', 'member'])
      )
    )
    .limit(unique.length)
  return new Set(rows.map((r) => r.id))
}

/** The owner as current work reads it: the stored owner unless a removed teammate, else null. */
export async function currentOwnerOf(
  owner: PrincipalId | null | undefined,
  executor: Pick<typeof db, 'select'> = db
): Promise<PrincipalId | null> {
  if (!owner) return null
  return (await removedTeammateIds([owner], executor)).has(owner) ? null : owner
}
