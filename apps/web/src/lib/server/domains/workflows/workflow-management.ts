import { getOfficeHoursSchedule } from '@/lib/server/domains/settings/settings.office-hours'
import type { PrincipalId, WorkflowId, WorkflowVersionId, ConversationId } from '@quackback/ids'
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

import type { WorkflowGraph } from '@/lib/shared/workflows/graph'
import {
  classRestrictedNodeIssue,
  type ValidatedWorkflowGraph,
} from '@/lib/server/domains/workflows/workflow.schemas'
import { isUnscopedService, type Actor } from '@/lib/server/policy/types'
import type { WorkflowAction } from './action.executor'
import { fieldTicketTypes } from '@/lib/shared/workflows/fields'
import { getConversationTicketLink } from '../inbox/inbox.query'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  assertChatStepsDeliverable,
  assertSubjectRules,
  subjectPermissionIssue,
} from '@/lib/server/domains/workflows/workflow-subject'
import type { TemplateIssue } from './workflow-publication'
import { missingAssignmentIds } from './workflow-assignment'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { workflowSubject } from '@/lib/shared/workflow-trigger-types'
import { workflowWebhookSecret } from '@/lib/server/domains/webhooks/signing'
import type { z } from 'zod'
import {
  updateSchema,
  type createSchema,
  type setStatusSchema,
  type reorderSchema,
  type restoreWorkflowVersionSchema,
  type previewSchema,
  type webhookSecretSchema,
} from './workflow-input'
import {
  runnableFilter,
  toRunnableWorkflows,
  type RunnableWorkflowDTO,
} from '@/lib/shared/workflow-picker'

export type { WorkflowPreviewResult, WorkflowPreviewTraceEntry, RunnableWorkflowDTO }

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
  missingAssignmentIds?: string[]
  officeTimezone?: string
  resumeWarning?: TemplateIssue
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
  next: {
    triggerType: string
    triggerSettings?: Record<string, unknown>
    class: WorkflowClass
    graph?: unknown
  },
  editor: WorkflowEditor,
  opts: { graphChanged: boolean }
): Promise<void> {
  const held = editor.permissions
  const graph = readGraphNodesShape(next.graph)
  editor.checkSteps?.(graph.nodes.map((node) => node.action?.type).filter((v) => v !== undefined))
  assertSubjectRules({ ...next, graph }, held)
  if (opts.graphChanged) await assertChatStepsDeliverable(graph, held)
}

/** A graph's nodes, read defensively: a malformed shape has none. */
function readGraphNodesShape(graph: unknown): {
  nodes: { id: string; type: string; action?: WorkflowAction }[]
} {
  const nodes = (graph as { nodes?: unknown } | null)?.nodes
  return { nodes: Array.isArray(nodes) ? nodes : [] }
}

export interface WorkflowEditor {
  principal: { id: PrincipalId }
  permissions: readonly PermissionKey[]
  /** Additional restrictions on delegated credentials, including restored versions. */
  checkSteps?: (actions: readonly string[]) => void
}
export async function listWorkflowsAction(): Promise<WorkflowDTO[]> {
  return (await listWorkflows()).map(serializeWorkflow)
}

export async function getWorkflowAction(
  data: { id: string },
  permissions?: readonly PermissionKey[]
): Promise<WorkflowDTO | null> {
  const wf = await getWorkflow(data.id as WorkflowId)
  if (!wf) return null
  const result = serializeWorkflow(wf)
  if (permissions) result.officeTimezone = (await getOfficeHoursSchedule()).timezone
  const nodes = (wf.graph as Partial<WorkflowGraph> | null)?.nodes
  if (permissions?.includes(PERMISSIONS.MEMBER_VIEW) && Array.isArray(nodes))
    result.missingAssignmentIds = await missingAssignmentIds(nodes)
  return result
}

export async function createWorkflowAction(
  ctx: WorkflowEditor,
  data: z.infer<typeof createSchema>
): Promise<WorkflowDTO> {
  // Class rule for parking blocks (Phase C, slice C-6): both fields are
  // already in hand on create (class is required, not optional, on
  // createSchema), so no extra read is needed here — see updateWorkflowFn
  // for why an update needs one.
  if (data.graph) {
    const issue = classRestrictedNodeIssue(data.graph, data.class)
    if (issue) throw new ValidationError('CLASS_RESTRICTED_NODE', issue)
  }
  await assertWorkflowSubject(data, ctx, { graphChanged: true })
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
}

export async function updateWorkflowAction(
  ctx: WorkflowEditor,
  data: z.infer<typeof updateSchema>
): Promise<WorkflowDTO> {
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
          triggerSettings: data.triggerSettings ?? stored.triggerSettings,
          class: data.class ?? stored.class,
          graph: data.graph ?? stored.graph,
        },
        ctx,
        { graphChanged: Boolean(data.graph) }
      )
    }
  }
  return serializeWorkflow(
    await updateWorkflow(
      data.id as WorkflowId,
      {
        revision: data.revision,
        checkSubject: (row) => assertWorkflowSubject(row, ctx, { graphChanged: false }),
        name: data.name,
        class: data.class,
        triggerType: data.triggerType,
        triggerSettings: data.triggerSettings,
        graph: toGraph(data.graph),
        sortOrder: data.sortOrder,
      },
      ctx.principal.id
    )
  )
}

