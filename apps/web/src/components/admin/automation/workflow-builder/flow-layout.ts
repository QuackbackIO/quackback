/**
 * Pure graph -> React Flow layout for the fullscreen workflow builder canvas
 * (support platform §4.6). Mirrors the auto-layout algorithm from the
 * approved design's reference implementation (flow-canvas.js): a linear
 * trunk from the trigger down to (and including) a branch step, with each
 * branch path fanned out as its own column below a "rule" pill node.
 * Workflows without a branch render as a single centered column.
 *
 * Generalizes the reference (which only handles one level of branching) to
 * our tree model's actual invariant: any lane (the trunk, or a branch path)
 * may itself end in a nested branch, recursively. Column widths are measured
 * bottom-up so a lane with a wide subtree gets proportionally more horizontal
 * room, and every lane's own steps stay centered above its children.
 *
 * No React/RF imports here on purpose: canvas.tsx feeds this output straight
 * into ReactFlow's `nodes`/`edges` props, but every function below is a plain
 * data transform, exercised directly by flow-layout.test.ts.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'
import {
  ACTION_MESSAGES,
  BLOCK_STEP_MESSAGES,
  pathLabel,
  durationPhrase,
  frequencyCapSummary,
  PATH_LETTERS,
  PRIORITY_MESSAGES,
  RATING_EMOJI,
  RATING_KEYS,
  TRIGGER_CHANNELS,
  CONDITION_OPTION_MESSAGES,
  blockBodyPreview,
  collectDataSummary,
  collectReplySummary,
  conditionSummary,
  countSteps,
  isBlockBodyEmpty,
  sendWindowSummary,
  stepPaths,
  waitSummary,
  snoozeUntilLabel,
  type AttributeFieldDef,
  type PersonCompanyAttributeFieldDef,
  type EntityLabels,
  type FrequencyCap,
  type GraphAction,
  type GraphCondition,
  type KeyedPath,
  type SendWindow,
  type StepLocation,
  type TreeStep,
  type WorkflowTree,
} from '../workflow-graph'
import { truncate } from '@/lib/shared/utils/string'
import { ASSISTANT_WAIT_MINUTES_WHEN_AUTO_CLOSE_OFF } from '@/lib/shared/workflows/abandoned-auto-close'
import {
  CARD_MESSAGES,
  ACTION_TONE,
  assistantEscalatePhrase,
  describeBranchPath,
  named,
  type ChipData,
  type IconKey,
  type RulePart,
  type StepNodeData as ContentStepNodeData,
  type StepSectionData,
  type Tone,
} from './step-content'

export { ACTION_TONE, describeBranchPath }
export type { ChipData, IconKey, RulePart, StepSectionData, Tone }

// ---------------------------------------------------------------------------
// Layout constants (pixel values, matching the design's reference layout)
// ---------------------------------------------------------------------------

export const COLW = 300
export const GAPX = 70
export const EDGE_GAP = 44
const RULE_GAP = 8
const RULE_H = 96
// The trigger card is the only node with more than one section (Channels,
// Frequency cap always; Audience/Send window only when configured — see
// triggerSections) — bumped from the single-section height (172) by roughly
// one more row (label + chips + the inter-section gap) per section beyond
// the first, so the auto-layout doesn't crowd the card below it regardless
// of how many of the (up to 4) sections are actually showing.
const NODE_H_SECTION_BASE = 172
const NODE_H_SECTION_ROW = 44
const NODE_H_PLAIN = 88

/** The trigger card's height for auto-layout purposes, given how many
 *  sections it's actually showing (2 when Audience/Send window are both
 *  unconfigured, up to 4 when both are set) — see the constants' doc above. */
function triggerCardHeight(sectionCount: number): number {
  return NODE_H_SECTION_BASE + Math.max(0, sectionCount - 1) * NODE_H_SECTION_ROW
}

// ---------------------------------------------------------------------------
// Node / edge data shapes. Structurally compatible with @xyflow/react's
// `Node<Data, Type>` / `Edge<Data>` so canvas.tsx can hand these arrays
// straight to <ReactFlow nodes=.../edges=.../>.
// ---------------------------------------------------------------------------

export interface StepNodeData extends ContentStepNodeData, Record<string, unknown> {}

