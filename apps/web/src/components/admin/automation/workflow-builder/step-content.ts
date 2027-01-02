/**
 * Card copy for the workflow step list: eyebrow, title, tone, chips, and
 * trigger sections. Shared with the inspector so a step reads the same
 * in both places.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'
import {
  ACTION_MESSAGES,
  actionSummary,
  BLOCK_STEP_MESSAGES,
  durationPhrase,
  frequencyCapSummary,
  OPERATOR_MESSAGES,
  PRIORITY_MESSAGES,
  RATING_EMOJI,
  RATING_KEYS,
  TRIGGER_CHANNELS,
  CONDITION_OPTION_MESSAGES,
  VALUELESS_OPERATORS,
  blockBodyPreview,
  collectDataSummary,
  collectReplySummary,
  conditionSummary,
  conditionToDraft,
  countSteps,
  isBlockBodyEmpty,
  isNeedsSetupRef,
  resolveConditionField,
  sendWindowSummary,
  waitSummary,
  snoozeUntilLabel,
  type ActionType,
  type AttributeFieldDef,
  type PersonCompanyAttributeFieldDef,
  type BlockStepKind,
  type EntityLabels,
  type FrequencyCap,
  type GraphAction,
  type GraphCondition,
  type KeyedPath,
  type SendWindow,
  pathLabel,
  type TreeStep,
} from '../workflow-graph'
import { relativeDayLabel } from '../../conversation/date-rule-input'
import { ACTION_EDITOR_MESSAGES } from './inspector/messages'
import { WORKFLOW_SKIPS } from '../workflow-messages'
import { truncate } from '@/lib/shared/utils/string'
import { ASSISTANT_WAIT_MINUTES_WHEN_AUTO_CLOSE_OFF } from '@/lib/shared/workflows/abandoned-auto-close'

export type Tone = 'amber' | 'violet' | 'green' | 'blue' | 'pink'

/** Icon lookup key: the trigger, a step kind, (for actions) the action type,
 *  or (for conversational blocks) the block kind. */
export type IconKey = 'trigger' | 'condition' | 'branch' | 'wait' | ActionType | BlockStepKind

export interface ChipData {
  label: string
  tone?: Tone
  /** Long warn chips (Let Quackback AI escalate) wrap inside the card. */
  wrap?: boolean
}

export interface StepSectionData {
  label: string
  chips: ChipData[]
}

export interface StepNodeData {
  stepId: string
  eyebrow: string
  title: string
  icon: IconKey
  tone: Tone
  chips?: ChipData[]
  meta?: string
  sections?: StepSectionData[]
  startTag?: boolean
  warn: boolean
  warning?: string
  selected: boolean
  /** False only for the trigger — every other step card can be removed. */
  deletable: boolean
  /** Fan-out cards: steps nested in their paths, for delete confirmation. */
  nestedCount?: number
}

export interface RulePart {
  text: string
  bold?: boolean
}

export interface StepContentContext {
  intl: IntlShape
  labels: EntityLabels
  stepIssues: ReadonlyMap<string, unknown>
  selectedId: string | null
  /** Minutes until a silent Quackback AI park escalates (engine: 10, or auto-close waitMinutes). */
  assistantEscalateMinutes?: number
}

export const ACTION_TONE: Record<ActionType, Tone> = {
  assign_agent: 'green',
  assign_team: 'green',
  add_tag: 'green',
  remove_tag: 'green',
  set_priority: 'green',
  apply_sla: 'green',
  set_field: 'green',
  set_attribute: 'green',
  snooze: 'amber',
  close: 'blue',
  reopen: 'blue',
  add_note: 'green',
  set_ticket_status: 'green',
  convert_to_ticket: 'blue',
  send_webhook: 'green',
  notify_teammates: 'green',
  notify_team: 'green',
  post_to_chat: 'green',
  post_status_incident: 'blue',
  snooze_status_incident: 'amber',
  add_status_incident_update: 'green',
}

