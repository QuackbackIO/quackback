/**
 * Server functions for workflows (support platform §4.6): the AI & Automation
 * manager's CRUD + lifecycle. Reads stay on routing.manage (workflows are part of
 * the routing surface); mutations gate on the dedicated workflow.manage key. Graph
 * + trigger settings are validated on write via the shared schemas so a malformed
 * automation is rejected at the boundary rather than stored and silently no-op'd
 * by the engine. Returns JSON-safe DTOs (Dates -> ISO, ids as plain strings), the
 * shape server functions serialize.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { WorkflowId, WorkflowVersionId, ConversationId } from '@quackback/ids'
import { requireAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { Workflow, WorkflowClass, WorkflowStatus, WorkflowRunState } from '@/lib/server/db'
import {
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  setWorkflowStatus,
  softDeleteWorkflow,
  reorderWorkflows,
} from '@/lib/server/domains/workflows/workflow.service'
import {
  listWorkflowVersions,
  getWorkflowVersion,
  type WorkflowVersionRow,
} from '@/lib/server/domains/workflows/workflow-versions'
import {
  previewWorkflow,
  type WorkflowPreviewResult,
  type WorkflowPreviewTraceEntry,
} from '@/lib/server/domains/workflows/workflow-preview'
import { runWorkflow } from '@/lib/server/domains/workflows/workflow.engine'
import { resolveConditionContext } from '@/lib/server/domains/workflows/condition.context'
import { hasActiveCustomerFacingRun } from '@/lib/server/domains/workflows/dispatcher.guards'

export type { WorkflowPreviewResult, WorkflowPreviewTraceEntry }
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'
import {
  workflowGraphSchema,
  triggerSettingsSchema,
  triggerTypeSchema,
  classRestrictedNodeIssue,
  type ValidatedWorkflowGraph,
} from '@/lib/server/domains/workflows/workflow.schemas'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  assertChatStepsDeliverable,
  assertSubjectRules,
} from '@/lib/server/domains/workflows/workflow-subject'
import type { PermissionKey } from '@/lib/shared/permissions'
import { workflowSubject } from '@/lib/shared/workflow-trigger-types'
import { httpsUrl } from '@/lib/shared/schemas/auth'
import { workflowWebhookSecret } from '@/lib/server/domains/webhooks/signing'

// createServerFn constrains returns to serializable types, so the jsonb fields
// are typed as JSON (not Record<string, unknown> — `unknown` isn't provably
// serializable). The stored jsonb is JSON at runtime, so the cast is safe.
type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
type JsonObject = { [k: string]: JsonValue }

export interface WorkflowDTO {
  id: string
  name: string
  class: WorkflowClass
  status: WorkflowStatus
  sortOrder: number
  triggerType: string
  triggerSettings: JsonObject
  graph: JsonObject
  createdBy: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

function serializeWorkflow(w: Workflow): WorkflowDTO {
  return {
    id: w.id,
    name: w.name,
    class: w.class,
    status: w.status,
    sortOrder: w.sortOrder,
    triggerType: w.triggerType,
    triggerSettings: w.triggerSettings as JsonObject,
    graph: w.graph as JsonObject,
    createdBy: w.createdBy,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
    deletedAt: w.deletedAt ? w.deletedAt.toISOString() : null,
  }
}

/** The validated graph carries plain-string ids; the branded WorkflowGraph is
 *  satisfied by them at runtime (validation already fixed the shape). */
const toGraph = (g: ValidatedWorkflowGraph | undefined): WorkflowGraph | undefined =>
  g as WorkflowGraph | undefined

/**
 * The status subject's rules (workflow-subject.ts) for the workflow as it will
 * be stored: the patch over what is stored today. A chat step is checked with
 * its provider only when the graph itself changes.
 */
async function assertWorkflowSubject(
  next: { triggerType: string; class: WorkflowClass; graph: unknown },
  held: readonly PermissionKey[],
  opts: { graphChanged: boolean }
): Promise<void> {
  const graph = readGraphNodesShape(next.graph)
  assertSubjectRules({ triggerType: next.triggerType, class: next.class, graph }, held)
  if (opts.graphChanged) await assertChatStepsDeliverable(graph, held)
}

/** A graph's nodes, read defensively: a malformed shape has none. */
function readGraphNodesShape(graph: unknown): {
  nodes: { id: string; type: string; action?: { type: string } }[]
} {
  const nodes = (graph as { nodes?: unknown } | null)?.nodes
  return { nodes: Array.isArray(nodes) ? nodes : [] }
}