export async function setWorkflowStatusAction(
  ctx: WorkflowEditor,
  data: z.infer<typeof setStatusSchema>
): Promise<WorkflowDTO> {
  if (data.status === 'live') {
    const stored = await getWorkflow(data.id as WorkflowId)
    if (stored) await assertWorkflowSubject(stored, ctx, { graphChanged: false })
  }
  const row = await setWorkflowStatus(data.id as WorkflowId, data.status, data.revision, (locked) =>
    assertWorkflowSubject(locked, ctx, { graphChanged: false })
  )
  const result = serializeWorkflow(row)
  if (row.resumeWarning) result.resumeWarning = row.resumeWarning
  return result
}

export async function reorderWorkflowsAction(
  data: z.infer<typeof reorderSchema>
): Promise<{ ids: string[] }> {
  await reorderWorkflows(data.ids as WorkflowId[])
  return { ids: data.ids }
}

export async function deleteWorkflowAction(data: { id: string }): Promise<{ id: string }> {
  await softDeleteWorkflow(data.id as WorkflowId)
  return { id: data.id }
}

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

export async function listWorkflowVersionsAction(data: {
  workflowId: string
}): Promise<WorkflowVersionDTO[]> {
  const rows = await listWorkflowVersions(data.workflowId as WorkflowId)
  return rows.map(serializeWorkflowVersion)
}

export async function restoreWorkflowVersionAction(
  ctx: WorkflowEditor,
  data: z.infer<typeof restoreWorkflowVersionSchema>
): Promise<WorkflowDTO> {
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
        triggerSettings: parsed.triggerSettings ?? current.triggerSettings,
        class: current.class,
        graph: parsed.graph ?? current.graph,
      },
      ctx,
      { graphChanged: true }
    )
  }
  return serializeWorkflow(
    await updateWorkflow(
      parsed.id as WorkflowId,
      {
        revision: data.revision,
        checkSubject: (row) => assertWorkflowSubject(row, ctx, { graphChanged: false }),
        name: parsed.name,
        triggerType: parsed.triggerType,
        triggerSettings: parsed.triggerSettings,
        graph: toGraph(parsed.graph),
      },
      ctx.principal.id
    )
  )
}

// --- Dry-run preview (support platform §4.6 dry-run preview) ---

/** The caller must have verified conversation visibility. */
export async function previewWorkflowAction(
  data: z.infer<typeof previewSchema>
): Promise<WorkflowPreviewResult> {
  const workflow = await getWorkflow(data.workflowId as WorkflowId)
  if (workflow && workflowSubject(workflow.triggerType) === 'status') {
    throw new ValidationError(
      'WORKFLOW_CONVERSATION_REQUIRED',
      'A status workflow runs on monitors and incidents, not on a conversation.'
    )
  }
  return previewWorkflow({
    workflowId: data.workflowId as WorkflowId,
    conversationId: data.conversationId as ConversationId,
  })
}

// --- Manual workflow runs (inbox action) ---
//
// A teammate can fire a live workflow on the conversation they're looking at
// right now, from the composer (workflow-run-picker.tsx) — the same
// deliberate-human-override idea as applying a macro. Gated on
// conversation.reply, NOT workflow.manage: this mirrors applyMacroFn's stance
// in functions/macros.ts (an inbox action any replying teammate can take,
// not an authoring privilege), and running a workflow manually changes
// nothing about how it's configured.

export async function listRunnableWorkflowsAction(): Promise<RunnableWorkflowDTO[]> {
  return toRunnableWorkflows(await listWorkflows())
}

export async function getWorkflowWebhookSecretAction(
  data: z.infer<typeof webhookSecretSchema>
): Promise<{ secret: string }> {
  return { secret: workflowWebhookSecret(data.url) }
}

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
export async function runWorkflowManuallyAction(
  data: z.infer<typeof previewSchema>,
  actor: Actor
): Promise<RunWorkflowManuallyResult> {
  const workflow = await getWorkflow(data.workflowId as WorkflowId)
  if (!workflow || !runnableFilter(workflow)) {
    return { ok: false, reason: 'not_live' }
  }
  // Paused after the plan limits grace reads as not live to the inbox.
  const { isFeaturePaused } = await import('@/lib/server/domains/plan-limits/plan-limits.service')
  if (await isFeaturePaused('workflows')) return { ok: false, reason: 'not_live' }
  const conversationId = data.conversationId as ConversationId

  const graph = readGraphNodesShape(workflow.graph)
  const fields = graph.nodes.flatMap((node) =>
    node?.action?.type === 'set_field' ? [node.action] : []
  )
  if (fields.length || graph.nodes.some((n) => n.action?.type === 'notify_teammates')) {
    if (isUnscopedService(actor))
      throw new ForbiddenError('FORBIDDEN', 'A personal API key is required.')
    const missing = subjectPermissionIssue(
      { triggerType: workflow.triggerType, graph },
      actor.permissions ?? []
    )
    if (missing) throw new ForbiddenError('FORBIDDEN', missing)
    if (fields.some((action) => fieldTicketTypes(action).length)) {
      const link = await getConversationTicketLink(conversationId, actor)
      if (link && 'hidden' in link) throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    }
  }

  if (workflow.class === 'customer_facing' && (await hasActiveCustomerFacingRun(conversationId))) {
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
}