/** The step cards' fixed words, shared by the canvas and the step list. */
export const CARD_MESSAGES = {
  condition: { id: 'admin.automation.builder.card.condition', defaultMessage: 'Condition' },
  continueIf: { id: 'admin.automation.builder.card.continueIf', defaultMessage: 'Continue if…' },
  branchFirstMatch: {
    id: 'admin.automation.builder.card.branchFirstMatch',
    defaultMessage: 'Branch · first match',
  },
  paths: {
    id: 'admin.automation.builder.card.paths',
    defaultMessage: '{count, plural, one {# path} other {# paths}}',
  },
  pathsEvaluated: {
    id: 'admin.automation.builder.card.pathsEvaluated',
    defaultMessage:
      '{count, plural, one {# path · evaluated top to bottom} other {# paths · evaluated top to bottom}}',
  },
  evaluatedTopToBottom: {
    id: 'admin.automation.builder.card.evaluatedTopToBottom',
    defaultMessage: 'Evaluated top to bottom',
  },
  wait: { id: 'admin.automation.workflows.wait', defaultMessage: 'Wait' },
  action: { id: 'admin.automation.builder.card.action', defaultMessage: 'Action' },
  message: { id: 'admin.automation.builder.card.message', defaultMessage: 'Message' },
  step: { id: 'admin.automation.builder.card.step', defaultMessage: 'Step' },
  trigger: { id: 'admin.automation.builder.card.trigger', defaultMessage: 'Trigger' },
  endsWorkflow: {
    id: 'admin.automation.builder.card.endsWorkflow',
    defaultMessage: 'Ends the workflow',
  },
  reactivates: {
    id: 'admin.automation.builder.card.reactivates',
    defaultMessage: 'Reactivates the conversation',
  },
  ticketIntakeForm: {
    id: 'admin.automation.builder.card.ticketIntakeForm',
    defaultMessage: 'Ticket intake form',
  },
  replyTimeSample: {
    id: 'admin.automation.builder.card.replyTimeSample',
    defaultMessage: 'We’re online, typically replies in under an hour.',
  },
  composerHint: {
    id: 'admin.automation.builder.card.composerHint',
    defaultMessage: 'Composer hint: “Choose an option above”',
  },
  escalates: {
    id: 'automation.workflows.letQuinn.escalate',
    defaultMessage: "Escalates after {duration} if the AI agent can't reply",
  },
  allChannels: { id: 'admin.automation.builder.card.allChannels', defaultMessage: 'All channels' },
  channels: { id: 'admin.automation.builder.card.channels', defaultMessage: 'Channels' },
  frequencyCap: {
    id: 'admin.automation.builder.card.frequencyCap',
    defaultMessage: 'Frequency cap',
  },
  audience: { id: 'admin.automation.builder.card.audience', defaultMessage: 'Audience' },
  sendWindow: { id: 'admin.automation.builder.card.sendWindow', defaultMessage: 'Send window' },
  noConditions: {
    id: 'admin.automation.builder.card.noConditions',
    defaultMessage: 'No conditions · matches everything',
  },
  if: { id: 'admin.automation.builder.card.if', defaultMessage: 'If' },
  yes: { id: 'admin.automation.graph.summary.yes', defaultMessage: 'yes' },
  no: { id: 'admin.automation.graph.summary.no', defaultMessage: 'no' },
  chooseTeammate: {
    id: 'admin.automation.builder.card.chooseTeammate',
    defaultMessage: 'Choose a teammate…',
  },
  chooseTeam: { id: 'admin.automation.builder.card.chooseTeam', defaultMessage: 'Choose a team…' },
  chooseTag: { id: 'admin.automation.builder.card.chooseTag', defaultMessage: 'Choose a tag…' },
  chooseSla: {
    id: 'admin.automation.builder.card.chooseSla',
    defaultMessage: 'Choose an SLA policy…',
  },
  chooseAttribute: {
    id: 'admin.automation.graph.summary.chooseAttribute',
    defaultMessage: 'Choose an attribute…',
  },
  forDuration: {
    id: 'admin.automation.builder.card.forDuration',
    defaultMessage: 'For {duration}',
  },
  untilReply: {
    id: 'admin.automation.graph.summary.snoozeUntilReplyShort',
    defaultMessage: 'Until they reply',
  },
  writeNote: { id: 'admin.automation.builder.card.writeNote', defaultMessage: 'Write a note…' },
  chooseStatus: {
    id: 'admin.automation.builder.card.chooseStatus',
    defaultMessage: 'Choose a status…',
  },
  setUrl: { id: 'admin.automation.builder.card.setUrl', defaultMessage: 'Set a URL…' },
  chooseTeammates: {
    id: 'admin.automation.builder.card.chooseTeammates',
    defaultMessage: 'Choose teammates…',
  },
  chooseChannel: {
    id: 'admin.automation.builder.card.chooseChannel',
    defaultMessage: 'Choose a channel…',
  },
  writeUpdate: {
    id: 'admin.automation.builder.card.writeUpdate',
    defaultMessage: 'Write an update…',
  },
} satisfies Record<string, MessageDescriptor>

