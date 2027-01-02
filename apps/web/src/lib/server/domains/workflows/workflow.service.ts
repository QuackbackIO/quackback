/**
 * Workflow CRUD (support platform §4.6, Slice 5b). Workflows are authored under AI
 * & Automation and dispatched by the engine; this is the storage + lifecycle
 * (draft -> live -> paused) + drag order. Pure CRUD, no gate here — the fn layer
 * gates on `workflow.manage`. The dispatcher reads live workflows for a trigger
 * via listLiveWorkflowsForTrigger; the graph itself is walked by graph.ts.
 *
 * Also home to `getLiveWorkflowReferencedAttributeKeys` (AI-ATTRIBUTES-PARITY-
 * SPEC.md Phase 2): the assistant domain's cost gate for the mid-conversation
 * attribute re-check — see that function's doc.
 */
import { logger } from '@/lib/server/logger'
import { assertTemplateReady, findTemplateIssue, type TemplateIssue } from './workflow-publication'
import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import { NotFoundError, ValidationError, PreconditionFailedError } from '@/lib/shared/errors'
import {
  db,
  eq,
  and,
  isNull,
  inArray,
  asc,
  workflows,
  workflowRuns,
  sql,
  type Workflow,
} from '@/lib/server/db'
import type { Transaction, WorkflowClass, WorkflowStatus } from '@/lib/server/db'
import type { WorkflowId, PrincipalId } from '@quackback/ids'
import { positionCaseSql } from '@/lib/server/utils'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'
import type { WorkflowGraph, WorkflowNode } from '@/lib/shared/workflows/graph'
import {
  ATTRIBUTE_FIELD_PREFIX,
  type WorkflowCondition,
} from '@/lib/shared/workflows/condition.evaluator'
import {
  writeWorkflowVersion,
  workflowVersionFieldsChanged,
  pruneWorkflowVersions,
} from './workflow-versions'

export interface WorkflowInput {
  name: string
  class: WorkflowClass
  triggerType: string
  triggerSettings?: Record<string, unknown>
  graph?: WorkflowGraph
  sortOrder?: number
  createdBy?: PrincipalId | null
}

/** The graph is stored in a generic jsonb column; a WorkflowGraph is valid JSON
 *  but its typed node arrays don't structurally match the column's index type. */
const asJson = (graph: WorkflowGraph): Record<string, unknown> =>
  graph as unknown as Record<string, unknown>

export async function createWorkflow(input: WorkflowInput): Promise<Workflow> {
  // Plan gate on authoring a workflow. Existing workflows keep running: a
  // workspace that drops below the plan that includes workflows can still
  // pause, edit and delete what it already built, it just cannot add more.
  // No-op on any install without a plan, which is every self-hosted one —
  // see domains/settings/cloud/entitlements.ts.
  const { requireEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
  await requireEntitlement('workflows')
  const [row] = await db
    .insert(workflows)
    .values({
      name: input.name.trim(),
      class: input.class,
      triggerType: input.triggerType,
      triggerSettings: input.triggerSettings ?? {},
      graph: asJson(input.graph ?? { nodes: [], edges: [] }),
      sortOrder: input.sortOrder ?? 0,
      createdBy: input.createdBy ?? null,
    })
    .returning()
  invalidateHasLiveWorkflowCache()
  // Version history (support platform §4.6 version history + rollback): the
  // initial snapshot, authored by whoever created the workflow. Left as two
  // round trips (not wrapped in a transaction with the insert above) — unlike
  // updateWorkflow, there's no pre-existing row a crash here could leave
  // silently un-versioned; a crash before this line has nothing to lose
  // (the workflow simply doesn't exist yet), and a crash after the insert
  // but before the version write would leave a brand-new workflow with zero
  // version history, a materially smaller blast radius than updateWorkflow's
  // silently-lost EDIT this fix targets. Same writeWorkflowVersion/
  // pruneWorkflowVersions pattern either way, just not transactional here.
  await writeWorkflowVersion(row, input.createdBy ?? null)
  await pruneWorkflowVersions(row.id)
  return row
}

export async function listWorkflows(): Promise<Workflow[]> {
  return db
    .select()
    .from(workflows)
    .where(isNull(workflows.deletedAt))
    .orderBy(asc(workflows.sortOrder), asc(workflows.createdAt), asc(workflows.id))
}

export async function getWorkflow(id: WorkflowId): Promise<Workflow | null> {
  const [row] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, id), isNull(workflows.deletedAt)))
    .limit(1)
  return row ?? null
}