const workflowClass = z.enum(['customer_facing', 'background'])
const createSchema = z.object({
  name: z.string().min(1).max(120),
  class: workflowClass,
  triggerType: triggerTypeSchema,
  triggerSettings: triggerSettingsSchema.optional(),
  graph: workflowGraphSchema.optional(),
  sortOrder: z.number().int().optional(),
})
const revision = z
  .object({
    updatedAt: z.iso.datetime(),
    status: z.enum(['draft', 'live', 'paused']),
  })
  .optional()
const updateSchema = z.object({
  revision,
  id: z.string(),
  name: z.string().min(1).max(120).optional(),
  class: workflowClass.optional(),
  triggerType: triggerTypeSchema.optional(),
  triggerSettings: triggerSettingsSchema.optional(),
  graph: workflowGraphSchema.optional(),
  sortOrder: z.number().int().optional(),
})
const setStatusSchema = z.object({
  revision,
  id: z.string(),
  status: z.enum(['draft', 'live', 'paused']),
})
const idSchema = z.object({ id: z.string() })
const reorderSchema = z.object({ ids: z.array(z.string()).min(1) })

export const listWorkflowsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
  return (await listWorkflows()).map(serializeWorkflow)
})

export const getWorkflowFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<WorkflowDTO | null> => {
    await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    const wf = await getWorkflow(data.id as WorkflowId)
    return wf ? serializeWorkflow(wf) : null
  })

export const createWorkflowFn = createServerFn({ method: 'POST' })
  .validator(createSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    // Class rule for parking blocks (Phase C, slice C-6): both fields are
    // already in hand on create (class is required, not optional, on
    // createSchema), so no extra read is needed here — see updateWorkflowFn
    // for why an update needs one.
    if (data.graph) {
      const issue = classRestrictedNodeIssue(data.graph, data.class)
      if (issue) throw new ValidationError('CLASS_RESTRICTED_NODE', issue)
    }
    await assertWorkflowSubject(
      { triggerType: data.triggerType, class: data.class, graph: data.graph },
      ctx.permissions,
      { graphChanged: true }
    )
    return serializeWorkflow(
      await createWorkflow({
        name: data.name,
        class: data.class,
        triggerType: data.triggerType,
        triggerSettings: data.triggerSettings,
        graph: toGraph(data.graph),
        sortOrder: data.sortOrder,
        createdBy: ctx.principal.id,
      })
    )
  })

export const updateWorkflowFn = createServerFn({ method: 'POST' })
  .validator(updateSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    // Class rule for parking blocks (Phase C, slice C-6): `class` is optional
    // on an update (a graph-only save doesn't necessarily touch it), so the
    // EFFECTIVE class a graph edit must be checked against is the incoming
    // one when present, else whatever the workflow is stored as today.
    if (data.graph) {
      const effectiveClass = data.class ?? (await getWorkflow(data.id as WorkflowId))?.class
      if (effectiveClass) {
        const issue = classRestrictedNodeIssue(data.graph, effectiveClass)
        if (issue) throw new ValidationError('CLASS_RESTRICTED_NODE', issue)
      }
    } else if (data.class) {
      // A class-only patch (no graph in this request) still changes the
      // EFFECTIVE class the STORED graph is checked against — e.g. flipping
      // an existing parking-block workflow from customer_facing to
      // background must be rejected too, not just a class+graph edit made in
      // the same request. Without this branch, `if (data.graph)` above never
      // runs and the flip silently lands on an unreachable parked run.
      const stored = await getWorkflow(data.id as WorkflowId)
      const storedNodes = stored?.graph?.nodes
      if (stored && Array.isArray(storedNodes)) {
        const issue = classRestrictedNodeIssue(
          { nodes: storedNodes as { id: string; type: string }[] },
          data.class
        )
        if (issue) throw new ValidationError('CLASS_RESTRICTED_NODE', issue)
      }
    }
    {
      // Every edit is checked against what the workflow does: a status
      // workflow runs with the status page's authority, so even a filter or
      // a name change needs the editor to hold its status permissions.
      const stored = await getWorkflow(data.id as WorkflowId)
      if (stored) {
        await assertWorkflowSubject(
          {
            triggerType: data.triggerType ?? stored.triggerType,
            class: data.class ?? stored.class,
            graph: data.graph ?? stored.graph,
          },
          ctx.permissions,
          { graphChanged: Boolean(data.graph) }
        )
      }
    }
    return serializeWorkflow(
      await updateWorkflow(
        data.id as WorkflowId,
        {
          name: data.name,
          class: data.class,
          triggerType: data.triggerType,
          triggerSettings: data.triggerSettings,
          graph: toGraph(data.graph),
          revision: data.revision,
          sortOrder: data.sortOrder,
        },
        ctx.principal.id
      )
    )
  })