/** Minutes as a short unit ("10 min") in the page language. */
export function assistantEscalatePhrase(intl: IntlShape, minutes: number): string {
  return intl.formatNumber(minutes, { style: 'unit', unit: 'minute', unitDisplay: 'short' })
}

export function missingAssignment(action: GraphAction, labels: EntityLabels) {
  if (action.type === 'notify_teammates') {
    if (action.teamId && labels.missingAssignmentIds?.has(action.teamId))
      return 'assignment_skipped:missing_team'
    if (action.principalIds?.some((id) => labels.missingAssignmentIds?.has(id)))
      return 'assignment_skipped:missing_agent'
  }
  if (
    action.type === 'assign_agent' &&
    action.principalId &&
    labels.missingAssignmentIds?.has(action.principalId) &&
    labels.members?.has(action.principalId) === false
  )
    return 'assignment_skipped:missing_agent'
  if (
    action.type === 'assign_team' &&
    action.teamId &&
    labels.missingAssignmentIds?.has(action.teamId) &&
    labels.teams?.has(action.teamId) === false
  )
    return 'assignment_skipped:missing_team'
}

/** Ref -> display name, tolerant of an unset or needs-setup-template ref. */
export function named(
  id: string,
  lookup: ReadonlyMap<string, string> | undefined,
  missing: string
): string {
  if (!id || isNeedsSetupRef(id)) return missing
  return lookup ? (lookup.get(id) ?? id) : '…'
}

