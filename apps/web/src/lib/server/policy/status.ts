/**
 * Status component view authorization — Layer 2 of the visibility model
 * (Status Product Spec §4): per-component audience narrowing via
 * `statusComponents.segmentIds` ([] = everyone who passed the page-level
 * gate in `domains/status/status.audience.ts`).
 *
 * A status page has exactly one viewer action (view/subscribe), so unlike
 * `policy/boards.ts` this returns a plain boolean rather than a `Decision` —
 * there's no per-action matrix to disambiguate (Status Product Spec §4).
 * Still paired per `policy/types.ts`'s convention: pair every canX() with a
 * matching xFilter() so row checks and list queries can't drift.
 */
import type { SQL } from 'drizzle-orm'
import { and, isNull, ne, sql, statusComponents } from '@/lib/server/db'
import { segmentGateAllows, segmentGateFilter } from './segment-gate'
import type { Actor } from './types'

/** Single-row status component view authorization. */
export function canViewStatusComponent(actor: Actor, component: { segmentIds: string[] }): boolean {
  return segmentGateAllows(actor, component.segmentIds)
}

/**
 * SQL predicate for status component list queries. Row-by-row truthiness
 * must match `canViewStatusComponent` exactly (both delegate to the shared
 * segment-gate primitive).
 */
export function statusComponentViewFilter(actor: Actor): SQL {
  return segmentGateFilter(actor, statusComponents.segmentIds)
}

export type ComponentReadAudience = 'public' | 'team'

/**
 * The one read path for status components. Every query that reads
 * `status_components` puts this filter in its WHERE clause, so which
 * components a read sees is decided here and nowhere else
 * (`domains/status/__tests__/status-component-read-path.test.ts` fails on a
 * read without it).
 *
 * - `public`: reads that decide what a status page shows or announces to
 *   visitors and subscribers, and what counts toward the plan's public line
 *   cap: live components that are not hidden.
 * - `team`: reads for the team, the API and writes: every live component,
 *   including hidden ones the public page does not show.
 *
 * `includeDeleted` is for reads that keep deleted components on purpose
 * (incident history, existence checks, row locks), so they still pass
 * through here. A public read leaves hidden components out even then.
 *
 * Built from column references, not raw SQL, so the relational query builder
 * can rewrite them onto its own alias.
 */
export function componentReadFilter(
  audience: ComponentReadAudience,
  options: { includeDeleted?: boolean } = {}
): SQL {
  const notHidden = ne(statusComponents.visibility, 'hidden')
  if (options.includeDeleted) return audience === 'public' ? notHidden : sql`true`
  if (audience === 'public') return and(isNull(statusComponents.deletedAt), notHidden)!
  return isNull(statusComponents.deletedAt)
}

/**
 * The name visitors and subscribers read: the component's Name on status page,
 * or its Friendly name when that is blank. The SQL twin of `publicNameOf`
 * (domains/status/status.monitor-draft.ts); every public read of a component's
 * name selects this, never `statusComponents.name`. For core `select` queries.
 */
export function componentPublicName(): SQL<string> {
  return sql<string>`coalesce(nullif(btrim(${statusComponents.publicName}), ''), ${statusComponents.name})`
}
