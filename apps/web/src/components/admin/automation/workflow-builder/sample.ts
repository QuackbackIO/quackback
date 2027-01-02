import { workspaceDay } from '@/lib/shared/office-hours'
import { extractEmailAddress, splitRecipients } from '@/lib/shared/email-recipients'
import { matchInboundAddress } from '@/lib/shared/workflows/inbound-address'
import type { WorkflowRecipientDTO } from '@/lib/server/functions/channel-accounts'
import {
  evaluateCondition,
  type ConditionContext,
} from '@/lib/shared/workflows/condition.evaluator'
import { walkWorkflow, type WorkflowGraph, type WorkflowVisit } from '@/lib/shared/workflows/graph'
import {
  CONDITION_FIELD_META,
  findStepById,
  isConditionField,
  MESSAGE_CARRYING_TRIGGER_TYPES,
  stepPaths,
  treeToGraph,
  pathNeedsSetup,
  conditionNeedsSetup,
  type EntityLabels,
  type ConditionField,
  type GraphCondition,
  type TreeStep,
  type WorkflowTree,
} from '../workflow-graph'
import { writtenMoment } from '@/lib/shared/moment'
import { fieldTicketTypes } from '@/lib/shared/workflows/fields'
import { ticketSkip, type WorkflowSkipReason } from '@/lib/shared/workflows/skips'
import { missingAssignment } from './step-content'
import type { TriggerSettingsDraft } from './use-workflow-builder'

export type Example = Partial<Record<ConditionField, string>>
export type Target = { id: string; key: string }
export type SampleResult = {
  trace: (WorkflowVisit & { skipReason?: WorkflowSkipReason })[]
  status: 'filtered' | 'incomplete' | 'waiting' | 'completed' | 'halted'
  missed?: boolean
  filter?: GraphCondition | 'channels' | 'sendWindow'
}

function conditions(
  condition: GraphCondition,
  visit: (field: ConditionField, value: unknown) => void
) {
  if ('field' in condition) {
    if (isConditionField(condition.field))
      visit(
        condition.field,
        condition.op === 'eq' || condition.op === 'contains' ? condition.value : undefined
      )
    return
  }
  for (const child of [...(condition.all ?? []), ...(condition.any ?? [])]) conditions(child, visit)
}

/** Show only inputs used by this workflow. A path pre-fills straightforward
 * equalities, never forces a match past an earlier rule or a trigger filter. */
export function initialSample(
  tree: WorkflowTree,
  settings: TriggerSettingsDraft,
  target?: Target,
  triggerType = 'conversation.created',
  recipients: WorkflowRecipientDTO[] = [],
  timezone = 'UTC'
): Example {
  const sample: Example = { 'conversation.channel': settings.channels[0] ?? 'email' }
  function include(c: GraphCondition) {
    conditions(c, (field) => {
      sample[field] ??= ''
    })
  }
  function seed(c: GraphCondition) {
    if (conditionNeedsSetup(c)) return
    conditions(c, (field, value) => {
      if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string')
        sample[field] = String(value)
    })
  }
  if (settings.audience) {
    include(settings.audience as GraphCondition)
    seed(settings.audience as GraphCondition)
  }
  const scan = (steps: TreeStep[]) => {
    for (const step of steps) {
      if (
        step.kind === 'action' &&
        step.action.type === 'set_field' &&
        fieldTicketTypes(step.action).length
      )
        sample['ticket.type'] ??= ''
      if (step.kind === 'condition') include(step.condition)
      if (step.kind === 'branch') step.paths.forEach((p) => include(p.condition))
      stepPaths(step)?.forEach((path) => scan(path.steps))
    }
  }
  scan(tree.steps)
  const inbox = recipients.find((row) => row.platform)
  if (sample['conversation.inbound_address'] === '') {
    sample['conversation.inbound_address'] = inbox?.address ?? recipients[0]?.address ?? ''
  }
  if (settings.sendWindow) sample.office_hours ??= ''
  if (sample['conversation.status'] === '') sample['conversation.status'] = 'open'
  if (sample['conversation.priority'] === '') sample['conversation.priority'] = 'medium'
  if (sample.office_hours === '')
    sample.office_hours = settings.sendWindow === 'outside_office_hours' ? 'false' : 'true'
  if (target) {
    const found = findStepById(tree, target.id)
    const hops = [...(found?.location.path ?? []), { branchId: target.id, pathKey: target.key }]
    for (const hop of hops) {
      const step = findStepById(tree, hop.branchId)?.step
      if (step?.kind !== 'branch') continue
      const index = step.paths.findIndex((p) => p.key === hop.pathKey)
      const path = step.paths[index]
      if (!path) continue
      if (!path.otherwise) {
        seed(path.condition)
        continue
      }
      // Try real choices, never skip earlier paths in the evaluator. If the
      // fallback is unreachable the receipt will show which rule won.
      const earlier = step.paths.slice(0, index)
      const reachesFallback = (example: Example) => {
        const ctx = sampleContext(triggerType, example, timezone)
        return (
          !failedFilter(settings, ctx) && earlier.every((p) => !evaluateCondition(p.condition, ctx))
        )
      }
      if (reachesFallback(sample)) continue
      const fields = new Set<ConditionField>()
      for (const p of earlier) conditions(p.condition, (field) => fields.add(field))
      for (const field of fields) {
        const meta = CONDITION_FIELD_META[field]
        const options =
          field === 'conversation.inbound_address'
            ? recipients.map((row) => row.address)
            : meta?.kind === 'boolean'
              ? ['true', 'false']
              : (meta?.options?.map((o) => o.value) ?? [''])
        const choice = options.find((value) => reachesFallback({ ...sample, [field]: value }))
        if (choice !== undefined) {
          sample[field] = choice
          break
        }
      }
    }
  }
  return sample
}