function actionChips(intl: IntlShape, action: GraphAction, labels: EntityLabels): ChipData[] {
  const t = (message: MessageDescriptor, values?: Record<string, string | number>) =>
    intl.formatMessage(message, values)
  switch (action.type) {
    case 'assign_agent':
      return [{ label: named(action.principalId, labels.members, t(CARD_MESSAGES.chooseTeammate)) }]
    case 'assign_team':
      return [{ label: named(action.teamId, labels.teams, t(CARD_MESSAGES.chooseTeam)) }]
    case 'add_tag':
    case 'remove_tag':
      return [{ label: named(action.tagId, labels.tags, t(CARD_MESSAGES.chooseTag)) }]
    case 'set_priority':
      return [
        {
          label: t(PRIORITY_MESSAGES[action.priority]),
          tone: action.priority === 'high' || action.priority === 'urgent' ? 'amber' : undefined,
        },
      ]
    case 'apply_sla':
      return [{ label: named(action.policyId, labels.slaPolicies, t(CARD_MESSAGES.chooseSla)) }]
    case 'set_field': {
      const name = (field: string) => labels.ticketFields?.get(field) ?? (field || '…')
      const chips = [{ label: name(action.field) }]
      const { value } = action
      if (value.kind === 'days' && Number.isFinite(value.days))
        chips.push({ label: relativeDayLabel(intl, value.days) })
      if (value.kind === 'copy') chips.push({ label: `← ${name(value.field)}` })
      if (value.kind === 'clear') chips.push({ label: t(ACTION_EDITOR_MESSAGES.clear) })
      return chips
    }
    case 'set_attribute':
      return [{ label: action.key || t(CARD_MESSAGES.chooseAttribute) }]
    case 'snooze':
      return [
        {
          label:
            'seconds' in action
              ? t(CARD_MESSAGES.forDuration, { duration: durationPhrase(intl, action.seconds) })
              : action.untilIso
                ? snoozeUntilLabel(action.untilIso, labels)
                : t(CARD_MESSAGES.untilReply),
        },
      ]
    case 'add_note':
      return [
        {
          label: action.body.trim() ? truncate(action.body.trim(), 40) : t(CARD_MESSAGES.writeNote),
        },
      ]
    case 'set_ticket_status':
      return [
        { label: named(action.statusId, labels.ticketStatuses, t(CARD_MESSAGES.chooseStatus)) },
      ]
    case 'send_webhook':
      return [{ label: action.url ? truncate(action.url, 40) : t(CARD_MESSAGES.setUrl) }]
    case 'notify_teammates':
      return [{ label: actionSummary(intl, action, labels) }]
    case 'notify_team':
      return action.principalIds.length > 0
        ? action.principalIds.map((id) => ({ label: named(id, labels.members, '…') }))
        : [{ label: t(CARD_MESSAGES.chooseTeammates) }]
    case 'post_to_chat':
      return [{ label: action.channelId || t(CARD_MESSAGES.chooseChannel) }]
    case 'snooze_status_incident':
      return [
        {
          label: t(CARD_MESSAGES.forDuration, {
            duration: durationPhrase(intl, action.minutes * 60),
          }),
        },
      ]
    case 'add_status_incident_update':
      return [
        {
          label: action.body.trim()
            ? truncate(action.body.trim(), 40)
            : t(CARD_MESSAGES.writeUpdate),
        },
      ]
    case 'close':
    case 'reopen':
    case 'convert_to_ticket':
    case 'post_status_incident':
      return []
  }
}