export const setWorkflowStatusFn = createServerFn({ method: 'POST' })
  .validator(setStatusSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    if (data.status === 'live') {
      const stored = await getWorkflow(data.id as WorkflowId)
      if (stored) await assertWorkflowSubject(stored, ctx.permissions, { graphChanged: false })
    }
    return serializeWorkflow(
      await setWorkflowStatus(data.id as WorkflowId, data.status, data.revision)
    )
  })

/**
 * Persist one trigger group's drag order. Ordering is what picks the winner of
 * the exclusive customer-facing first-match slot, so this is a `workflow.manage`
 * write like any other lifecycle change.
 */
export const reorderWorkflowsFn = createServerFn({ method: 'POST' })
  .validator(reorderSchema)
  .handler(async ({ data }): Promise<{ ids: string[] }> => {
    await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    await reorderWorkflows(data.ids as WorkflowId[])
    return { ids: data.ids }
  })

export const deleteWorkflowFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<{ id: string }> => {
    await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    await softDeleteWorkflow(data.id as WorkflowId)
    return { id: data.id }
  })

// --- Version history + rollback (support platform §4.6 version history +
// rollback) ---

export interface WorkflowVersionDTO {
  id: string
  workflowId: string
  name: string
  triggerType: string
  /** Node/edge counts derived from the snapshot's graph — cheap summary
   *  fields for the history list, not the graph itself (the sheet only ever
   *  shows a summary; restoring re-reads the full row server-side). */
  nodeCount: number
  edgeCount: number
  createdBy: string | null
  createdByName: string | null
  createdAt: string
}

/** Node/edge counts off a stored (already-valid) graph shape, read
 *  defensively like every other graph reader in this domain — a malformed
 *  shape just counts as empty rather than throwing. */
function graphCounts(graph: unknown): { nodeCount: number; edgeCount: number } {
  const g = graph as { nodes?: unknown[]; edges?: unknown[] } | null
  return {
    nodeCount: Array.isArray(g?.nodes) ? g.nodes.length : 0,
    edgeCount: Array.isArray(g?.edges) ? g.edges.length : 0,
  }
}

function serializeWorkflowVersion(v: WorkflowVersionRow): WorkflowVersionDTO {
  const { nodeCount, edgeCount } = graphCounts(v.graph)
  return {
    id: v.id,
    workflowId: v.workflowId,
    name: v.name,
    triggerType: v.triggerType,
    nodeCount,
    edgeCount,
    createdBy: v.createdBy,
    createdByName: v.createdByName,
    createdAt: v.createdAt.toISOString(),
  }
}

const workflowIdOnlySchema = z.object({ workflowId: z.string() })

/** A workflow's version history, newest first — the History sheet's list. */
export const listWorkflowVersionsFn = createServerFn({ method: 'GET' })
  .validator(workflowIdOnlySchema)
  .handler(async ({ data }): Promise<WorkflowVersionDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    const rows = await listWorkflowVersions(data.workflowId as WorkflowId)
    return rows.map(serializeWorkflowVersion)
  })

const restoreWorkflowVersionSchema = z.object({
  revision,
  workflowId: z.string(),
  versionId: z.string(),
})

/**
 * Roll a workflow back to an older saved version: loads the snapshot and
 * applies it via the SAME updateWorkflow path (and the same updateSchema +
 * classRestrictedNodeIssue validation) an ordinary save runs, so a version
 * whose shape predates a since-tightened schema is still caught rather than
 * silently corrupting the live workflow. Only name/triggerType/
 * triggerSettings/graph are restored — class, sortOrder, and (crucially)
 * status are left exactly as they are today, so a restore never flips a
 * live/paused/draft workflow's lifecycle state. The restore itself produces
 * a fresh version row (an ordinary consequence of updateWorkflow), which is
 * correct: it's a new state the workflow has now been saved in.
 */
