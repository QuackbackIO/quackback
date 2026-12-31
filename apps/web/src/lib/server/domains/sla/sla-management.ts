import type { z } from 'zod'
import {
  isValidTypeId,
  type OfficeHoursId,
  type SlaPolicyId,
  type ConversationId,
} from '@quackback/ids'
import type { createSchema, updateSchema } from './sla-input'
import { slaTargetsSummary } from '@/lib/shared/conversation/sla'
import type { SlaPolicy, Workflow } from '@/lib/server/db'
import {
  createSlaPolicy,
  getSlaPolicy,
  listSlaPolicies,
  listSlaPoliciesIncludingArchived,
  restoreSlaPolicy,
  softDeleteSlaPolicy,
  updateSlaPolicy,
} from '@/lib/server/domains/sla/sla-policy.service'
import { removeSlaFromConversation } from '@/lib/server/domains/sla/sla.service'
import { listWorkflows } from '@/lib/server/domains/workflows/workflow.service'
import { getOfficeHoursSchedule } from '@/lib/server/domains/settings/settings.office-hours'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'

/** A workflow that applies a policy, as listed on rows and in-use warnings. */
export interface SlaWorkflowRef {
  id: string
  name: string
  status: string
}

/**
 * Workflows whose graph contains an Apply-SLA action referencing the policy.
 * Deliberately defensive over the stored JSON: a malformed graph just never
 * matches.
 */
export function workflowsReferencingPolicy(
  workflows: Pick<Workflow, 'id' | 'name' | 'status' | 'graph'>[],
  policyId: string
): SlaWorkflowRef[] {
  return workflows
    .filter((w) => {
      const nodes = (w.graph as { nodes?: unknown } | null)?.nodes
      if (!Array.isArray(nodes)) return false
      return nodes.some((node) => {
        const action = (node as { action?: { type?: string; policyId?: string } } | null)?.action
        return action?.type === 'apply_sla' && action.policyId === policyId
      })
    })
    .map((w) => ({ id: w.id, name: w.name, status: w.status }))
}

export interface SlaPolicyDTO {
  id: string
  name: string
  firstResponseTargetSecs: number | null
  nextResponseTargetSecs: number | null
  timeToCloseTargetSecs: number | null
  /** Ticket-side TTR clock target; null = the policy doesn't track TTR. */
  timeToResolveTargetSecs: number | null
  pauseOnSnooze: boolean
  /** Ticket twin of pauseOnSnooze: pause TTR in a 'pending'-category status. */
  pauseOnPending: boolean
  officeHoursScheduleId: string | null
  /** Archive timestamp (the domain's soft-delete); null while live. */
  archivedAt: string | null
  createdAt: string
  updatedAt: string
  usedByWorkflows: SlaWorkflowRef[]
}

function serializePolicy(p: SlaPolicy, usedByWorkflows: SlaWorkflowRef[]): SlaPolicyDTO {
  return {
    id: p.id,
    name: p.name,
    firstResponseTargetSecs: p.firstResponseTargetSecs,
    nextResponseTargetSecs: p.nextResponseTargetSecs,
    timeToCloseTargetSecs: p.timeToCloseTargetSecs,
    timeToResolveTargetSecs: p.timeToResolveTargetSecs,
    pauseOnSnooze: p.pauseOnSnooze,
    pauseOnPending: p.pauseOnPending,
    officeHoursScheduleId: p.officeHoursScheduleId,
    archivedAt: p.deletedAt ? p.deletedAt.toISOString() : null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    usedByWorkflows,
  }
}

export interface SlaPolicyOption {
  id: string
  name: string
  targetsSummary: string
  /** Whether the policy sets a time-to-resolve target — the Apply-SLA picker's
   *  'ticket' target flags policies without one (applySlaToTicket no-ops on
   *  them, so picking one there would silently do nothing). */
  hasTimeToResolveTarget: boolean
}

export type UpdateSlaPolicyResult =
  { ok: true } | { ok: false; code: 'TARGET_REMOVAL'; message: string }

export type ArchiveSlaPolicyResult =
  { ok: true } | { ok: false; code: 'SLA_IN_USE'; workflows: { id: string; name: string }[] }

/** undefined = unchanged, null = clear to 24/7, otherwise a validated id. */
function parseScheduleId(v: string | null | undefined): OfficeHoursId | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (!isValidTypeId(v, 'office_hours'))
    throw new ValidationError('INVALID_OFFICE_HOURS_ID', 'Invalid office-hours schedule id')
  return v as OfficeHoursId
}

