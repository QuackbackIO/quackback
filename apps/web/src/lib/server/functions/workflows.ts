/**
 * Server functions for workflows (support platform §4.6): the AI & Automation
 * manager's CRUD + lifecycle. Reads stay on routing.manage (workflows are part of
 * the routing surface); mutations gate on the dedicated workflow.manage key. Graph
 * + trigger settings are validated on write via the shared schemas so a malformed
 * automation is rejected at the boundary rather than stored and silently no-op'd
 * by the engine. Returns JSON-safe DTOs (Dates -> ISO, ids as plain strings), the
 * shape server functions serialize.
 */
import { createServerFn } from '@tanstack/react-start'
import type { ConversationId } from '@quackback/ids'
import { requireAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { PERMISSIONS } from '@/lib/shared/permissions'

import * as workflows from '@/lib/server/domains/workflows/workflow-management'
import {
  createSchema,
  updateSchema,
  setStatusSchema,
  idSchema,
  reorderSchema,
  workflowIdOnlySchema,
  restoreWorkflowVersionSchema,
  previewSchema,
  webhookSecretSchema,
  runManuallySchema,
} from '@/lib/server/domains/workflows/workflow-input'
import type {
  WorkflowDTO,
  WorkflowVersionDTO,
  WorkflowPreviewResult,
  RunnableWorkflowDTO,
  RunWorkflowManuallyResult,
} from '@/lib/server/domains/workflows/workflow-management'
export type {
  WorkflowDTO,
  WorkflowVersionDTO,
  WorkflowPreviewResult,
  WorkflowPreviewTraceEntry,
  RunnableWorkflowDTO,
  RunWorkflowManuallyResult,
} from '@/lib/server/domains/workflows/workflow-management'
export { toRunnableWorkflows } from '@/lib/shared/workflow-picker'

export const listWorkflowsFn = createServerFn({ method: 'GET' }).handler(async () => {
  const ctx = await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
  return workflows.listWorkflowsAction(ctx.permissions)
})

export const getWorkflowFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<WorkflowDTO | null> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    return workflows.getWorkflowAction(data, ctx.permissions)
  })

export const createWorkflowFn = createServerFn({ method: 'POST' })
  .validator(createSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return workflows.createWorkflowAction(ctx, data)
  })

export const updateWorkflowFn = createServerFn({ method: 'POST' })
  .validator(updateSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return workflows.updateWorkflowAction(ctx, data)
  })

export const setWorkflowStatusFn = createServerFn({ method: 'POST' })
  .validator(setStatusSchema)
  .handler(async ({ data }): Promise<WorkflowDTO> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return workflows.setWorkflowStatusAction(ctx, data)
  })

/**
 * Persist the drag order for one workflow class. Ordering is what picks the winner of
 * the exclusive customer-facing first-match slot, so this is a `workflow.manage`
 * write like any other lifecycle change.
 */
export const reorderWorkflowsFn = createServerFn({ method: 'POST' })
  .validator(reorderSchema)
  .handler(async ({ data }): Promise<{ ids: string[] }> => {
    await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return workflows.reorderWorkflowsAction(data)
  })

export const deleteWorkflowFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<{ id: string }> => {
    await requireAuth({ permission: PERMISSIONS.WORKFLOW_MANAGE })
    return workflows.deleteWorkflowAction(data)
  })

/** A workflow's version history, newest first — the History sheet's list. */
export const listWorkflowVersionsFn = createServerFn({ method: 'GET' })
  .validator(workflowIdOnlySchema)
  .handler(async ({ data }): Promise<WorkflowVersionDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    return workflows.listWorkflowVersionsAction(data)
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
    return workflows.restoreWorkflowVersionAction(ctx, data)
  })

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
    return workflows.previewWorkflowAction(data)
  })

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
    return workflows.listRunnableWorkflowsAction()
  }
)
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
    return workflows.getWorkflowWebhookSecretAction(data)
  })

export const runWorkflowManuallyFn = createServerFn({ method: 'POST' })
  .validator(runManuallySchema)
  .handler(async ({ data }): Promise<RunWorkflowManuallyResult> => {
    const auth = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    // The conversation first: a hidden one is NotFound before any lock or
    // condition read, and no run starts.
    const { actor } = await requireVisibleConversation(auth, data.conversationId as ConversationId)
    return workflows.runWorkflowManuallyAction(data, actor)
  })