export function buildStepNodeData(step: TreeStep, ctx: StepContentContext): StepNodeData {
  const intl = ctx.intl
  const t = (message: MessageDescriptor, values?: Record<string, string | number>) =>
    intl.formatMessage(message, values)
  const base = {
    stepId: step.id,
    warn: ctx.stepIssues.has(step.id),
    selected: ctx.selectedId === step.id,
    deletable: true,
  }
  switch (step.kind) {
    case 'condition':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.condition),
        title: t(CARD_MESSAGES.continueIf),
        icon: 'condition',
        tone: 'violet',
        meta: conditionSummary(
          intl,
          step.condition,
          ctx.labels.attributes,
          ctx.labels.teams,
          ctx.labels.personAttributes,
          ctx.labels.companyAttributes,
          ctx.labels.ticketTypes
        ),
      }
    case 'branch': {
      const n = step.paths.length
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.branchFirstMatch),
        title: t(CARD_MESSAGES.paths, { count: n }),
        icon: 'branch',
        tone: 'violet',
        meta: t(CARD_MESSAGES.evaluatedTopToBottom),
        nestedCount: step.paths.reduce((sum, p) => sum + countSteps(p.steps), 0),
      }
    }
    case 'wait':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.wait),
        title: waitSummary(intl, step.seconds),
        icon: 'wait',
        tone: 'amber',
      }
    case 'action': {
      const missing = missingAssignment(step.action, ctx.labels)
      return {
        ...base,
        warning: missing && t(WORKFLOW_SKIPS[missing]),
        eyebrow: t(CARD_MESSAGES.action),
        title: t(ACTION_MESSAGES[step.action.type]),
        icon: step.action.type,
        tone: ACTION_TONE[step.action.type],
        chips: actionChips(intl, step.action, ctx.labels),
        meta:
          step.action.type === 'close'
            ? t(CARD_MESSAGES.endsWorkflow)
            : step.action.type === 'reopen'
              ? t(CARD_MESSAGES.reactivates)
              : undefined,
      }
    }
    case 'message':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.message),
        icon: 'message',
        tone: 'pink',
        meta: blockBodyPreview(ctx.intl, step.body),
      }
    case 'send_ticket_form':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.send_ticket_form),
        icon: 'send_ticket_form',
        tone: 'pink',
        meta: isBlockBodyEmpty(step.body)
          ? t(CARD_MESSAGES.ticketIntakeForm)
          : blockBodyPreview(ctx.intl, step.body),
      }
    case 'show_reply_time':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.show_reply_time),
        icon: 'show_reply_time',
        tone: 'pink',
        meta: t(CARD_MESSAGES.replyTimeSample),
      }
    case 'disable_composer':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.disable_composer),
        icon: 'disable_composer',
        tone: 'pink',
        meta: t(CARD_MESSAGES.composerHint),
      }
    case 'let_assistant_answer':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.step),
        title: t(BLOCK_STEP_MESSAGES.let_assistant_answer),
        icon: 'let_assistant_answer',
        tone: 'pink',
        chips: [
          {
            label: t(CARD_MESSAGES.escalates, {
              duration: assistantEscalatePhrase(
                intl,
                ctx.assistantEscalateMinutes ?? ASSISTANT_WAIT_MINUTES_WHEN_AUTO_CLOSE_OFF
              ),
            }),
            tone: 'amber',
            wrap: true,
          },
        ],
        nestedCount: step.paths.reduce((sum, p) => sum + countSteps(p.steps), 0),
      }
    case 'reply_buttons':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.reply_buttons),
        icon: 'reply_buttons',
        tone: 'pink',
        meta: blockBodyPreview(ctx.intl, step.body),
        chips: step.paths.map((p) => ({ label: p.label })),
        nestedCount: step.paths.reduce((sum, p) => sum + countSteps(p.steps), 0),
      }
    case 'collect_data':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.collect_data),
        icon: 'collect_data',
        tone: 'pink',
        meta: collectDataSummary(intl, step, ctx.labels.attributes),
      }
    case 'collect_reply':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.collect_reply),
        icon: 'collect_reply',
        tone: 'pink',
        meta: collectReplySummary(intl, step, ctx.labels.attributes),
      }
    case 'request_csat':
      return {
        ...base,
        eyebrow: t(CARD_MESSAGES.message),
        title: t(BLOCK_STEP_MESSAGES.request_csat),
        icon: 'request_csat',
        tone: 'pink',
        meta: RATING_KEYS.map((k) => RATING_EMOJI[k]).join(' '),
        nestedCount: step.paths.reduce((sum, p) => sum + countSteps(p.steps), 0),
      }
  }
}

const TRIGGER_CHANNEL_LABELS = new Map(TRIGGER_CHANNELS.map((c) => [c.value, c.label]))

function isAudienceConfigured(condition: GraphCondition | undefined): condition is GraphCondition {
  return condition !== undefined && Object.keys(condition).length > 0
}

function triggerSections(
  intl: IntlShape,
  channels: string[],
  frequencyCap: FrequencyCap | undefined,
  audience: GraphCondition | undefined,
  sendWindow: SendWindow | undefined,
  labels: EntityLabels = {}
): StepSectionData[] {
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const channelChips: ChipData[] = channels.length
    ? channels.map((c) => {
        const message = CONDITION_OPTION_MESSAGES[`conversation.channel:${c}`]
        return { label: message ? t(message) : (TRIGGER_CHANNEL_LABELS.get(c) ?? c) }
      })
    : [{ label: t(CARD_MESSAGES.allChannels) }]
  const sections: StepSectionData[] = [
    { label: t(CARD_MESSAGES.channels), chips: channelChips },
    {
      label: t(CARD_MESSAGES.frequencyCap),
      chips: [{ label: frequencyCapSummary(intl, frequencyCap) }],
    },
  ]
  if (isAudienceConfigured(audience)) {
    sections.push({
      label: t(CARD_MESSAGES.audience),
      chips: [
        {
          label: ('all' in audience && audience.all?.length === 2 && !audience.any?.length
            ? audience.all
            : [audience]
          )
            .map((condition) =>
              conditionSummary(
                intl,
                condition,
                labels.attributes,
                labels.teams,
                labels.personAttributes,
                labels.companyAttributes,
                labels.ticketTypes
              )
            )
            .join(' · '),
        },
      ],
    })
  }
  if (sendWindow && sendWindow !== 'any') {
    sections.push({
      label: t(CARD_MESSAGES.sendWindow),
      chips: [{ label: sendWindowSummary(intl, sendWindow) }],
    })
  }
  return sections
}

