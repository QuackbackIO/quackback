import type { z } from 'zod'
import type { ConversationId, SlaPolicyId } from '@quackback/ids'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { assertConversationVisible } from '../conversation/conversation-visibility'
import {
  listSlaPoliciesAction,
  updateSlaPolicyAction,
  archiveSlaPolicyAction,
  restoreSlaPolicyAction,
  removeConversationSlaAction,
} from '../sla/sla-management'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import type { slaPatch } from './sla-contract'

export {
  listSlaPoliciesAction,
  listSlaPolicyOptionsAction,
  getSlaOfficeHoursAction,
  createSlaPolicyAction,
} from '../sla/sla-management'

const policyId = (value: string) => parseTypeId<SlaPolicyId>(value, 'sla_policy', 'SLA policy ID')
export async function getPolicy(value: string) {
  const id = policyId(value)
  const policy = (await listSlaPoliciesAction()).find((p) => p.id === id)
  if (!policy) throw new NotFoundError('SLA_POLICY_NOT_FOUND', 'SLA policy not found')
  return policy
}
export async function editPolicy(value: string, input: z.infer<typeof slaPatch>) {
  const result = await updateSlaPolicyAction({ ...input, id: policyId(value) })
  if (!result.ok) throw new ConflictError(result.code, result.message)
  return getPolicy(value)
}
export async function archivePolicy(value: string) {
  const result = await archiveSlaPolicyAction({ id: policyId(value) })
  if (!result.ok)
    throw new ConflictError(
      result.code,
      'Remove the policy from live workflows before archiving. Get the policy to see usedByWorkflows.'
    )
  return { id: value, archived: true }
}
export async function restorePolicy(value: string) {
  await restoreSlaPolicyAction({ id: policyId(value) })
  return getPolicy(value)
}
export async function removeSla(auth: ApiAuthContext, value: string) {
  const conversationId = parseTypeId<ConversationId>(value, 'conversation', 'conversation ID')
  await assertConversationVisible(conversationId, serviceActorFromApiAuth(auth))
  return removeConversationSlaAction({ conversationId })
}