const TARGET_KEYS = [
  'firstResponseTargetSecs',
  'nextResponseTargetSecs',
  'timeToCloseTargetSecs',
  'timeToResolveTargetSecs',
] as const

export async function listSlaPoliciesAction(): Promise<SlaPolicyDTO[]> {
  const [policies, workflows] = await Promise.all([
    listSlaPoliciesIncludingArchived(),
    listWorkflows(),
  ])
  return policies.map((p) => serializePolicy(p, workflowsReferencingPolicy(workflows, p.id)))
}

export async function listSlaPolicyOptionsAction(): Promise<SlaPolicyOption[]> {
  return (await listSlaPolicies()).map((p) => ({
    id: p.id,
    name: p.name,
    targetsSummary: slaTargetsSummary(p),
    hasTimeToResolveTarget: p.timeToResolveTargetSecs != null,
  }))
}

export async function getSlaOfficeHoursAction(): Promise<{ officeHoursEnabled: boolean }> {
  const schedule = await getOfficeHoursSchedule()
  return { officeHoursEnabled: schedule.enabled }
}

export async function createSlaPolicyAction(
  data: z.infer<typeof createSchema>
): Promise<SlaPolicyDTO> {
  const created = await createSlaPolicy({
    name: data.name,
    firstResponseTargetSecs: data.firstResponseTargetSecs ?? null,
    nextResponseTargetSecs: data.nextResponseTargetSecs ?? null,
    timeToCloseTargetSecs: data.timeToCloseTargetSecs ?? null,
    timeToResolveTargetSecs: data.timeToResolveTargetSecs ?? null,
    pauseOnSnooze: data.pauseOnSnooze,
    pauseOnPending: data.pauseOnPending,
    officeHoursScheduleId: parseScheduleId(data.officeHoursScheduleId) ?? null,
  })
  return serializePolicy(created, [])
}

export async function updateSlaPolicyAction(
  data: z.infer<typeof updateSchema>
): Promise<UpdateSlaPolicyResult> {
  const id = data.id as SlaPolicyId
  // getSlaPolicy is live-only, so an archived policy can't be edited.
  const existing = await getSlaPolicy(id)
  if (!existing) throw new NotFoundError('SLA_POLICY_NOT_FOUND', 'SLA policy not found')
  // Targets may be added or changed, never removed once set (matching the
  // "edits apply to new conversations only" contract).
  const removed = TARGET_KEYS.filter((k) => existing[k] != null && data[k] === null)
  if (removed.length > 0) {
    return {
      ok: false,
      code: 'TARGET_REMOVAL',
      message: 'Targets can be changed but not removed once set',
    }
  }
  await updateSlaPolicy(id, {
    name: data.name,
    firstResponseTargetSecs: data.firstResponseTargetSecs,
    nextResponseTargetSecs: data.nextResponseTargetSecs,
    timeToCloseTargetSecs: data.timeToCloseTargetSecs,
    timeToResolveTargetSecs: data.timeToResolveTargetSecs,
    pauseOnSnooze: data.pauseOnSnooze,
    pauseOnPending: data.pauseOnPending,
    officeHoursScheduleId: parseScheduleId(data.officeHoursScheduleId),
  })
  return { ok: true }
}

export async function archiveSlaPolicyAction(data: {
  id: string
}): Promise<ArchiveSlaPolicyResult> {
  const references = workflowsReferencingPolicy(await listWorkflows(), data.id)
  const live = references.filter((w) => w.status === 'live')
  if (live.length > 0) {
    return {
      ok: false,
      code: 'SLA_IN_USE',
      workflows: live.map(({ id, name }) => ({ id, name })),
    }
  }
  await softDeleteSlaPolicy(data.id as SlaPolicyId)
  return { ok: true }
}

export async function restoreSlaPolicyAction(data: { id: string }): Promise<{ ok: true }> {
  await restoreSlaPolicy(data.id as SlaPolicyId)
  return { ok: true }
}

export async function removeConversationSlaAction(data: {
  conversationId: ConversationId
}): Promise<{ ok: true; removed: boolean }> {
  const row = await removeSlaFromConversation(data.conversationId as ConversationId)
  if (row) {
    // Broadcast the fresh agent DTO so other open inboxes drop the chip; the
    // publish helper strips the (now-null anyway) SLA from the visitor copy.
    const { conversationToDTO } =
      await import('@/lib/server/domains/conversation/conversation.query')
    const { publishConversationUpdate } =
      await import('@/lib/server/realtime/conversation-channels')
    await publishConversationUpdate(row.id, await conversationToDTO(row, 'agent'))
  }
  return { ok: true, removed: !!row }
}