const list = (text = '') =>
  text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export function sampleMailboxes(addresses: string) {
  return splitRecipients(addresses)
    .map(extractEmailAddress)
    .filter((value): value is string => !!value)
}

export type SampleRecipient = WorkflowRecipientDTO & { header: 'to' | 'cc' | 'forwarded' }

/** Only use recipients supplied in the sample. A real transport may also
 * supply an envelope destination, but a typed To/Cc does not imply one.
 * Undefined means there is no address to test. Null means none matched. */
export function matchSampleRecipient(
  to: string,
  cc: string,
  options: WorkflowRecipientDTO[]
): SampleRecipient | null | undefined {
  const toNames = sampleMailboxes(to)
  const ccNames = sampleMailboxes(cc)
  if (!toNames.length && !ccNames.length) return undefined
  const selected = matchInboundAddress(
    toNames,
    ccNames,
    options.filter((row) => !row.platform).map((row) => row.address)
  )
  const row =
    options.find((r) => r.address === selected) ??
    options.find((r) => r.platform && (toNames.includes(r.address) || ccNames.includes(r.address)))
  if (!row) return null
  return { ...row, header: toNames.includes(row.address) ? 'to' : 'cc' }
}

export function sampleContext(
  triggerType: string,
  values: Example,
  timezone = 'UTC',
  at = new Date(),
  moments: readonly string[] = []
): ConditionContext {
  const attrs = (prefix: string) =>
    Object.fromEntries(
      Object.entries(values)
        .filter(([key, value]) => key.startsWith(prefix) && value !== '')
        .map(([key, value]) => [
          key.slice(prefix.length),
          value === 'true' || value === 'false' ? value === 'true' : value,
        ])
    )
  const carriesMessage = (MESSAGE_CARRYING_TRIGGER_TYPES as readonly string[]).includes(triggerType)
  return {
    conversation: {
      channel: values['conversation.channel'] ?? 'email',
      inboundAddress:
        values['conversation.channel'] !== 'email' && values['conversation.channel']
          ? null
          : values['conversation.inbound_address'] || null,
      status: values['conversation.status'] || 'open',
      priority: values['conversation.priority'] || 'medium',
      tagIds: list(values['conversation.tags']),
      waitingMinutes: values['conversation.waiting_minutes']
        ? Number(values['conversation.waiting_minutes'])
        : null,
      assignedTeamId: values['conversation.team'] || null,
      attributes: attrs('conversation.attr.'),
    },
    person: {
      email: values['person.email'] || null,
      country: values['person.country'] || null,
      locale: values['person.locale'] || null,
      plan: values['person.plan'] || null,
      segmentIds: list(values['person.segments']),
      attributes: attrs('person.attr.'),
    },
    company: { attributes: attrs('company.attr.') },
    ticket:
      triggerType.startsWith('ticket.') || values['ticket.type']
        ? { typeId: values['ticket.type'] || null }
        : null,
    ...(triggerType === 'ticket.updated' && {
      ticketNewValue: values['ticket.new_value'] || null,
    }),
    today: workspaceDay(timezone, at),
    // As in a live run, a value that is no moment has no day.
    momentDays: Object.fromEntries(
      moments.map((key) => {
        const moment = writtenMoment(values[`conversation.attr.${key}`])
        return [key, moment ? workspaceDay(timezone, new Date(moment)) : '']
      })
    ),
    officeHours: values.office_hours !== 'false',
    csatRating: values['csat.rating'] ? Number(values['csat.rating']) : null,
    message: carriesMessage
      ? {
          body: values['message.body'] ?? '',
          senderType: values['message.sender'] === 'agent' ? 'agent' : 'visitor',
        }
      : null,
  }
}