export const restoreWorkflowVersionFn = createServerFn({ method: 'POST' })
  .validator(restoreWorkflowVersionSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    const version = await getWorkflowVersion(data.versionId as WorkflowVersionId)
    if (!version || (version.workflowId as string) !== data.workflowId) {
      throw new NotFoundError('WORKFLOW_VERSION_NOT_FOUND', 'Workflow version not found')
    }
    const parsed = updateSchema.parse({
      id: data.workflowId,
      name: version.name,
      triggerType: version.triggerType,
      triggerSettings: version.triggerSettings,
      graph: version.graph,
    })
    // Same class-restricted-node check updateWorkflowFn runs for a graph
    // write — a restore never changes class, so the effective class is
    // whatever the workflow is stored as today.
    if (parsed.graph) {
      const effectiveClass = (await getWorkflow(parsed.id as WorkflowId))?.class
      if (effectiveClass) {
        const issue = classRestrictedNodeIssue(parsed.graph, effectiveClass)
        if (issue) throw new ValidationError('CLASS_RESTRICTED_NODE', issue)
      }
    }
    const current = await getWorkflow(parsed.id as WorkflowId)
    if (current) {
      await assertWorkflowSubject(
        {
          triggerType: parsed.triggerType ?? current.triggerType,
          class: current.class,
          graph: parsed.graph ?? current.graph,
        },
        ctx.permissions,
        { graphChanged: true }
      )
    }
    return serializeWorkflow(
      await updateWorkflow(
        parsed.id as WorkflowId,
        {
          name: parsed.name,
          revision: data.revision,
          triggerType: parsed.triggerType,
          triggerSettings: parsed.triggerSettings,
          graph: toGraph(parsed.graph),
        },
        ctx.principal.id
      )
    )
  })

// --- Dry-run preview (support platform §4.6 dry-run preview) ---

const previewSchema = z.object({ workflowId: z.string(), conversationId: z.string() })

/**
 * Dry-run a workflow against a real conversation: read-only (routing.manage,
 * same as every other read in this file), writes nothing. See
 * workflow-preview.ts's previewWorkflow for the read-only guarantee and the
 * trace it returns.
 */
export const previewWorkflowFn = createServerFn({ method: 'POST' })
  .validator(previewSchema)
  .handler(async ({ data }): Promise<WorkflowPreviewResult> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    const workflow = await getWorkflow(data.workflowId as WorkflowId)
    if (workflow && workflowSubject(workflow.triggerType) === 'status') {
      throw new ValidationError(
        'WORKFLOW_SUBJECT_MISMATCH',
        'A status workflow runs on monitors and incidents, not on a conversation.'
      )
    }
    return previewWorkflow({
      workflowId: data.workflowId as WorkflowId,
      conversationId: data.conversationId as ConversationId,
    })
  })

// --- Manual workflow runs (inbox action) ---
//
// A teammate can fire a live workflow on the conversation they're looking at
// right now, from the composer (workflow-run-picker.tsx) — the same
// deliberate-human-override idea as applying a macro. Gated on
// conversation.reply, NOT workflow.manage: this mirrors applyMacroFn's stance
// in functions/macros.ts (an inbox action any replying teammate can take,
// not an authoring privilege), and running a workflow manually changes
// nothing about how it's configured.

export interface RunnableWorkflowDTO {
  id: string
  name: string
  class: WorkflowClass
  triggerType: string
}

// A status workflow has no conversation to run on, so it is never offered.
// The prefix check stands in for workflowSubject here: this helper ships in
// the client stub, and the trigger catalogue it would pull in does not need to.
const runnableFilter = (w: Workflow): boolean =>
  w.status === 'live' && !w.triggerType.startsWith('status.')

/** The live workflows among `all`, as the manual-run picker lists them. */
export function toRunnableWorkflows(all: Workflow[]): RunnableWorkflowDTO[] {
  return all.filter(runnableFilter).map((w) => ({
    id: w.id,
    name: w.name,
    class: w.class,
    triggerType: w.triggerType,
  }))
}

/**
 * Live workflows a teammate can fire manually from the inbox — a minimal DTO
 * (no graph/triggerSettings; the picker only ever shows name + class). Built
 * off listWorkflows() (this domain's only "every workflow" read) filtered to
 * `status === 'live'` here rather than adding a new service query, since the
 * manager's own list is already cheap and infrequently large.
 */
export const listRunnableWorkflowsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<RunnableWorkflowDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    return toRunnableWorkflows(await listWorkflows())
  }
)

const webhookSecretSchema = z.object({ url: httpsUrl })

/**
 * The secret a "Send webhook" step signs with for this URL, so whoever builds
 * the workflow can set up the receiver to verify deliveries. Derived from the
 * URL (domains/webhooks/signing.ts), so it is the same before and after the
 * step is saved. POST, so the secret never sits in a URL.
 */