export interface RuleNodeData extends Record<string, unknown> {
  badge: string
  name: string
  parts: RulePart[]
}

export interface AddNodeData extends Record<string, unknown> {
  insertion: { location: StepLocation; index: number }
}

export type EndNodeData = Record<string, never>

export interface FlowPosition {
  x: number
  y: number
}

export interface FlowStepNode {
  id: string
  type: 'step'
  position: FlowPosition
  draggable: true
  data: StepNodeData
}
export interface FlowRuleNode {
  id: string
  type: 'rule'
  position: FlowPosition
  draggable: true
  data: RuleNodeData
}
export interface FlowAddNode {
  id: string
  type: 'add'
  position: FlowPosition
  draggable: false
  data: AddNodeData
}
export interface FlowEndNode {
  id: string
  type: 'end'
  position: FlowPosition
  draggable: false
  data: EndNodeData
}

export type FlowNode = FlowStepNode | FlowRuleNode | FlowAddNode | FlowEndNode

export interface FlowEdgeData extends Record<string, unknown> {
  insertion?: { location: StepLocation; index: number }
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  type: 'plus'
  data: FlowEdgeData
}

export interface FlowLayoutInput {
  tree: WorkflowTree
  /** Display label for the trigger step (from triggerLabel()). */
  triggerLabel: string
  /** Raw channel keys from the trigger settings draft. */
  triggerChannels: string[]
  /** The trigger's per-person run cap, from the trigger settings draft
   *  (undefined/'unlimited' both render as "No limit"). */
  triggerFrequencyCap?: FrequencyCap
  /** The trigger's audience condition, from the trigger settings draft — a
   *  configured audience surfaces its own chip, same "presence shows up"
   *  treatment as channels/frequencyCap (an unconfigured one shows nothing,
   *  not an "Everyone" chip, to keep the common case's card uncluttered). */
  triggerAudience?: GraphCondition
  /** The trigger's office-hours restriction, from the trigger settings draft
   *  — 'any'/unset shows no chip, same presence-only treatment as
   *  triggerAudience. */
  triggerSendWindow?: SendWindow
  intl: IntlShape
  labels: EntityLabels
  stepIssues: ReadonlyMap<string, unknown>
  selectedId: string | null
  /** Minutes until a silent Quackback AI park escalates (engine: 10, or auto-close waitMinutes). */
  assistantEscalateMinutes?: number
}

// ---------------------------------------------------------------------------
// Column-width measurement (bottom-up) and pixel conversion
// ---------------------------------------------------------------------------

/** Number of COLW-wide columns a lane needs: 1, unless it ends in a fan-out
 *  step (branch, or a conversational block that spawns paths — reply_buttons/
 *  request_csat/let_assistant_answer), in which case it's the sum of its
 *  paths' widths (each at least 1). */
export function laneWidth(steps: TreeStep[]): number {
  const last = steps[steps.length - 1]
  const paths = last ? stepPaths(last) : null
  if (paths) {
    const total = paths.reduce((sum, p) => sum + laneWidth(p.steps), 0)
    return Math.max(1, total)
  }
  return 1
}

function spanWidthPx(span: number): number {
  return span * COLW + (span - 1) * GAPX
}

/** The centered x for a COLW-wide card within `span` contiguous columns
 *  starting at column `colStart`. */
function centeredX(colStart: number, span: number): number {
  return colStart * (COLW + GAPX) + (spanWidthPx(span) - COLW) / 2
}

// ---------------------------------------------------------------------------
// Node id helpers (stable across re-layouts as long as branch ids / path
// keys are stable, which the tree model guarantees).
// ---------------------------------------------------------------------------

function locationKey(location: StepLocation): string {
  return location.path.length === 0
    ? '$root'
    : location.path.map((hop) => `${hop.branchId}::${hop.pathKey}`).join('>>')
}

export function ruleNodeId(location: StepLocation): string {
  return `rule:${locationKey(location)}`
}
export function addNodeId(location: StepLocation): string {
  return `add:${locationKey(location)}`
}
export function endNodeId(location: StepLocation): string {
  return `end:${locationKey(location)}`
}

