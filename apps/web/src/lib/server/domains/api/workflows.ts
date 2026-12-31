import type { z } from 'zod'
import type { WorkflowId, WorkflowVersionId, ConversationId } from '@quackback/ids'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { permissionsWithinScopes, effectiveScopes } from '@/lib/shared/api-key-scopes'
import { assertConversationVisible } from '../conversation/conversation-visibility'
import * as workflows from '../workflows/workflow-management'
import { assertApiPermissions, type ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import type {
  workflowCreate,
  workflowOrder,
  workflowPatch,
  workflowStatus,
  workflowRun,
} from './workflows-contract'

export {
  listRunnableWorkflowsAction,
  getWorkflowWebhookSecretAction,
} from '../workflows/workflow-management'

const workflowId = (value: string) => parseTypeId<WorkflowId>(value, 'workflow', 'workflow ID')
function scopedPermissions(auth: ApiAuthContext) {
  return permissionsWithinScopes(auth.permissions, new Set(effectiveScopes(auth.apiKey.scopes)))
}

function editor(auth: ApiAuthContext): workflows.WorkflowEditor {
  return {
    principal: { id: auth.principalId },
    permissions: [...scopedPermissions(auth)],
    checkSteps(actions) {
      if (actions.includes('send_webhook')) assertApiPermissions(auth, [PERMISSIONS.WEBHOOK_MANAGE])
      if (actions.includes('post_to_chat'))
        assertApiPermissions(auth, [PERMISSIONS.INTEGRATION_MANAGE])
    },
  }
}
// Reading a full graph may expose webhook destinations. Keep it out of list,
// lifecycle and history responses, including commands that enable a workflow.
function summary({ graph: _graph, triggerSettings: _settings, ...rest }: workflows.WorkflowDTO) {
  return rest
}
export async function list() {
  return (await workflows.listWorkflowsAction()).map(summary)
}
export async function get(value: string) {
  const row = await workflows.getWorkflowAction({ id: workflowId(value) })
  if (!row) throw new NotFoundError('WORKFLOW_NOT_FOUND', 'Workflow not found')
  return row
}
export async function create(auth: ApiAuthContext, input: z.infer<typeof workflowCreate>) {
  return summary(await workflows.createWorkflowAction(editor(auth), input))
}
export async function edit(
  auth: ApiAuthContext,
  value: string,
  input: z.infer<typeof workflowPatch>
) {
  return summary(
    await workflows.updateWorkflowAction(editor(auth), { ...input, id: workflowId(value) })
  )
}
export async function status(
  auth: ApiAuthContext,
  value: string,
  input: z.infer<typeof workflowStatus>
) {
  return summary(
    await workflows.setWorkflowStatusAction(editor(auth), { ...input, id: workflowId(value) })
  )
}
export const remove = (value: string) => workflows.deleteWorkflowAction({ id: workflowId(value) })
export const reorder = (input: z.infer<typeof workflowOrder>) =>
  workflows.reorderWorkflowsAction({ ids: input.ids.map(workflowId) })
export async function versions(value: string) {
  const row = await get(value)
  return workflows.listWorkflowVersionsAction({ workflowId: row.id })
}
export async function restore(
  auth: ApiAuthContext,
  value: string,
  version: string,
  input: z.infer<typeof import('./workflows-contract').workflowRestore> = {}
) {
  const versionId = parseTypeId<WorkflowVersionId>(
    version,
    'workflow_version',
    'workflow version ID'
  )
  return summary(
    await workflows.restoreWorkflowVersionAction(editor(auth), {
      ...input,
      workflowId: workflowId(value),
      versionId,
    })
  )
}
async function visible(auth: ApiAuthContext, value: string, thread: string) {
  const conversationId = parseTypeId<ConversationId>(thread, 'conversation', 'conversation ID')
  await assertConversationVisible(conversationId, serviceActorFromApiAuth(auth))
  return { workflowId: workflowId(value), conversationId }
}
export async function preview(auth: ApiAuthContext, value: string, conversationId: string) {
  return workflows.previewWorkflowAction(await visible(auth, value, conversationId))
}
export async function run(auth: ApiAuthContext, value: string, input: z.infer<typeof workflowRun>) {
  const result = await workflows.runWorkflowManuallyAction(
    await visible(auth, value, input.conversationId),
    { ...serviceActorFromApiAuth(auth), permissions: scopedPermissions(auth) }
  )
  if (!result.ok) {
    const messages = {
      not_live: 'This workflow is unavailable or paused.',
      locked: 'Another customer-facing workflow is active.',
      nothing_to_do: 'No workflow step could run on this conversation.',
    }
    throw new ConflictError('WORKFLOW_' + result.reason.toUpperCase(), messages[result.reason])
  }
  return result
}
