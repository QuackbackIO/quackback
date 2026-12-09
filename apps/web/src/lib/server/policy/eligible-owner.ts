/**
 * Who can own a conversation or ticket right now.
 *
 * Only a current teammate is an owner (`isEligibleOwner`, shared/roles.ts).
 * Removing a teammate keeps their name on the items they owned, so reports and
 * history still show it, but for current work those items read as having no
 * owner: they list under Unassigned, routing can take them, and alerts go to
 * the team. Re-adding the teammate gives the items back to them, because
 * nothing was cleared.
 *
 * These helpers are the SQL and batch forms of that rule. Readers of current
 * work use them; history and analytics keep reading the stored column.
 */
import { and, inArray, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { PrincipalId } from '@quackback/ids'
import { db, principal } from '@/lib/server/db'

/**
 * True when `owner` names a current teammate. The inner table's columns are
 * written raw so Drizzle never rewrites them onto the outer query's alias.
 */
export function hasEligibleOwnerSql(owner: AnyPgColumn): SQL {
  return sql`exists (select 1 from "principal" "eligible_owner" where "eligible_owner"."id" = ${owner} and "eligible_owner"."type" in ('user', 'support') and "eligible_owner"."role" in ('admin', 'member'))`
}

/** True when the item has no owner for current work: none stored, or one who is no longer a teammate. */
export function hasNoEligibleOwnerSql(owner: AnyPgColumn): SQL {
  return sql`(${owner} is null or not ${hasEligibleOwnerSql(owner)})`
}

/** The stored owner when it is a current teammate, else null. Decodes like the column itself. */
export function eligibleOwnerSql<T extends AnyPgColumn>(owner: T): SQL<T['_']['data'] | null> {
  return sql`case when ${hasEligibleOwnerSql(owner)} then ${owner} end`.mapWith(owner) as SQL<
    T['_']['data'] | null
  >
}

/** Which of these principals are current teammates, in one read. */
export async function eligibleOwnerIds(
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
        inArray(principal.role, ['admin', 'member'])
      )
    )
    .limit(unique.length)
  return new Set(rows.map((r) => r.id))
}

/** The owner as current work reads it: the stored owner when eligible, else null. */
export async function eligibleOwnerOf(
  owner: PrincipalId | null | undefined,
  executor: Pick<typeof db, 'select'> = db
): Promise<PrincipalId | null> {
  if (!owner) return null
  return (await eligibleOwnerIds([owner], executor)).has(owner) ? owner : null
}
