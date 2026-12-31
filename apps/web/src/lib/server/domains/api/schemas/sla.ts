import { resource } from './resource'
import { slaCreate, slaPatch } from '../sla-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'

const target = z.number().int().nullable()
const policy = z.object({
  id,
  name: z.string(),
  firstResponseTargetSecs: target,
  nextResponseTargetSecs: target,
  timeToCloseTargetSecs: target,
  timeToResolveTargetSecs: target,
  pauseOnSnooze: z.boolean(),
  pauseOnPending: z.boolean(),
  officeHoursScheduleId: id.nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  usedByWorkflows: z.array(z.object({ id, name: z.string(), status: z.string() })),
})

resource('/sla-policies', 'Tickets', {
  get: {
    summary: 'List active and archived SLA policies with workflow usage',
    data: z.array(policy),
  },
  post: {
    summary: 'Create an SLA policy with at least one target in seconds',
    body: slaCreate,
    created: true,
    data: policy,
  },
})
resource('/sla-policies/options', 'Tickets', {
  get: {
    summary: 'List active policy options for workflows',
    data: z.array(
      z.object({
        id,
        name: z.string(),
        targetsSummary: z.string(),
        hasTimeToResolveTarget: z.boolean(),
      })
    ),
  },
})
resource('/sla-policies/office-hours', 'Tickets', {
  get: {
    summary: 'Check if the workspace office-hours schedule is enabled',
    data: z.object({ officeHoursEnabled: z.boolean() }),
  },
})
resource('/sla-policies/{policyId}', 'Tickets', {
  get: { summary: 'Show SLA targets and workflow references', data: policy },
  patch: {
    summary: 'Change SLA targets for future applications',
    description: 'Existing targets cannot be removed. Durations are in seconds.',
    body: slaPatch,
    data: policy,
  },
  delete: {
    summary: 'Archive an SLA policy after detaching it from live workflows',
    data: z.object({ id, archived: z.literal(true) }),
  },
})
resource('/sla-policies/{policyId}/restore', 'Tickets', {
  post: { summary: 'Restore an archived policy', data: policy },
})
resource('/conversations/{conversationId}/sla', 'Conversations', {
  delete: {
    summary: 'Remove the active SLA from a visible conversation',
    data: z.object({ ok: z.literal(true), removed: z.boolean() }),
  },
})