function failedFilter(
  settings: TriggerSettingsDraft,
  ctx: ConditionContext
): SampleResult['filter'] {
  const { channel } = ctx.conversation
  if (settings.channels.length && !(channel && settings.channels.includes(channel)))
    return 'channels'
  if (
    (settings.sendWindow === 'inside_office_hours' && !ctx.officeHours) ||
    (settings.sendWindow === 'outside_office_hours' && ctx.officeHours)
  )
    return 'sendWindow'
  const audience = settings.audience as GraphCondition | undefined
  if (audience && !evaluateCondition(audience, ctx)) {
    // An AND group fails on its first false term. An OR group fails as a whole.
    return ('all' in audience && audience.all?.find((c) => !evaluateCondition(c, ctx))) || audience
  }
}

/** Runs the same pure planner as the dispatcher against a made-up first
 * event. Never calls the executor, acquires locks or creates a run. */
export function runSample(
  tree: WorkflowTree,
  settings: TriggerSettingsDraft,
  ctx: ConditionContext,
  issues: ReadonlyMap<string, unknown>,
  target?: Target,
  labels: EntityLabels = {}
): SampleResult {
  if (issues.has('trigger-audience') || !tree.steps.length)
    return { trace: [], status: 'incomplete' }
  const filter = failedFilter(settings, ctx)
  if (filter) return { trace: [], status: 'filtered', filter }
  const trace: SampleResult['trace'] = []
  let ticket = ctx.ticket
  // Client graph ids are plain strings. The walker never opens database entities.
  const result = walkWorkflow(treeToGraph(tree) as WorkflowGraph, ctx, undefined, trace)
  for (const [index, visit] of trace.entries()) {
    const step = findStepById(tree, visit.nodeId)?.step
    if (!issues.has(visit.nodeId)) {
      if (step?.kind === 'action') {
        const skip = ticketSkip(step.action, ticket) ?? missingAssignment(step.action, labels)
        if (skip) visit.skipReason = skip
        if (step.action.type === 'convert_to_ticket')
          ticket ??= { typeId: step.action.ticketTypeId || labels.defaultTicketTypeId || null }
      }
      continue
    }
    if (step?.kind === 'branch') {
      const matched = step.paths.findIndex((p) => p.key === visit.branchKey)
      const incomplete = step.paths.findIndex(pathNeedsSetup)
      if (matched !== -1 && incomplete > matched) continue
      // The planner assumes an empty condition is true. Stop before
      // claiming a match when an unfinished earlier rule can change it.
      return { trace: [...trace.slice(0, index), { nodeId: visit.nodeId }], status: 'incomplete' }
    }
    return { trace: trace.slice(0, index + 1), status: 'incomplete' }
  }
  return {
    trace,
    // A sample has no committed answer with which to choose the next path.
    status: result.status === 'refresh' ? 'incomplete' : result.status,
    missed: !!target && !trace.some((v) => v.nodeId === target.id && v.branchKey === target.key),
  }
}