/** A late draft save must never land on a workflow another tab just
 * published. Match inside the UPDATE, at the precision exposed in the DTO. */
type WorkflowRevision = { updatedAt: string; status: WorkflowStatus }

function editableRevision(id: WorkflowId, revision?: WorkflowRevision) {
  return and(
    eq(workflows.id, id),
    isNull(workflows.deletedAt),
    revision && eq(workflows.status, revision.status),
    revision &&
      sql`date_trunc('milliseconds', ${workflows.updatedAt}) = ${revision.updatedAt}::timestamptz`
  )
}

function nextRevision(revision?: WorkflowRevision) {
  return revision ? new Date(Math.max(Date.now(), Date.parse(revision.updatedAt) + 1)) : new Date()
}

function checkRevision(
  row: Workflow | undefined,
  revision?: WorkflowRevision
): asserts row is Workflow {
  // Without a revision the filter checks only for an existing, active row.
  // A failed conditional update must not rely on a separate read.
  if (!row && !revision) throw new NotFoundError('WORKFLOW_NOT_FOUND', 'Workflow not found')
  if (!row)
    throw new PreconditionFailedError(
      'REVISION_MISMATCH',
      'The workflow changed in another session. Reload it before saving again.'
    )
}

/**
 * Update a workflow. `versionAuthor` attributes the version snapshot this
 * write may produce (support platform §4.6 version history + rollback) — the
 * principal making the save, or null for a system-authored write (e.g. a
 * migration/backfill). A version is only written when the patch actually
 * changes name/triggerType/triggerSettings/graph (see
 * workflowVersionFieldsChanged); a sortOrder-only drag-reorder or a
 * class-only flip writes nothing, since neither is a new "state" worth
 * restoring back to.
 *
 * The UPDATE and the version INSERT run inside ONE transaction: previously
 * these were two separate round trips, so a crash between them (the process
 * dying, the connection dropping) silently lost the version for a real,
 * already-committed edit — the workflow's live graph would be the new one,
 * but its version history would still show the old one as "current", making
 * a later rollback restore the WRONG state. The pre-read (`before`, needed to
 * even know whether this patch is version-worthy) and the retention prune
 * both stay outside: `before` only informs a comparison, never needs to be
 * transactionally consistent with the write it's compared against, and the
 * prune is a bounded best-effort cleanup that must not risk holding this
 * transaction open any longer than the two writes that actually matter.
 */
export async function updateWorkflow(
  id: WorkflowId,
  patch: Partial<Omit<WorkflowInput, 'createdBy'>> & {
    revision?: WorkflowRevision
    checkSubject?: (row: Workflow) => Promise<void>
  },
  versionAuthor?: PrincipalId | null
): Promise<Workflow> {
  // Whether this patch COULD touch a version-worthy field is knowable from
  // its own keys alone, before any read (see workflowVersionFieldsChanged's
  // field list) — a sortOrder-only drag-reorder or a class-only flip can
  // never produce a version, so skip both the `before` read and the write
  // below entirely rather than paying for a read this update will never use.
  const mayAffectVersion =
    patch.name !== undefined ||
    patch.triggerType !== undefined ||
    patch.triggerSettings !== undefined ||
    patch.graph !== undefined

  const before = mayAffectVersion ? await getWorkflow(id) : null

  const { row, versionWritten } = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(workflows)
      .set({
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.class !== undefined ? { class: patch.class } : {}),
        ...(patch.triggerType !== undefined ? { triggerType: patch.triggerType } : {}),
        ...(patch.triggerSettings !== undefined ? { triggerSettings: patch.triggerSettings } : {}),
        ...(patch.graph !== undefined ? { graph: asJson(patch.graph) } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        updatedAt: nextRevision(patch.revision),
      })
      .where(editableRevision(id, patch.revision))
      .returning()
    checkRevision(row, patch.revision)
    await patch.checkSubject?.(row)
    if (row.status === 'live' && (patch.graph || patch.triggerSettings || patch.triggerType)) {
      const { assertFieldsActive } = await import('./workflow-field-usage')
      await assertFieldsActive(tx, row)
      const { assertEmailRoutingReady } = await import('./email-routing')
      await assertEmailRoutingReady(row, tx)
      if (patch.graph) await assertTemplateReady(row.graph, tx)
    }

    if (row.status === 'live' && row.triggerType === 'date.reached') {
      const { approveDateTrigger } = await import('./workflow-date')
      await approveDateTrigger(tx, row)
    }
    let versionWritten = false
    if (mayAffectVersion && before && workflowVersionFieldsChanged(before, row)) {
      await writeWorkflowVersion(row, versionAuthor ?? null, tx)
      versionWritten = true
    }
    return { row, versionWritten }
  })

  invalidateHasLiveWorkflowCache()
  // Best-effort, after commit — see the doc comment above.
  if (versionWritten) await pruneWorkflowVersions(row.id)
  return row
}