export function buildTriggerNodeData(
  triggerId: string,
  triggerLabel: string,
  channels: string[],
  frequencyCap: FrequencyCap | undefined,
  audience: GraphCondition | undefined,
  sendWindow: SendWindow | undefined,
  ctx: StepContentContext
): StepNodeData {
  const t = (message: MessageDescriptor) => ctx.intl.formatMessage(message)
  return {
    stepId: triggerId,
    eyebrow: t(CARD_MESSAGES.trigger),
    title: triggerLabel,
    icon: 'trigger',
    tone: 'amber',
    startTag: true,
    sections: triggerSections(ctx.intl, channels, frequencyCap, audience, sendWindow, ctx.labels),
    warn: false,
    deletable: false,
    selected: ctx.selectedId === triggerId,
  }
}

/** Bold-highlighted rule-pill copy for one branch path's condition. */
export function describeBranchPath(
  intl: IntlShape,
  condition: GraphCondition,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  teams: ReadonlyMap<string, string> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  ticketTypes: ReadonlyMap<string, string> = new Map()
): RulePart[] {
  const draft = conditionToDraft(condition)
  if (draft.kind === 'advanced') {
    return [
      {
        text: conditionSummary(
          intl,
          condition,
          attributes,
          teams,
          personAttributes,
          companyAttributes,
          ticketTypes
        ),
      },
    ]
  }
  if (draft.rules.length === 0) {
    return [{ text: intl.formatMessage(CARD_MESSAGES.noConditions) }]
  }
  if (draft.rules.length > 1) {
    return [
      {
        text: conditionSummary(
          intl,
          condition,
          attributes,
          teams,
          personAttributes,
          companyAttributes,
          ticketTypes
        ),
      },
    ]
  }

  const rule = draft.rules[0]!
  const meta = resolveConditionField(
    intl,
    rule.field,
    attributes,
    teams,
    personAttributes,
    companyAttributes,
    ticketTypes
  )
  const op = intl.formatMessage(OPERATOR_MESSAGES[rule.op])
  const ifWord = `${intl.formatMessage(CARD_MESSAGES.if)} `
  if (VALUELESS_OPERATORS.has(rule.op)) {
    return [{ text: ifWord }, { text: meta.label, bold: true }, { text: ` ${op}` }]
  }
  let value = rule.value
  if (meta.kind === 'choice') {
    value = meta.options?.find((o) => o.value === rule.value)?.label ?? rule.value
  } else if (meta.kind === 'boolean') {
    value = intl.formatMessage(rule.value === 'true' ? CARD_MESSAGES.yes : CARD_MESSAGES.no)
  } else if (meta.kind === 'list' && meta.options) {
    const ids = rule.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    value = ids.map((id) => meta.options!.find((o) => o.value === id)?.label ?? id).join(', ')
  }
  return [
    { text: ifWord },
    { text: meta.label, bold: true },
    { text: ` ${op} ` },
    { text: value || '…', bold: true },
  ]
}

/** Tab label for one fan-out path. Branch paths describe their condition;
 *  button/rating/outcome paths just name the choice. */
export function fanPathLabel(step: TreeStep, path: KeyedPath, ctx: StepContentContext): string {
  if (step.kind !== 'branch') return pathLabel(ctx.intl, step, path)
  const branchPath = step.paths.find((p) => p.key === path.key)
  if (!branchPath) return path.label
  const joined = describeBranchPath(
    ctx.intl,
    branchPath.condition,
    ctx.labels.attributes,
    ctx.labels.teams,
    ctx.labels.personAttributes,
    ctx.labels.companyAttributes,
    ctx.labels.ticketTypes
  )
    .map((part) => part.text)
    .join('')
  return joined || path.label
}
