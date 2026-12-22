/**
 * Server functions for SLA policies (support platform §4.6): the settings
 * page's CRUD + archive lifecycle over the shipped domain service, the picker
 * options feed for the workflow builder, and the manual remove-SLA agent
 * action. Management is gated on sla.manage; the picker and removal reuse the
 * conversation permissions agents already hold. Archive is blocked while any
 * LIVE workflow still applies the policy (the result lists them); update may
 * add or change targets but never remove one (edits only affect future
 * applications — applied clocks are snapshotted).
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { ConversationId } from '@quackback/ids'
import { requireAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createSchema, updateSchema } from '@/lib/server/domains/sla/sla-input'
import * as policies from '@/lib/server/domains/sla/sla-management'
import type {
  SlaPolicyDTO,
  SlaPolicyOption,
  UpdateSlaPolicyResult,
  ArchiveSlaPolicyResult,
} from '@/lib/server/domains/sla/sla-management'
export type {
  SlaPolicyDTO,
  SlaPolicyOption,
  UpdateSlaPolicyResult,
  ArchiveSlaPolicyResult,
  SlaWorkflowRef,
} from '@/lib/server/domains/sla/sla-management'
const idSchema = z.object({ id: z.string() })

/** Full policy list (live + archived) with per-policy workflow references. */
export const listSlaPoliciesFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<SlaPolicyDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.listSlaPoliciesAction()
  }
)

/** Live policies for the workflow canvas's Apply-SLA picker. */
export const listSlaPolicyOptionsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<SlaPolicyOption[]> => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    return policies.listSlaPolicyOptionsAction()
  }
)

/** Whether the workspace office-hours schedule (the settings blob, the same
 *  source Messenger and the workflows condition read) is enabled — the policy
 *  editor's "which clock do these targets run on" hint. */
export const getSlaOfficeHoursFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ officeHoursEnabled: boolean }> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.getSlaOfficeHoursAction()
  }
)

export const createSlaPolicyFn = createServerFn({ method: 'POST' })
  .validator(createSchema)
  .handler(async ({ data }): Promise<SlaPolicyDTO> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.createSlaPolicyAction(data)
  })

export const updateSlaPolicyFn = createServerFn({ method: 'POST' })
  .validator(updateSchema)
  .handler(async ({ data }): Promise<UpdateSlaPolicyResult> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.updateSlaPolicyAction(data)
  })

/** Archive (soft-delete) a policy; blocked while a LIVE workflow applies it.
 *  Archived policies stay on already-applied conversations and in reports. */
export const archiveSlaPolicyFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<ArchiveSlaPolicyResult> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.archiveSlaPolicyAction(data)
  })

export const restoreSlaPolicyFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    await requireAuth({ permission: PERMISSIONS.SLA_MANAGE })
    return policies.restoreSlaPolicyAction(data)
  })

/** Agent action: remove the active SLA from a conversation (overflow menu). */
export const removeConversationSlaFn = createServerFn({ method: 'POST' })
  .validator(z.object({ conversationId: z.string() }))
  .handler(async ({ data }): Promise<{ ok: true; removed: boolean }> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    // A conversation outside the caller's view is NotFound, and keeps its SLA.
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    return policies.removeConversationSlaAction({
      conversationId: data.conversationId as ConversationId,
    })
  })