// ---------------------------------------------------------------------------
// Per-step card content (eyebrow/title/tone/chips/meta)
// ---------------------------------------------------------------------------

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
    case 'set_ticket_due_date':
      return [
        {
          label:
            'seconds' in action
              ? t(CARD_MESSAGES.dueIn, { duration: durationPhrase(intl, action.seconds) })
              : action.dueAtIso
                ? snoozeUntilLabel(action.dueAtIso, labels)
                : t(CARD_MESSAGES.clearDue),
        },
      ]
    case 'add_ticket_watcher':
      return [{ label: named(action.principalId, labels.members, 'Choose a teammate…') }]
    case 'send_webhook':
      return [{ label: action.url ? truncate(action.url, 40) : t(CARD_MESSAGES.setUrl) }]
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

function buildStepNodeData(
  step: TreeStep,
  ctx: Pick<
    FlowLayoutInput,
    'intl' | 'labels' | 'stepIssues' | 'selectedId' | 'assistantEscalateMinutes'
  >
): StepNodeData {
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
        meta: t(CARD_MESSAGES.pathsEvaluated, { count: n }),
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
    case 'action':
      return {
        ...base,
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
    // ── Conversational block kinds (Phase C, slice C-5) ───────────────────
    // Every card previews the customer-visible content per the design
    // brief's "a message that happens to be interactive": a body excerpt,
    // button labels as chips, or an emoji row — never just a config summary.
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

/** Whether `condition` is configured at all — `{}` (the unset/"matches
 *  everything" shape trigger-editor.tsx drops back to a missing key on
 *  write) never earns an Audience chip, same presence-only treatment
 *  frequencyCap's 'unlimited' gets by NOT earning a chip... except
 *  frequencyCap/Channels always show a section (with a "no-op" label);
 *  Audience/Send window instead omit the section entirely when unconfigured
 *  — seeded workflows (the overwhelming majority, with neither set) keep the
 *  original 2-section card unchanged. */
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
          label: conditionSummary(
            intl,
            audience,
            labels.attributes,
            labels.teams,
            labels.personAttributes,
            labels.companyAttributes,
            labels.ticketTypes
          ),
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

/** Rule-pill copy for one fan-out path, per kind: a branch path describes its
 *  condition (unchanged, via describeBranchPath); reply_buttons/request_csat/
 *  let_assistant_answer paths have no condition to evaluate — their pill just
 *  names the button/rating/outcome, matching the design brief's "button
 *  paths labeled by button text; escalation edge labeled". */
function fanPathParts(
  intl: IntlShape,
  step: TreeStep,
  path: KeyedPath,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  teams: ReadonlyMap<string, string> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  ticketTypes: ReadonlyMap<string, string> = new Map()
): RulePart[] {
  if (step.kind === 'branch') {
    const branchPath = step.paths.find((p) => p.key === path.key)
    return branchPath
      ? describeBranchPath(
          intl,
          branchPath.condition,
          attributes,
          teams,
          personAttributes,
          companyAttributes,
          ticketTypes
        )
      : []
  }
  if (step.kind === 'reply_buttons') return [{ text: `“${path.label}”`, bold: true }]
  return [{ text: pathLabel(intl, step, path), bold: true }]
}

// ---------------------------------------------------------------------------
// Recursive layout
// ---------------------------------------------------------------------------

interface LayoutAccumulator {
  nodes: FlowNode[]
  edges: FlowEdge[]
}

function pushEdge(
  acc: LayoutAccumulator,
  source: string,
  target: string,
  insertion?: { location: StepLocation; index: number }
): void {
  acc.edges.push({
    id: `e:${source}->${target}`,
    source,
    target,
    type: 'plus',
    data: { insertion },
  })
}

function emitLane(
  acc: LayoutAccumulator,
  input: FlowLayoutInput,
  steps: TreeStep[],
  colStart: number,
  span: number,
  y: number,
  location: StepLocation,
  parentId: string
): void {
  let prevId = parentId
  let cursorY = y

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    const x = centeredX(colStart, span)
    const stepNode: FlowStepNode = {
      id: step.id,
      type: 'step',
      position: { x, y: cursorY },
      draggable: true,
      data: buildStepNodeData(step, input),
    }
    acc.nodes.push(stepNode)
    pushEdge(acc, prevId, step.id, { location, index: i })
    prevId = step.id
    cursorY += NODE_H_PLAIN + EDGE_GAP

    const fan = stepPaths(step)
    if (fan) {
      const widths = fan.map((p) => laneWidth(p.steps))
      let colCursor = colStart
      const ruleY = cursorY + RULE_GAP
      for (let pi = 0; pi < fan.length; pi++) {
        const path = fan[pi]!
        const pSpan = widths[pi]!
        const childLocation: StepLocation = {
          path: [...location.path, { branchId: step.id, pathKey: path.key }],
        }
        const ruleId = ruleNodeId(childLocation)
        const ruleNode: FlowRuleNode = {
          id: ruleId,
          type: 'rule',
          position: { x: centeredX(colCursor, pSpan), y: ruleY },
          draggable: true,
          data: {
            badge: PATH_LETTERS[pi] ?? String(pi + 1),
            name: pathLabel(input.intl, step, path),
            parts: fanPathParts(
              input.intl,
              step,
              path,
              input.labels.attributes,
              input.labels.teams,
              input.labels.personAttributes,
              input.labels.companyAttributes,
              input.labels.ticketTypes
            ),
          },
        }
        acc.nodes.push(ruleNode)
        pushEdge(acc, step.id, ruleId)
        emitLane(
          acc,
          input,
          path.steps,
          colCursor,
          pSpan,
          ruleY + RULE_H + EDGE_GAP,
          childLocation,
          ruleId
        )
        colCursor += pSpan
      }
      return // a fan-out step is always the last step of its lane; no trailing tail
    }
  }

  // Lane ended without a branch (including an empty lane): a trailing
  // "Add step" node, or an "End" marker if the last step closes the
  // conversation.
  const last = steps[steps.length - 1]
  const closesHere = !!last && last.kind === 'action' && last.action.type === 'close'
  const tailX = centeredX(colStart, span)
  if (closesHere) {
    const id = endNodeId(location)
    const node: FlowEndNode = {
      id,
      type: 'end',
      position: { x: tailX, y: cursorY },
      draggable: false,
      data: {},
    }
    acc.nodes.push(node)
    pushEdge(acc, prevId, id)
  } else {
    const id = addNodeId(location)
    const node: FlowAddNode = {
      id,
      type: 'add',
      position: { x: tailX, y: cursorY },
      draggable: false,
      data: { insertion: { location, index: steps.length } },
    }
    acc.nodes.push(node)
    pushEdge(acc, prevId, id, { location, index: steps.length })
  }
}

function computeLayout(input: FlowLayoutInput): LayoutAccumulator {
  const acc: LayoutAccumulator = { nodes: [], edges: [] }
  const rootSpan = laneWidth(input.tree.steps)
  const triggerId = input.tree.triggerId
  const sections = triggerSections(
    input.intl,
    input.triggerChannels,
    input.triggerFrequencyCap,
    input.triggerAudience,
    input.triggerSendWindow,
    input.labels
  )
  acc.nodes.push({
    id: triggerId,
    type: 'step',
    position: { x: centeredX(0, rootSpan), y: 22 },
    draggable: true,
    data: {
      stepId: triggerId,
      eyebrow: input.intl.formatMessage(CARD_MESSAGES.trigger),
      title: input.triggerLabel,
      icon: 'trigger',
      tone: 'amber',
      startTag: true,
      sections,
      warn: false,
      deletable: false,
      selected: input.selectedId === triggerId,
    },
  })
  emitLane(
    acc,
    input,
    input.tree.steps,
    0,
    rootSpan,
    22 + triggerCardHeight(sections.length) + EDGE_GAP,
    { path: [] },
    triggerId
  )
  return acc
}

/** React Flow nodes for the current tree: trigger, every step (recursing
 *  into nested branch paths), a rule pill per path, and a trailing
 *  add/end node per leaf lane. Positions are fully derived from the tree —
 *  callers should replace their node state wholesale on every tree change. */
export function buildFlowNodes(input: FlowLayoutInput): FlowNode[] {
  return computeLayout(input).nodes
}

/** React Flow edges for the current tree, each smoothstep edge carrying an
 *  `insertion` descriptor for the midpoint "+" button (absent only for the
 *  branch -> rule-pill edges, which have no insertion point of their own). */
export function buildFlowEdges(input: FlowLayoutInput): FlowEdge[] {
  return computeLayout(input).edges
}