/** Transition a workflow's lifecycle (draft -> live -> paused and back). */
export async function setWorkflowStatus(
  id: WorkflowId,
  status: WorkflowStatus,
  revision?: WorkflowRevision,
  checkSubject?: (row: Workflow) => Promise<void>
): Promise<Workflow & { resumeWarning?: TemplateIssue }> {
  const { row, resumed } = await db.transaction(async (tx) => {
    const [previous] =
      status === 'live'
        ? await tx
            .select({ status: workflows.status })
            .from(workflows)
            .where(eq(workflows.id, id))
            .for('update')
        : []
    const [updated] = await tx
      .update(workflows)
      .set({ status, updatedAt: nextRevision(revision) })
      .where(editableRevision(id, revision))
      .returning()
    checkRevision(updated, revision)
    if (status === 'live') {
      await checkSubject?.(updated)
      const { assertFieldsActive } = await import('./workflow-field-usage')
      await assertFieldsActive(tx, updated)
      const { assertEmailRoutingReady } = await import('./email-routing')
      await assertEmailRoutingReady(updated, tx)
      if (updated.triggerType === 'date.reached') {
        const { approveDateTrigger } = await import('./workflow-date')
        await approveDateTrigger(tx, updated)
      }
      if (previous?.status === 'paused') {
        const { markReactivation } = await import('./workflow-pause')
        await markReactivation(tx, updated)
      } else if (previous?.status !== 'live') await assertTemplateReady(updated.graph, tx)
    }
    return { row: updated, resumed: previous?.status === 'paused' }
  })
  invalidateHasLiveWorkflowCache()
  // Pausing a live workflow may be the fix for a workflows plan limit.
  await invalidatePlanLimits()
  // Check after commit so a failed lookup cannot roll back a reactivation.
  if (resumed) {
    try {
      const resumeWarning = await findTemplateIssue(row.graph, db)
      if (resumeWarning) return { ...row, resumeWarning }
    } catch (err) {
      logger.warn(
        { err, workflowId: id },
        'Could not check the resumed workflow for missing choices'
      )
    }
  }
  return row
}

/**
 * Rewrite `sortOrder` to match the given order, in one batch UPDATE. This is
 * the drag-reorder write behind the manager's priority list, and it is what
 * decides which customer_facing workflow wins the exclusive first-match slot
 * for a trigger (see listLiveWorkflowsForTrigger and the dispatcher).
 *
 * The manager groups rows by class. One drag can span several triggers,
 * while the dispatcher compares only the rows for its own trigger. Preserve
 * the relative order for each trigger and leave other rows untouched.
 *
 * No version snapshot: order is not a graph state anyone rolls back to (see
 * updateWorkflow's doc, which skips versioning a sortOrder-only patch for the
 * same reason). `updatedAt` holds still for the same reason — the manager
 * shows it as each workflow's last edit, and priority belongs to the group
 * rather than to any workflow whose definition it leaves untouched.
 */
export async function reorderWorkflows(ids: WorkflowId[]): Promise<void> {
  if (ids.length === 0) return
  if (new Set(ids).size !== ids.length)
    throw new ValidationError('DUPLICATE_WORKFLOW', 'Provide each workflow once')
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(workflows)
      .set({ sortOrder: positionCaseSql(workflows.id, ids) })
      .where(and(inArray(workflows.id, ids), isNull(workflows.deletedAt)))
      .returning({ class: workflows.class })
    if (rows.length !== ids.length)
      throw new NotFoundError('WORKFLOW_NOT_FOUND', 'Workflow not found')
    if (new Set(rows.map((r) => r.class)).size !== 1)
      throw new ValidationError('WORKFLOW_CLASS_MISMATCH', 'Reorder one workflow class at a time')
  })
}

/** Soft-delete: runs cascade on a hard delete, so soft-delete preserves history. */
export async function softDeleteWorkflow(id: WorkflowId): Promise<void> {
  const now = new Date()
  const [row] = await db
    .update(workflows)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(eq(workflows.id, id), isNull(workflows.deletedAt)))
    .returning({ id: workflows.id })
  if (!row) throw new NotFoundError('WORKFLOW_NOT_FOUND', 'Workflow not found')
  invalidateHasLiveWorkflowCache()
  await invalidatePlanLimits()
}

