import { resource } from './resource'
import {
  workflowCreate,
  workflowPatch,
  workflowStatus,
  workflowRestore,
  workflowOrder,
  workflowRun,
  workflowWebhookSecret,
} from '../workflows-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const revisionErrors = {
  412: {
    description:
      'The workflow changed. Reload it and review your changes. Send the current status and updatedAt as revision in the request body.',
    content: {
      'application/json': {
        schema: z.object({
          error: z.object({ code: z.literal('REVISION_MISMATCH'), message: z.string() }),
        }),
      },
    },
  },
}
const lifecycle = z.enum(['draft', 'live', 'paused'])
const json = z.record(z.string(), z.unknown())
const runnable = z.object({
  id,
  name: z.string(),
  class: z.enum(['customer_facing', 'background']),
  triggerType: z.string(),
})
const workflow = runnable.extend({
  status: lifecycle,
  sortOrder: z.number().int(),
  createdBy: id.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
  archivedFields: z
    .array(z.object({ id: z.string(), label: z.string() }))
    .optional()
    .describe(
      'Archived fields the workflow uses, each labelled with its key. The workflow cannot go live until they are restored or replaced.'
    ),
})

const ticketUpdates =
  'Ticket triggers and dates also run background workflows on a ticket with no conversation. Steps that need a conversation are skipped there. For ticket.updated, set triggerSettings.ticketField to workspace.<key> or ticket_type.<typeId>.<key> to watch one field. Use ticket.new_value in conditions to match the new display value.'

const setField =
  'The set_field action uses field workspace.<key> or ticket_type.<typeId>.<key>. Use value.kind fixed with value.value, days with value.days (0 to 3650 from today; a date_time field gets that day at 09:00 in the office hours time zone), copy with value.field, or clear. Copies require matching types and option IDs. Empty sources and missing or mismatched tickets are skipped. Internal fields cannot be copied to customer-visible fields.'

const notifyTeammates =
  'The notify_teammates action requires conversation.note and message (1 to 500 characters, with workflow variables). Combine assignee: true (assigned team if unassigned), teamId and principalIds. Only teammates who can open the item receive it, once each, subject to preferences. Steps exceeding 25 recipients or 100 deliveries per workflow in a rolling hour are skipped.'

const dateReached =
  'The date.reached trigger uses triggerSettings.dateField (workspace.<key> or ticket_type.<typeId>.<key>) and dateDays (-3650 to 3650, default 0). Negative days run before the date, positive days after. Runs once per date at 09:00 in the office hours time zone, UTC by default. A date_time field runs at its own moment, or at the same local time in that zone when days are set.'

const dateRules =
  'On conversation.attr.<key> dates and date_time values, before, after and on take YYYY-MM-DD or an offset from today in whole days (-3650 to 3650). Use in_next_days with 1 to 3650 days including today. Today uses the workspace office hours time zone or UTC by default.'

resource('/workflows', 'Workflows', {
  get: { summary: 'List workflow summaries by priority', data: z.array(workflow) },
  post: {
    summary: 'Create a draft workflow',
    description: [dateRules, ticketUpdates, setField, notifyTeammates, dateReached].join(' '),
    body: workflowCreate,
    created: true,
    data: workflow,
  },
})
resource('/workflows/{workflowId}', 'Workflows', {
  get: {
    summary: 'Get a workflow including graph and trigger settings',
    description:
      'Requires both read:chat and read:settings. Use --show-secrets in the CLI to include the graph and trigger settings, which may contain private URLs.',
    data: workflow.extend({ graph: json, triggerSettings: json }),
  },
  patch: {
    summary: 'Edit a workflow and record a version',
    description: [dateRules, ticketUpdates, setField, notifyTeammates, dateReached].join(' '),
    body: workflowPatch,
    errors: revisionErrors,
    data: workflow,
  },
  delete: { summary: 'Delete a workflow, preserving run history', data: z.object({ id }) },
})
resource('/workflows/{workflowId}/status', 'Workflows', {
  put: {
    summary: 'Set a workflow to draft, live or paused',
    body: workflowStatus,
    errors: revisionErrors,
    data: workflow.extend({
      resumeWarning: z
        .union([
          z.object({
            code: z.literal('WORKFLOW_SETUP_REQUIRED'),
            choice: z.enum(['assign_team', 'apply_sla', 'add_tag', 'remove_tag', 'attribute']),
            message: z.string(),
          }),
          z.object({
            code: z.literal('WORKFLOW_OPTION_REQUIRED'),
            values: z.object({ field: z.string() }),
            message: z.string(),
          }),
        ])
        .optional(),
    }),
  },
})
resource('/workflows/order', 'Workflows', {
  put: {
    summary: 'Order workflows in one class',
    body: workflowOrder,
    data: z.object({ ids: z.array(id) }),
  },
})
resource('/workflows/{workflowId}/versions', 'Workflows', {
  get: {
    summary: 'List saved versions newest first',
    data: z.array(
      z.object({
        id,
        workflowId: id,
        name: z.string(),
        triggerType: z.string(),
        nodeCount: z.number(),
        edgeCount: z.number(),
        createdBy: id.nullable(),
        createdByName: z.string().nullable(),
        createdAt: z.string(),
      })
    ),
  },
})
resource('/workflows/{workflowId}/versions/{versionId}/restore', 'Workflows', {
  post: {
    summary: 'Restore a version without changing live status',
    description:
      'Supply the current status and updatedAt in revision to stop if the workflow has changed.',
    body: workflowRestore,
    errors: revisionErrors,
    optionalBody: true,
    data: workflow,
  },
})
resource('/workflows/{workflowId}/preview/{conversationId}', 'Workflows', {
  get: {
    summary: 'Trace a workflow against a visible conversation without side effects',
    description: 'Requires read:chat and all corresponding workspace permissions.',
    data: z.object({
      workflowId: id,
      workflowStatus: lifecycle,
      audienceConfigured: z.boolean(),
      audienceMatched: z.boolean(),
      trace: z.array(
        z.object({
          nodeId: z.string(),
          kind: z.string(),
          summary: z.string(),
          outcome: z.enum(['planned', 'parked', 'end']),
          skipReason: z.string().optional(),
        })
      ),
      finalStatus: z.enum(['completed', 'waiting', 'halted']),
    }),
  },
})
resource('/workflows/runnable', 'Workflows', {
  get: { summary: 'List live workflows available in the inbox', data: z.array(runnable) },
})
resource('/workflows/{workflowId}/run', 'Workflows', {
  post: {
    summary: 'Run a live workflow on a conversation, ignoring trigger filters',
    description:
      'This can send messages and webhooks. Like the inbox action it skips trigger targeting, audience and frequency limits. Preview first. Workflows with Set field require a personal key, write access to each target and workspace-wide read access to each copy source. Ticket fields also require access to the linked ticket.',
    body: workflowRun,
    data: z.object({ ok: z.literal(true), runId: id, state: z.string() }),
  },
})
resource('/workflows/webhook-secret', 'Workflows', {
  post: {
    summary: 'Get the signing secret for a workflow webhook destination',
    description:
      'Requires write:chat + write:settings and all corresponding workspace permissions.',
    body: workflowWebhookSecret,
    data: z.object({ secret: z.string() }),
  },
})