export const getWorkflowWebhookSecretFn = createServerFn({ method: 'POST' })
  .validator(webhookSecretSchema)
  .handler(async ({ data }): Promise<{ secret: string }> => {
    await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return { secret: workflowWebhookSecret(data.url) }
  })

const runManuallySchema = z.object({ workflowId: z.string(), conversationId: z.string() })

export type RunWorkflowManuallyResult =
  | { ok: true; runId: string; state: WorkflowRunState }
  | { ok: false; reason: 'locked' | 'nothing_to_do' | 'not_live' }

/**
 * Fire one live workflow against one conversation, right now, as a deliberate
 * teammate action — NOT via dispatchWorkflowTrigger. The dispatcher's
 * `targetWorkflowId` mode still enforces the workflow's own trigger-type
 * match, channel scope, audience, and send-window (it's built for the
 * timer-driven unresponsive triggers, which ARE a kind of trigger firing);
 * a manual run is a human choosing to run this automation on this
 * conversation right now, so none of those trigger-time targeting guards
 * apply here — they would just make "run this workflow" silently no-op for
 * reasons a teammate staring at the conversation has no way to see.
 * runWorkflow (workflow.engine.ts) is called directly with the same
 * `ConditionContext` the dispatcher itself would resolve, so every GRAPH
 * condition (branches, gates) still evaluates normally — only the
 * trigger-time targeting layer is bypassed, not the workflow's own logic.
 *
 * `subjectPrincipalId: null` is deliberate, not an oversight: it bypasses the
 * per-person frequency cap (hasFrequencyCap / claimFrequencyCapSlot in
 * dispatcher.guards.ts only ever gate when there's a real subject to key on),
 * since a manual run is an explicit agent action the cap was never meant to
 * throttle. The 'started' run event workflow.engine.ts's runWorkflow writes
 * inside the same transaction still gets a null subject, so nothing is
 * miscounted against a real person's cap ledger.
 *
 * The customer_facing exclusive lock (the partial unique index on
 * workflow_runs) is NOT bypassed — it's structural, not a trigger-time guard.
 * hasActiveCustomerFacingRun is checked up front for a customer_facing
 * workflow, mirroring the dispatcher's own cheap pre-check (see
 * dispatcher.ts's `activeCustomerFacingRunHint` doc): a pre-check only, not
 * the real lock, so a race lost between this check and runWorkflow's insert
 * still surfaces as 'nothing_to_do' rather than 'locked' (runWorkflow itself
 * catches that unique violation internally and returns null — see its own
 * doc — so by the time control returns here the two causes are no longer
 * distinguishable). Rare and harmless: the run simply didn't start, exactly
 * as reported.
 */
export const runWorkflowManuallyFn = createServerFn({ method: 'POST' })
  .validator(runManuallySchema)
  .handler(async ({ data }): Promise<RunWorkflowManuallyResult> => {
    const auth = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    // The conversation first: a hidden one is NotFound before any lock or
    // condition read, and no run starts.
    await requireVisibleConversation(auth, data.conversationId as ConversationId)
    const workflow = await getWorkflow(data.workflowId as WorkflowId)
    if (!workflow || !runnableFilter(workflow)) {
      return { ok: false, reason: 'not_live' }
    }
    // Paused after the plan limits grace reads as not live to the inbox.
    const { isFeaturePaused } = await import('@/lib/server/domains/plan-limits/plan-limits.service')
    if (await isFeaturePaused('workflows')) return { ok: false, reason: 'not_live' }
    const conversationId = data.conversationId as ConversationId

    if (
      workflow.class === 'customer_facing' &&
      (await hasActiveCustomerFacingRun(conversationId))
    ) {
      return { ok: false, reason: 'locked' }
    }

    const ctx = await resolveConditionContext(conversationId)
    if (!ctx) {
      // The conversation vanished between the picker rendering and this call
      // (deleted/closed-out from under the agent) — nothing to run against.
      return { ok: false, reason: 'nothing_to_do' }
    }

    const run = await runWorkflow(workflow, ctx, {
      conversationId,
      subjectPrincipalId: null,
      manual: true,
    })
    if (!run) {
      // Either the walk produced no actions and wasn't waiting (a genuine
      // no-op), or the exclusive lock was lost on the authoritative re-check
      // despite the pre-check above (see this fn's doc) — both report the
      // same friendly reason to the UI. runWorkflow already catches its own
      // unique violation internally and returns null rather than throwing
      // (see workflow.engine.ts), so there is no lock-race error to catch
      // here.
      return { ok: false, reason: 'nothing_to_do' }
    }
    return { ok: true, runId: run.id, state: run.state }
  })