/**
 * The dispatcher's hot read: every live workflow for a trigger, in drag order.
 * customer_facing first-match and background parallel are both resolved by the
 * caller from this ordered list.
 */
export async function listLiveWorkflowsForTrigger(triggerType: string): Promise<Workflow[]> {
  return db
    .select()
    .from(workflows)
    .where(
      and(
        eq(workflows.triggerType, triggerType),
        eq(workflows.status, 'live'),
        isNull(workflows.deletedAt)
      )
    )
    .orderBy(asc(workflows.sortOrder), asc(workflows.createdAt), asc(workflows.id))
}

// --- Any-live-workflow gate (support platform §4.6 hardening) ---
//
// A live workspace can skip repeated probes on the hot message path.
// The dispatcher still reads the current workflows before it runs one.
const HAS_LIVE_WORKFLOW_CACHE_TTL_MS = 30_000
const hasLiveWorkflowCache = new WorkspaceKeyedCache<number>(2_048)
const HAS_LIVE_KEY = 'has-live'

/**
 * Drop the cached hasAnyLiveWorkflow answer so the next call re-queries.
 * Called by every mutation above that can change liveness (create/update/
 * setStatus/softDelete); exported so tests can start each case cold — the
 * cache is module-level mutable state that would otherwise leak a value
 * cached by an earlier case into a later one.
 *
 * Clears the ACTIVE workspace's entry only: a workspace toggling a workflow says
 * nothing about anyone else's, and dropping the fleet's entries would turn one
 * admin's click into a fleet-wide re-query storm on the hottest path there is.
 */
export function invalidateHasLiveWorkflowCache(): void {
  hasLiveWorkflowCache.delete(HAS_LIVE_KEY)
  liveAttributeKeysCache.delete(LIVE_ATTRIBUTE_KEYS_KEY)
}

/** True when at least one live workflow is subscribed to this trigger. */
export async function hasLiveWorkflowForTrigger(
  triggerType: string,
  executor: Pick<Transaction, 'select'> = db
): Promise<boolean> {
  const [row] = await executor
    .select({ id: workflows.id })
    .from(workflows)
    .where(
      and(
        eq(workflows.triggerType, triggerType),
        eq(workflows.status, 'live'),
        isNull(workflows.deletedAt)
      )
    )
    .limit(1)
  return Boolean(row)
}

/**
 * Whether any live rule or paused run needs events, workspace-global (not scoped by
 * trigger type). It must stay workspace-global: interruptWaitingRuns (§4.6)
 * has to run for every message/status event regardless of which specific
 * trigger type a live workflow subscribes to, since a run parked mid-wait on
 * ANY trigger can be ended by a reply/close on its conversation — scoping
 * this check to the current event's trigger type would wrongly skip that
 * interrupt when no live workflow happens to subscribe to it.
 *
 * Only cache a positive answer. The web process publishing the first
 * workflow cannot invalidate a worker's local negative cache. A stale
 * negative would discard the next event permanently, before enqueue.
 */
export async function hasAnyLiveWorkflow(): Promise<boolean> {
  const now = Date.now()
  const expiresAt = hasLiveWorkflowCache.get(HAS_LIVE_KEY)
  if (expiresAt !== undefined && expiresAt > now) return true
  const [row] = await db
    .select({ id: workflows.id })
    .from(workflows)
    .where(
      and(
        isNull(workflows.deletedAt),
        sql`(
          ${workflows.status} = 'live' OR (
            ${workflows.status} = 'paused' AND EXISTS (
              SELECT 1 FROM ${workflowRuns}
              WHERE ${workflowRuns.workflowId} = ${workflows.id}
                AND ${workflowRuns.state} IN ('running','waiting')
            )
          )
        )`
      )
    )
    .limit(1)
  if (!row) return false
  hasLiveWorkflowCache.set(HAS_LIVE_KEY, now + HAS_LIVE_WORKFLOW_CACHE_TTL_MS)
  return true
}

// --- Live-workflow attribute references (AI-ATTRIBUTES-PARITY-SPEC.md Phase 2) ---
//
// The Phase-2 live re-check cost gate: the industry-standard pattern where a
// mid-conversation re-classification only runs when some LIVE workflow
// condition actually branches on the attribute. No live workflow references
// any AI attribute -> no re-check ever fires, so the assistant orchestrator
// (a hot per-message path) can cheaply ask "is there anything to re-check at
// all?" before spending on a classification call.

/** Read the stored graph defensively — a malformed shape (or a still-empty
 *  draft) contributes no nodes rather than throwing. Mirrors
 *  workflow.engine.ts's `readGraph`, duplicated locally rather than imported
 *  to avoid a workflow.service -> workflow.engine edge (engine already
 *  depends on service for `getWorkflow`). */
function readGraphNodes(graph: unknown): WorkflowNode[] {
  const g = graph as Partial<WorkflowGraph> | null
  return Array.isArray(g?.nodes) ? g!.nodes.filter(Boolean) : []
}

/** Recurse a condition tree (leaf or all/any group), collecting the key off
 *  every `conversation.attr.<key>` leaf into `into`. */
function collectAttributeKeys(condition: WorkflowCondition, into: Set<string>): void {
  if (!condition || typeof condition !== 'object') return
  if ('field' in condition) {
    if (typeof condition.field === 'string' && condition.field.startsWith(ATTRIBUTE_FIELD_PREFIX)) {
      const key = condition.field.slice(ATTRIBUTE_FIELD_PREFIX.length)
      if (key) into.add(key)
    }
    return
  }
  // Older saved graphs can hold other shapes here.
  for (const group of [condition.all, condition.any])
    if (Array.isArray(group)) for (const child of group) collectAttributeKeys(child, into)
}

/** Every `conversation.attr.<key>` reference in one workflow's graph: both a
 *  standalone `condition` gate node and every branch of a `branch` node. */
function collectAttributeKeysFromGraph(graph: unknown, into: Set<string>): void {
  for (const node of readGraphNodes(graph)) {
    if (node.type === 'condition') {
      collectAttributeKeys(node.condition, into)
    } else if (node.type === 'branch' && Array.isArray(node.branches)) {
      for (const branch of node.branches) collectAttributeKeys(branch?.condition, into)
    }
  }
}

export function collectAttributeKeysFromWorkflow(
  workflow: {
    graph: unknown
    triggerSettings?: Record<string, unknown> | null
  },
  into: Set<string>
): void {
  const audience = workflow.triggerSettings?.audience
  if (audience && typeof audience === 'object' && !Array.isArray(audience)) {
    collectAttributeKeys(audience as WorkflowCondition, into)
  }
  collectAttributeKeysFromGraph(workflow.graph, into)
}

/** Short-lived cache: a live workflow's conditions rarely change second to
 *  second, and this is read on every inbound customer message via the
 *  assistant orchestrator, so a module-level TTL cache (no existing caching
 *  idiom in this domain to follow) avoids a DB round trip per message. */
const LIVE_ATTRIBUTE_KEYS_CACHE_TTL_MS = 30_000

/**
 * Per workspace: these keys are read out of one workspace's stored workflow
 * graphs. Shared, one workspace's attribute vocabulary decides which
 * conversation attributes another workspace re-classifies mid-conversation —
 * spending its AI budget on keys its own workflows never branch on, while the
 * keys they do branch on go stale.
 */
const liveAttributeKeysCache = new WorkspaceKeyedCache<{
  keys: ReadonlySet<string>
  expiresAt: number
}>(2_048)
const LIVE_ATTRIBUTE_KEYS_KEY = 'live-attribute-keys'

/**
 * The set of attribute keys referenced as `conversation.attr.<key>` anywhere
 * in a condition or branch path of a currently-LIVE (not draft/paused)
 * workflow. Cached in-memory for `LIVE_ATTRIBUTE_KEYS_CACHE_TTL_MS`.
 */
export async function getLiveWorkflowReferencedAttributeKeys(): Promise<ReadonlySet<string>> {
  const now = Date.now()
  const cached = liveAttributeKeysCache.get(LIVE_ATTRIBUTE_KEYS_KEY)
  if (cached && cached.expiresAt > now) return cached.keys
  const live = await db
    .select({ graph: workflows.graph, triggerSettings: workflows.triggerSettings })
    .from(workflows)
    .where(and(eq(workflows.status, 'live'), isNull(workflows.deletedAt)))
  const keys = new Set<string>()
  for (const row of live) collectAttributeKeysFromWorkflow(row, keys)
  liveAttributeKeysCache.set(LIVE_ATTRIBUTE_KEYS_KEY, {
    keys,
    expiresAt: now + LIVE_ATTRIBUTE_KEYS_CACHE_TTL_MS,
  })
  return keys
}

/** Test-only: clear the in-process cache between cases. */
export function __resetLiveWorkflowReferencedAttributeKeysCache(): void {
  liveAttributeKeysCache.clear()
}
