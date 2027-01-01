/**
 * The workflow Action executor (support platform §4.6, Slice 3; Phase C
 * conversational block layer, slice C-1). ONE `applyAction(action, ctx)` runs a
 * single action against a conversation, shared by macros ("a bundle of actions
 * with no trigger") and the workflow engine (a bundle of actions with a trigger +
 * conditions). Keeping the catalogue in one place means a new action is wired
 * once and both surfaces get it.
 *
 * Each action is an independent unit that dispatches to the existing conversation
 * services and returns an ActionResult (a short label of what happened, null
 * label = a deferred no-op; blockMessageId set only for a block-sending action).
 * It THROWS on failure so the caller owns the policy: macros apply best-effort
 * (catch + skip). Workflows record the error and decide whether to proceed.
 *
 * `set_attribute` writes through the shared domain writer, with provenance
 * derived from the actor by default: a macro runs as the invoking agent (src
 * teammate), the engine's service actor records src workflow. `src` can override
 * that default — the graph walker's collect_data/collect_reply resume path
 * stamps src 'customer' explicitly, since those writes are customer-authored
 * even though they execute under the engine's service actor.
 *
 * Block-sending (`send_block`) posts an assistant-persona message through the
 * SAME write path Quackback AI's own replies use (conversation.service.ts's
 * appendAssistantReply) — reused, not duplicated — with the resolved rich body
 * (variables interpolated server-side; see workflow-variables.ts +
 * lib/shared/workflows/interpolate.ts) as contentJson and an honest plain-text
 * fallback as content, plus the metadata.block payload the DTO projects.
 * `let_assistant_answer` hands the turn to Quackback AI via the same out-of-band seam
 * sendVisitorMessage uses for an ordinary customer message
 * (assistant.orchestrator's runAssistantTurnForConversation) — see that case's
 * comment for why it's a dynamic import. `record_csat` writes through
 * conversation.service.ts's recordCsat (amendment 1: latest-wins, not a
 * parallel system) — the engine calls this action with the conversation's
 * VISITOR as the actor (recordCsat requires the caller to BE the visitor),
 * never the run's own service actor.
 *
 * `add_note` posts an agent-only internal note through the SAME write path a
 * teammate's note button uses (conversation.service.ts's addAgentNote) —
 * reused, not hand-rolled — authored by the assistant's service principal
 * (ensureAssistantPrincipal, the same identity send_block posts as) rather
 * than the engine's principalId-less service actor, since addAgentNote's
 * inserted row needs a real principal to attribute the note to. Loop safety:
 * addAgentNote fires message.note_created same as a human-authored note, but
 * the actor threaded through here stays `principalType: 'service'`
 * (workflowActor(), workflow.engine.ts) and event-trigger.ts's
 * message.note_created mapping does NOT set `allowServiceActor` — so
 * dispatchWorkflowTrigger's automated-actor gate blocks a workflow's own
 * add_note from ever re-triggering a note-triggered workflow. Plain text v1
 * (bounded by MAX_CONVERSATION_MESSAGE_LENGTH at the schema, workflow.schemas.ts)
 * — no rich body / mentions yet.
 *
 * `set_ticket_status` resolves the conversation's linked CUSTOMER ticket
 * (getLinkedCustomerTicket, the same join the unified detail panel reads) and
 * calls the tickets domain's setTicketStatus with a locally widened actor
 * (ticketActionActor). Workflows check the link before starting a write.
 * Loop safety: setTicketStatus fires ticket.status_changed,
 * and event-trigger.ts's mapping for it does NOT set `allowServiceActor`, so
 * the human-actor gate blocks this action from ever re-triggering a
 * ticket.status_changed workflow. `convert_to_ticket` is a no-op success
 * ('already a ticket') when the conversation already has a linked customer
 * ticket; otherwise it creates one (title from the conversation's subject or
 * its first visitor message, requester the conversation's visitor) via the
 * tickets domain's createTicketCore. The new ticket and its link commit
 * together. The link checks ticket creation and conversation scope. Both are
 * class-agnostic fire-and-continue side effects, like close/add_note.
 */
import type {
  ConversationId,
  PrincipalId,
  TeamId,
  ConversationTagId,
  SlaPolicyId,
  TicketId,
  ConversationMessageId,
  TicketStatusId,
  TicketTypeId,
  IntegrationId,
  WorkflowId,
} from '@quackback/ids'
import type {
  StatusIncidentStatus,
  Conversation,
  ConversationPriority,
  WorkflowBlockPayload,
  WorkflowBlockButtonOption,
  WorkflowBlockAttributeOption,
  Principal,
  TranslatedFromMetadata,
  Transaction,
} from '@/lib/server/db'
import {
  db,
  eq,
  and,
  asc,
  isNull,
  conversations,
  ticketConversations,
  conversationMessages,
  INTERACTIVE_BLOCK_KINDS,
  CSAT_FACES,
} from '@/lib/server/db'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { Actor } from '@/lib/server/policy/types'
import type { ConversationAttributeSource } from '@/lib/shared/conversation/attribute-values'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { notifyTeammates } from './workflow-notification'
import type { NotifyTeammatesAction, SetFieldAction } from './workflow.schemas'
import type { Owners } from './workflow-assignment'
import type { TeamSkip, TeamWatch } from '../conversation/routing/team-watch'
import { TICKET_ACTION_PERMISSIONS } from './workflow-actor-permissions'

import * as conversationService from '@/lib/server/domains/conversation/conversation.service'
import * as tagService from '@/lib/server/domains/conversation/conversation-tag.service'
import { loadConversationForWrite } from '@/lib/server/domains/conversation/conversation-visibility'
import { applySlaToConversation } from '@/lib/server/domains/sla/sla.service'
import { applySlaToTicket } from '@/lib/server/domains/sla/ticket-sla.service'
import {
  CUSTOMER_ATTRIBUTE_LOCKED_CODE,
  setConversationAttribute,
} from '@/lib/server/domains/conversation-attributes/set-attribute.service'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'
import {
  isConversationRated,
  isCsatAlreadyRequested,
  mayAskForCsat,
} from '@/lib/server/domains/conversation/csat-request.service'
import { resolveWorkflowVariables, type WorkflowVariables } from './workflow-variables'
import { lockConversation } from './workflow-lock-order'
import { logRunEvent } from './workflow-run-events'
import type { AssistantWait } from './workflow-wait-queue'
import { WorkflowRequestOutcomeUnknown } from './workflow-failure'
import { translateBlockForSend } from './workflow-translation'
import { interpolateTiptapContent } from '@/lib/shared/workflows/interpolate'
import { tiptapJsonToText } from '@/lib/server/markdown-tiptap'
import { queueWorkflowBlock } from './workflow-email-queue'
import { logger } from '@/lib/server/logger'
import {
  DEFAULT_REPLY_TIME,
  resolveReplyTime,
  type ReplyTime,
} from '@/lib/shared/widget/reply-time'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import * as ticketService from '@/lib/server/domains/tickets/ticket.service'
import {
  resolveTicketTypeForCreate,
  resolveCategoryDefaultType,
} from '@/lib/server/domains/tickets/ticket-type.service'
import { getLinkedCustomerTicket } from '@/lib/server/domains/inbox/inbox.query'

const log = logger.child({ component: 'workflow-action-executor' })

function ticketActionActor(actor: Actor): Actor {
  if (actor.principalType !== 'service') return actor
  return boundedServiceActor(
    new Set([...(actor.permissions ?? []), ...TICKET_ACTION_PERMISSIONS]),
    actor.principalId
  )
}

/**
 * The actor for finding a conversation's paired ticket: a workspace-wide
 * service actor with no permissions. The lookup is a system read, so a macro
 * run by a scoped teammate still finds a pair it cannot see. `convert_to_ticket`
 * then reports "already a ticket" instead of filing a second one, and
 * `set_ticket_status` reaches the writer, which checks the run's own actor.
 */
const LINKED_TICKET_LOOKUP_ACTOR: Actor = boundedServiceActor(new Set())

async function linkedTicketId({ conversationId, onTarget }: WorkflowContext) {
  if (!onTarget)
    return (await getLinkedCustomerTicket(conversationId, LINKED_TICKET_LOOKUP_ACTOR))?.id

  // A conversion or manual link takes the same conversation lock first.
  return db.transaction(async (tx) => {
    await lockConversation(tx, conversationId)
    const [link] = await tx
      .select({ id: ticketConversations.ticketId })
      .from(ticketConversations)
      .where(
        and(
          eq(ticketConversations.conversationId, conversationId),
          eq(ticketConversations.ticketType, 'customer')
        )
      )
    await onTarget(tx, link ? null : 'no_ticket')
    return link?.id
  })
}

/** send_block's own dependencies, pre-resolved once for an entire plan (SF8
 *  perf fix) rather than re-fetched per action: workflow.engine.ts's
 *  applyPlanAndSettle resolves both in parallel exactly once, BEFORE its
 *  action loop, when the plan contains at least one send_block — mirroring
 *  the resolve-once ConditionContext pattern already used for the walk
 *  itself — and threads the result through every applyAction call in that
 *  plan via WorkflowContext.resolvedBlockDeps. Without this, N chained
 *  send_block actions in one plan (a common shape: message, then buttons, ...)
 *  cost ~3N queries (ensureAssistantPrincipal + resolveWorkflowVariables's own
 *  two reads) instead of 3. */
export interface ResolvedBlockDeps {
  variables: WorkflowVariables
  assistant: Principal
  /** Set when the run translates its messages and the customer reads another
   *  language than the main one (workflow-translation-language.ts). */
  translation?: BlockTranslationTarget | null
}

/** The language a translating run sends its blocks in. */
export interface BlockTranslationTarget {
  workflowId: WorkflowId
  /** The main language: the language blocks are written in. */
  sourceLocale: string
  targetLocale: string
}

/** What an action runs against: the target conversation + the acting principal
 *  (the teammate for a macro, a workflow service actor for the engine — or,
 *  for `record_csat`, the conversation's visitor). The condition evaluator
 *  (Slice 4) extends this with the resolved person/message snapshot; actions
 *  only need these two, plus the run id a block-sending action stamps onto
 *  its posted message. */
export interface WorkflowContext {
  /** Record the decision while the writer still holds the target lock. */
  onTarget?: (
    tx: Transaction,
    missing: 'missing_agent' | 'missing_team' | 'no_ticket' | null
  ) => Promise<void>
  /** A background rule may only write fields that still match its snapshot. */
  assignment?: { expected: Owners; keepAgent: boolean }
  /** Applies to handoff routing even when the rule has no owner snapshot. */
  guardClosedAssignment?: boolean
  /** Set when a handoff started or resumed this run. */
  fromAssistantHandoff?: boolean
  /** A newly arrived email must never displace a teammate's later triage. */
  initialTeamAssignment?: boolean
  /** This segment is responding to a submitted workflow rating. */
  afterRating?: boolean
  teamWatch?: Omit<TeamWatch, 'onSkip'>
  /** An inbound route can transfer its own team but cannot take another team's chat. */
  keepTeam?: boolean
  conversationId: ConversationId
  actor: Actor
  /** The workflow run applying this action, when there is one (never set for
   *  a macro). Block-sending actions stamp it into metadata.block.runId. */
  runId?: string
  workflowCause?: Partial<import('@/lib/server/events/envelope').EventContext>
  /** The run's own workflowId/subjectPrincipalId, threaded through by the
   *  engine (workflow.engine.ts's applyPlanAndSettle passes workflow.id and
   *  the run's subjectPrincipalId alongside runId) so a ledger write
   *  (send_block's block_sent funnel event) needs no run-row read to
   *  recover them — both already live on the run the engine is holding.
   *  Absent for a macro-applied action, same as runId. */
  workflowId?: string
  /** The firing workflow's display name, threaded through alongside
   *  `workflowId` so an action whose write posts a system notice (close,
   *  reopen, assign) can attribute that notice to this workflow — the thread
   *  then names the automation instead of reading as a teammate's manual
   *  action. Absent for a macro-applied action, same as runId. */
  workflowName?: string
  subjectPrincipalId?: PrincipalId | null
  /** Set only by workflow.engine.ts's applyPlanAndSettle, and only for a plan
   *  with a send_block action — see ResolvedBlockDeps. A macro (which calls
   *  applyAction directly, one action at a time, with no plan to hoist
   *  across) and a plan with no send_block both leave this undefined;
   *  sendBlock falls back to resolving lazily itself in that case, exactly
   *  as it always has. */
  resolvedBlockDeps?: ResolvedBlockDeps
  onBlockInserted?: (tx: Transaction, messageId: ConversationMessageId) => Promise<void>
  /** The engine parks the wait and queues this turn together. */
  deferAssistant?: boolean
  /** The next wait identifies one batch of blocks or a deferred assistant turn. */
  assistantWaitSeq?: number
  beforeClose?: (tx: Transaction) => Promise<void>
  beforeWrite?: (
    current: Pick<Conversation, 'status' | 'resolvedAt' | 'csatRating' | 'csatSubmittedAt'>
  ) => void
  onSlaDecision?: (tx: Transaction, skipped: boolean) => Promise<void>
  lockFieldRun?: (tx: Transaction) => Promise<void>
  ticketNotification?: boolean
  onNotification?: (tx: Transaction, delivered: boolean) => Promise<void>
  onFieldDecision?: (tx: Transaction, skip?: 'no_ticket' | 'wrong_type' | 'empty') => Promise<void>
  onActionInserted?: (tx: Transaction, current: Conversation) => Promise<void>
  /** Set only by a macro run (`applyMacroActions`), which checked the item
   *  once at its start: the conversation writers then skip their per-item
   *  check, so a later action still applies after an earlier one moved the
   *  item out of the actor's scope. A workflow run never sets it. */
  systemCascade?: boolean
}

/** What a step that also works on a ticket with no conversation runs against. */
export type SubjectContext = Omit<WorkflowContext, 'conversationId'> &
  (
    | { conversationId: ConversationId; ticketId?: undefined }
    | { conversationId: null; ticketId: TicketId }
  )

/** What `send_block` posts, per block kind — the unresolved template as
 *  authored (a raw `{token}` is resolved at apply time, never stored). */
export type BlockSendSpec =
  | { kind: 'message'; body: TiptapContent }
  // The ticket intake form as an in-thread block (send_ticket_form node): a
  // SEND kind like `message` — the widget renders the form for this block
  // kind and the visitor files the ticket in-thread; the run never parks.
  | { kind: 'ticketForm'; body: TiptapContent }
  | { kind: 'replyTime' }
  | {
      kind: 'buttons'
      body: TiptapContent
      options: WorkflowBlockButtonOption[]
      allowTyping: boolean
    }
  | {
      kind: 'collect'
      body: TiptapContent
      attributeKey: string
      fieldType: 'text' | 'number' | 'select' | 'date' | 'date_time'
      options?: WorkflowBlockAttributeOption[]
      required: boolean
    }
  | { kind: 'collectReply'; body: TiptapContent; attributeKey: string }
  | { kind: 'csat'; body: TiptapContent; allowTypingInterrupt: boolean; commentPrompt?: string }

/** The v1 action catalogue this executor applies today. */
export type WorkflowAction =
  | { type: 'assign_agent'; principalId: PrincipalId }
  | { type: 'assign_team'; teamId: TeamId }
  | { type: 'add_tag'; tagId: ConversationTagId }
  | { type: 'remove_tag'; tagId: ConversationTagId }
  | { type: 'set_priority'; priority: ConversationPriority }
  // Two shapes, mirroring workflow.schemas.ts's snoozeActionSchema union: the
  // legacy absolute form (untilIso, an ISO timestamp that's JSON-safe so it
  // round-trips through the stored graph, or null = until the customer next
  // replies) and the relative form (seconds, resolved to `now + seconds`
  // right here at execution time — see the 'snooze' case below — so a
  // workflow re-run always snoozes the same *duration* into the future
  // instead of replaying the same, increasingly stale, absolute instant).
  | { type: 'snooze'; untilIso: string | null }
  | { type: 'snooze'; seconds: number }
  | { type: 'close'; lifecycle?: 'auto_closed' }
  // (SF4) The `close` action's counterpart: reopens a closed conversation via
  // the same setConversationStatus seam. Workflows-only for now — a macro's
  // own action catalogue (MacroAction, packages/db/src/schema/macros.ts) plus
  // its authoring UI (the composer's macro-action picker) would both need
  // their own updates for a macro author to ever pick this, which isn't a
  // trivially-free addition alongside this fix; noted rather than done.
  | { type: 'reopen' }
  // `target` picks WHICH object the policy stamps (support platform §4.6's
  // disjoint-targets rule): 'conversation' (the default, and the only behavior
  // pre-target graphs know) stamps the conversation clocks; 'ticket' stamps
  // the policy's time-to-resolve clock onto the conversation's linked
  // CUSTOMER ticket. Workflows skip both ticket writes without a link.
  | { type: 'apply_sla'; policyId: SlaPolicyId; target?: 'conversation' | 'ticket' }
  // `src` overrides the actor-derived default provenance (see the module doc);
  // omitted for every pre-existing caller (macros, plain workflow actions).
  | (NotifyTeammatesAction & { nodeId?: string })
  | (SetFieldAction & { today?: string })
  | { type: 'set_attribute'; key: string; value: unknown; src?: ConversationAttributeSource }
  | { type: 'send_webhook'; url: string; nodeId?: string }
  // Phase C conversational block layer — engine-only (the graph walker is the
  // only producer of these three; macros never emit them).
  | { type: 'send_block'; nodeId: string; block: BlockSendSpec }
  // `instructions` (Phase C, slice C-6): the node's own per-step instruction,
  // if authored — folded into just this turn's system prompt (see
  // runAssistantTurnForConversation's opts below), never persisted config.
  | { type: 'let_assistant_answer'; instructions?: string }
  | { type: 'record_csat'; rating: number; comment?: string }
  // Plain-text v1 internal note — see the module doc's `add_note` paragraph.
  | { type: 'add_note'; body: string }
  | { type: 'set_ticket_status'; statusId: TicketStatusId }
  // Optional ticketTypeId (Phase 4): absent = the customer-category default
  // type; existing graphs convert exactly as before.
  | { type: 'convert_to_ticket'; ticketTypeId?: string }
  | StatusWorkflowAction

/**
 * The status subject's actions. status-action.executor.ts runs them for a
 * status workflow's run, which has no conversation; authoring keeps them off
 * conversation workflows (workflow-subject.ts), and applyAction refuses them.
 * `send_webhook` is shared by both subjects.
 */
export type StatusWorkflowAction =
  // Ring the bell for these teammates; anyone who no longer manages or
  // publishes the status page is left out when it runs.
  | { type: 'notify_team'; principalIds: PrincipalId[] }
  // Post the triggering status event to one channel of a connected chat
  // integration, worded as the integration words it for a mapped channel.
  | { type: 'post_to_chat'; integrationId: IntegrationId; channelId: string }
  // Post the triggering monitor's Not posted incident, unattended: the same
  // guarded post the escalation sweep makes.
  | { type: 'post_status_incident' }
  | { type: 'snooze_status_incident'; minutes: number }
  | {
      type: 'add_status_incident_update'
      body: string
      status: StatusIncidentStatus
      notifySubscribers: boolean
    }

export interface ActionResult {
  assigned?: Partial<Owners>
  assignmentSkipped?: 'closed' | TeamSkip
  slaSkipped?: 'closed'
  /** A short label of what happened, or null for a deferred no-op. */
  label: string | null
  /** Set only by `send_block`: the id of the message it posted, so the engine
   *  can stamp it onto the InputWaitCursor as blockMessageId when the plan
   *  parks right after. */
  blockMessageId?: ConversationMessageId
  /** Set by `let_assistant_answer` when Quackback AI will not run (greet-only,
   *  unconfigured, token budget, silence). The engine resumes escalated. */
  assistantDeclined?: boolean
  /** Set by `send_block` when it posted nothing (a csat ask on a conversation
   *  that is still open, or already asked or rated). There is no answer to
   *  wait for, so the engine ends the step instead of parking on it. */
  blockSkipped?: boolean
}

const label = (label: string | null): ActionResult => ({ label })

/** The honest plain-text fallback for a resolved block body, per kind — what
 *  `content` stores (transcript/email/notifications/FTS read this, never the
 *  rich body): the resolved prompt text, plus a bracket button list for
 *  buttons or an emoji row for csat. Never called for `replyTime` — sendBlock
 *  resolves that kind's content from buildReplyTimeMessage instead (see its
 *  own branch above this function's one call site), so the parameter type
 *  excludes it and lets the compiler enforce that reachability. */
function blockFallbackContent(
  resolvedBody: TiptapContent | null,
  block: Exclude<BlockSendSpec, { kind: 'replyTime' }>
): string {
  const bodyText = resolvedBody ? tiptapJsonToText(resolvedBody) : ''
  switch (block.kind) {
    case 'buttons': {
      const list = block.options.map((o) => `[${o.label}]`).join(' ')
      return [bodyText, list].filter(Boolean).join('\n')
    }
    case 'csat':
      return [bodyText, CSAT_FACES.join(' ')].filter(Boolean).join('\n')
    default:
      return bodyText
  }
}

/** Build the full block payload — a plain per-kind switch (not a generic
 *  `Omit<WorkflowBlockPayload, ...>` helper: `keyof` a union type is the
 *  INTERSECTION of its members' keys, so Omit over WorkflowBlockPayload
 *  itself only ever exposes the handful of fields every variant shares,
 *  silently rejecting each kind's own fields at the call site). */
function buildBlockPayload(
  block: BlockSendSpec,
  base: { runId: string; nodeId: string },
  replyTime: { status: 'online' | 'away'; replyTime: ReplyTime } | null
): WorkflowBlockPayload {
  const common = { v: 1 as const, ...base, waiting: INTERACTIVE_BLOCK_KINDS.has(block.kind) }
  switch (block.kind) {
    case 'message':
      return { ...common, kind: 'message' }
    case 'ticketForm':
      return { ...common, kind: 'ticketForm' }
    case 'buttons':
      return { ...common, kind: 'buttons', options: block.options, allowTyping: block.allowTyping }
    case 'collect':
      return {
        ...common,
        kind: 'collect',
        attributeKey: block.attributeKey,
        fieldType: block.fieldType,
        options: block.options,
        required: block.required,
      }
    case 'collectReply':
      return { ...common, kind: 'collectReply', attributeKey: block.attributeKey }
    case 'csat':
      return {
        ...common,
        kind: 'csat',
        allowTypingInterrupt: block.allowTypingInterrupt,
        commentPrompt: block.commentPrompt ?? '',
      }
    case 'replyTime':
      return {
        ...common,
        kind: 'replyTime',
        status: replyTime?.status ?? 'online',
        replyTime: replyTime?.replyTime ?? DEFAULT_REPLY_TIME,
      }
  }
}

/**
 * Post a block message through the same write path Quackback AI's own replies use
 * (appendAssistantReply). Resolves variables server-side (a raw `{token}`
 * never reaches storage) and derives the honest content fallback. Returns the
 * posted message's id for the caller to stamp onto an InputWaitCursor.
 *
 * A csat block asks once per conversation (csat-request.service): it posts
 * only when the conversation has no rating, csat block or rating email yet,
 * checked under the conversation row lock, and returns null otherwise. The
 * conversation and ticket status triggers are independent, so a workspace
 * asking on both would otherwise ask the same customer twice on one pair.
 */
async function sendBlock(
  ctx: WorkflowContext,
  nodeId: string,
  block: BlockSendSpec
): Promise<ConversationMessageId | null> {
  const {
    conversationId,
    runId,
    resolvedBlockDeps: resolvedDeps,
    onBlockInserted: onInserted,
  } = ctx
  if (!runId) throw new Error('send_block requires a workflow run context')
  // Cheap early decline before any setup. The locked check inside the post
  // stays the guard against two asks racing.
  if (block.kind === 'csat' && (await isCsatAlreadyRequested(conversationId))) return null
  // Per-plan-resolved when the caller (applyPlanAndSettle) hoisted it — see
  // ResolvedBlockDeps — else resolved lazily here exactly as before (a macro
  // calling applyAction directly, or a standalone applyAction call in tests).
  const assistant = resolvedDeps?.assistant ?? (await ensureAssistantPrincipal())
  const { getAssistantRuntimeConfig } =
    await import('@/lib/server/domains/settings/settings.assistant')
  const assistantConfig = await getAssistantRuntimeConfig()

  let resolvedBody: TiptapContent | null = null
  // The block as sent: the authored one, or its translation.
  let sent: BlockSendSpec = block
  let translatedFrom: TranslatedFromMetadata | undefined
  let replyTimeResolved: { status: 'online' | 'away'; replyTime: ReplyTime } | null = null
  let content: string
  if (block.kind === 'replyTime') {
    const { getOfficeHoursSchedule } =
      await import('@/lib/server/domains/settings/settings.office-hours')
    const { buildReplyTimeMessage } =
      await import('@/lib/server/domains/office-hours/reply-time-message')
    const { getMessengerConfig } = await import('@/lib/server/domains/settings/settings.widget')
    // The reply time only words the line: an unreadable messenger config
    // falls back to the default rather than failing the step.
    const [schedule, replyTime] = await Promise.all([
      getOfficeHoursSchedule(),
      getMessengerConfig().then(
        (messenger) => resolveReplyTime(messenger.replyTime),
        (error: unknown) => {
          log.warn({ err: error }, 'messenger config unreadable; default reply time')
          return DEFAULT_REPLY_TIME
        }
      ),
    ])
    const resolved = buildReplyTimeMessage(schedule, replyTime)
    replyTimeResolved = { status: resolved.status, replyTime }
    content = resolved.content
  } else {
    const variables = resolvedDeps?.variables ?? (await resolveWorkflowVariables(conversationId))
    // A translating run sends the block in the customer's language; on any
    // failure translateBlockForSend answers null and the original goes out.
    const target = resolvedDeps?.translation
    const translated = target
      ? await translateBlockForSend({
          workflowId: target.workflowId,
          nodeId,
          block,
          sourceLocale: target.sourceLocale,
          targetLocale: target.targetLocale,
        })
      : null
    sent = translated ?? block
    resolvedBody = interpolateTiptapContent(sent.body, variables)
    content = blockFallbackContent(resolvedBody, sent)
    if (translated && target) {
      // Teammates read the original beside the translation (message-bubble's
      // "translated from"); the visitor's copy of a message never carries it.
      translatedFrom = {
        originalContent: blockFallbackContent(
          interpolateTiptapContent(block.body, variables),
          block
        ),
        sourceLocale: target.sourceLocale,
        targetLocale: target.targetLocale,
      }
    }
  }

  const blockAuthor = {
    principalId: assistant.id,
    displayName: assistantConfig.config.identity.name,
    avatarUrl: assistantConfig.config.identity.avatarUrl,
  }
  const waitSeq = ctx.assistantWaitSeq
  const blockOpts = {
    ...(ctx.beforeWrite ? { beforeWrite: ctx.beforeWrite } : {}),
    ...(ctx.afterRating && block.kind === 'message' ? { ratingReply: true } : {}),
    onInserted:
      waitSeq && block.kind !== 'csat'
        ? async (tx: Transaction, id: ConversationMessageId, chat: Conversation) => {
            await queueWorkflowBlock(tx, chat, runId, waitSeq, id)
            await onInserted?.(tx, id)
          }
        : onInserted,
    // Our own turn just spoke; nobody is "waiting on us" until the customer
    // replies again (which sets waitingSince through the ordinary visitor
    // send path) — same as Quackback AI's normal (non-handover) answer.
    waiting: false,
    contentJson: block.kind === 'replyTime' ? null : resolvedBody,
    metadata: {
      block: buildBlockPayload(sent, { runId, nodeId }, replyTimeResolved),
      ...(translatedFrom ? { translatedFrom } : {}),
    },
  }
  const messageDTO =
    block.kind === 'csat'
      ? await conversationService.appendAssistantReply(conversationId, content, blockAuthor, {
          ...blockOpts,
          onlyIf: mayAskForCsat(conversationId),
        })
      : await conversationService.appendAssistantReply(
          conversationId,
          content,
          blockAuthor,
          blockOpts
        )
  if (!messageDTO) return null

  // CSAT-over-email (support platform's CSAT-over-email extension): best-effort,
  // must never fail the block send itself — notifyCsatRequestEmail swallows
  // and logs every failure internally (see its own doc in
  // conversation.notify.ts, which owns every other "email the visitor
  // offline" case too). Dynamic import, same as every other CSAT-over-email
  // piece this branch already pulls in lazily (mintCsatEmailToken,
  // sendCsatRequestEmail) — this is a rarely-hit path (email-channel CSAT
  // only), so it stays out of this module's static import graph.
  if (block.kind === 'csat') {
    try {
      const { notifyCsatRequestEmail } =
        await import('@/lib/server/domains/conversation/conversation.notify')
      await notifyCsatRequestEmail(
        conversationId,
        resolvedBody ? tiptapJsonToText(resolvedBody) : ''
      )
    } catch (err) {
      log.warn({ err, conversationId }, 'csat request email failed')
    }
  }

  return messageDTO.id
}

/**
 * Apply one action to the conversation in `ctx`. Returns an ActionResult.
 * Throws on failure — the caller decides whether to continue.
 */
/**
 * POST one workflow webhook: signed like every other webhook, with the secret
 * for this URL (see domains/webhooks/signing.ts), and delivered through
 * safeFetch (the SSRF chokepoint: no redirects, IP-pinned). `deliveryId` is
 * stable per run and step, so a receiver can dedupe a retried delivery. A
 * non-2xx or network error throws, so the engine records the step as failed.
 */
export async function deliverWorkflowWebhook(
  url: string,
  deliveryId: string,
  data: Record<string, unknown>
): Promise<void> {
  const [transport, { webhookSignatureHeaders, workflowWebhookSecret }] = await Promise.all([
    import('@/lib/server/content/ssrf-guard'),
    import('@/lib/server/domains/webhooks/signing'),
  ])
  const body = JSON.stringify({
    id: deliveryId,
    type: 'workflow.send_webhook',
    createdAt: new Date().toISOString(),
    data,
  })
  const res = await transport
    .safeFetch(url, {
      // Only takes effect for the e2e suite's own sink, behind the harness
      // gate (same allowance as events/handlers/webhook.ts).
      allowE2eWebhookSink: true,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...webhookSignatureHeaders(workflowWebhookSecret(url), body),
        'X-Quackback-Event': 'workflow.send_webhook',
        'X-Quackback-Delivery-Id': deliveryId,
        'Idempotency-Key': deliveryId,
      },
      body,
      timeoutMs: 5000,
    })
    .catch((cause: unknown) => {
      // A rejected URL never leaves the server. A disconnected or timed-out
      // request may have reached the recipient before the response was lost.
      if (cause instanceof transport.SsrfError) throw cause
      throw new WorkflowRequestOutcomeUnknown('Webhook response unavailable', { cause })
    })
  if (!res.ok) throw new Error(`send_webhook HTTP ${res.status}`)
}

class AlreadyRated extends Error {}

export async function applyAction(
  action: WorkflowAction,
  ctx: WorkflowContext
): Promise<ActionResult> {
  const { conversationId, actor } = ctx
  // Attribution threaded into every service call whose write posts a system
  // notice, so the thread names the firing workflow on that notice.
  const attribution = ctx.workflowName ? { workflowName: ctx.workflowName } : undefined
  // Forwarded as given: only a macro run sets it (see WorkflowContext).
  const writeOpts = {
    systemCascade: ctx.systemCascade,
    ...(ctx.beforeWrite ? { beforeWrite: ctx.beforeWrite } : {}),
  }
  switch (action.type) {
    case 'assign_agent': {
      const updated = await conversationService.assignConversation(
        conversationId,
        action.principalId,
        actor,
        attribution,
        {
          ...writeOpts,
          ...(ctx.onTarget ? { onTarget: ctx.onTarget } : {}),
          ...(ctx.assignment ? { expectedAgentId: ctx.assignment.expected.agent } : {}),
          ...(ctx.guardClosedAssignment ? { unlessClosed: true } : {}),
        }
      )
      if (ctx.guardClosedAssignment && updated.status === 'closed')
        return { label: null, assignmentSkipped: 'closed' }
      if (!ctx.assignment) return label('assigned')
      return updated.assignedAgentPrincipalId === action.principalId
        ? { label: 'assigned', assigned: { agent: action.principalId } }
        : label(null)
    }
    case 'assign_team': {
      const assigned: Partial<Owners> = { team: action.teamId }
      let skipped: TeamSkip | undefined
      const updated = await conversationService.assignTeam(
        conversationId,
        action.teamId,
        actor,
        attribution,
        {
          ...writeOpts,
          ...(ctx.onTarget ? { onTarget: ctx.onTarget } : {}),
          ...(ctx.guardClosedAssignment ? { unlessClosed: true } : {}),
          ...(ctx.initialTeamAssignment ? { onlyIfUnassigned: true } : {}),
          ...(ctx.keepTeam ? { onlyIfNoTeam: true } : {}),
          ...(ctx.teamWatch
            ? {
                teamWatch: {
                  ...ctx.teamWatch,
                  onSkip: (reason: TeamSkip) => {
                    skipped = reason
                  },
                },
              }
            : {}),
          ...(ctx.assignment
            ? {
                expectedTeamId: ctx.assignment.expected.team,
                expectedAgentId: ctx.assignment.expected.agent,
                keepAgent: ctx.assignment.keepAgent,
                onDistributed: (id: PrincipalId) => {
                  assigned.agent = id
                },
              }
            : {}),
        }
      )
      if (ctx.guardClosedAssignment && updated.status === 'closed')
        return { label: null, assignmentSkipped: 'closed' }
      if (skipped) return { label: null, assignmentSkipped: skipped }
      // A first assignment that found the conversation already owned changed
      // nothing, and must not say it did.
      if (updated.assignedTeamId !== action.teamId) return label(null)
      return ctx.assignment ? { label: 'assigned to team', assigned } : label('assigned to team')
    }
    case 'add_tag':
    case 'remove_tag': {
      const add = action.type === 'add_tag'
      const write = add ? tagService.attachTag : tagService.detachTag
      const { beforeWrite } = ctx
      if (beforeWrite) {
        await db.transaction(async (tx) => {
          beforeWrite(await loadConversationForWrite(conversationId, actor, writeOpts, tx))
          await write(conversationId, action.tagId, tx)
        })
      } else {
        await write(conversationId, action.tagId)
      }
      return label(add ? 'tagged' : 'untagged')
    }
    case 'set_priority':
      await conversationService.setConversationPriority(
        conversationId,
        action.priority,
        actor,
        writeOpts
      )
      return label(`priority ${action.priority}`)
    case 'snooze': {
      const until =
        'seconds' in action
          ? new Date(Date.now() + action.seconds * 1000)
          : action.untilIso
            ? new Date(action.untilIso)
            : null
      await conversationService.snoozeConversation(conversationId, until, actor, writeOpts)
      return label('snoozed')
    }
    case 'close':
      await conversationService.setConversationStatus(
        conversationId,
        'closed',
        actor,
        ctx.runId ? { ...attribution, workflowRunId: ctx.runId } : attribution,
        action.lifecycle === 'auto_closed' ? 'auto_closed' : 'closed',
        ctx.beforeClose ? { ...writeOpts, beforeClose: ctx.beforeClose } : writeOpts
      )
      return label('closed')
    case 'reopen':
      // Same seam as 'close', target 'open' instead. setConversationStatus is
      // itself already idempotent on a same-status write (its `status !==
      // previous` guard skips the reopened system notice + status_changed
      // event), so an already-open conversation is a no-op in every
      // OBSERVABLE way — no duplicate transcript notice, no re-fired event —
      // without this case needing its own pre-check.
      await conversationService.setConversationStatus(
        conversationId,
        'open',
        actor,
        attribution,
        undefined,
        writeOpts
      )
      return label('reopened')
    case 'apply_sla': {
      if (action.target === 'ticket') {
        const ticketId = await linkedTicketId(ctx)
        if (!ticketId) return label(null)
        await applySlaToTicket(ticketId, action.policyId)
        return label('SLA applied to ticket')
      }
      if (ctx.fromAssistantHandoff) {
        const applied = await applySlaToConversation(conversationId, action.policyId, undefined, {
          fromAssistantHandoff: true,
          onDecision: ctx.onSlaDecision,
        })
        if (!applied) return { label: null, slaSkipped: 'closed' }
      } else {
        await applySlaToConversation(conversationId, action.policyId)
      }
      return label('SLA applied')
    }
    case 'set_field': {
      const { setWorkflowField } = await import('./workflow-field')
      return setWorkflowField(action, ctx)
    }
    case 'set_attribute':
      // Provenance: an explicit src (the graph walker's collect resume) wins;
      // otherwise it follows the actor — the engine's synthetic service actor
      // is a workflow write, a human actor (macro) is the invoking teammate.
      try {
        await setConversationAttribute(
          { conversationId },
          action.key,
          action.value,
          action.src ?? (actor.principalType === 'service' ? 'workflow' : 'teammate'),
          undefined,
          { principalId: actor.principalId, workflowId: ctx.workflowId, cause: ctx.workflowCause }
        )
      } catch (err) {
        // The customer answered, but the field already has a value or was
        // archived since. Their answer is not saved, and they still get the rest
        // of the workflow.
        const unsaved =
          err instanceof ValidationError &&
          (err.code === CUSTOMER_ATTRIBUTE_LOCKED_CODE || err.code === 'ATTRIBUTE_ARCHIVED')
        if (action.src !== 'customer' || !unsaved) throw err
        return label(`${action.key} not changed`)
      }
      return label(`set ${action.key}`)
    case 'send_webhook': {
      // EVENTING-V2 WO-10: outbound webhook action. Delivered through safeFetch
      // (SSRF chokepoint, no redirects, IP-pinned); dynamic import keeps the
      // executor's static graph unchanged. The engine records the outcome.
      if (!ctx.runId || !ctx.workflowId || !action.nodeId) {
        throw new Error('send_webhook requires workflow run and action identity')
      }
      await deliverWorkflowWebhook(action.url, `workflow:${ctx.runId}:${action.nodeId}`, {
        conversationId,
        workflowId: ctx.workflowId,
        runId: ctx.runId,
        actionId: action.nodeId,
      })
      return label('webhook sent')
    }
    case 'send_block': {
      const messageId = await sendBlock(ctx, action.nodeId, action.block)
      // A csat ask on a conversation already asked or rated, or still open,
      // posts nothing: skip, and tell the engine not to park on it.
      if (!messageId) {
        return {
          label: 'csat skipped — already asked, or the conversation is open',
          blockSkipped: true,
        }
      }
      // Queued sends and direct prompts record this inside the message
      // transaction. A standalone message without a receipt has already committed.
      if (ctx.runId && ctx.workflowId && !ctx.onBlockInserted) {
        try {
          await logRunEvent(ctx.runId, ctx.workflowId, ctx.subjectPrincipalId ?? null, 'block_sent')
        } catch (err) {
          log.warn({ err, runId: ctx.runId }, 'block_sent funnel event logging failed')
        }
      }
      return { label: `sent ${action.block.kind} block`, blockMessageId: messageId }
    }
    case 'let_assistant_answer': {
      // Preview is awaited so a decline can resume the escalated edge
      // immediately. The LLM turn stays fire-and-forget (and the import
      // stays dynamic) so a successful hand-off never blocks the walk.
      const orchestrator = await import('@/lib/server/domains/assistant/assistant.orchestrator')
      const eligibility = await orchestrator.previewAssistantTurnForConversation(conversationId, {
        surface: 'workflow_step',
      })
      if (eligibility === 'declined') {
        return { label: 'assistant declined', assistantDeclined: true }
      }
      if (ctx.deferAssistant) return label('handed to assistant')
      void orchestrator
        .runAssistantTurnForConversation(conversationId, {
          surface: 'workflow_step',
          stepInstructions: action.instructions,
          ...(ctx.runId && ctx.assistantWaitSeq
            ? {
                workflowWait: {
                  runId: ctx.runId as AssistantWait['runId'],
                  waitSeq: ctx.assistantWaitSeq,
                },
              }
            : {}),
        })
        .catch((err) => log.warn({ err, conversationId }, 'let_assistant_answer turn failed'))
      return label('handed to assistant')
    }
    case 'record_csat':
      // A rating given in the thread is recorded when it is sent, so a run
      // resuming on it finds the conversation already rated: nothing to do.
      // With a guard, only the check under the lock below may decide that.
      if (!ctx.beforeWrite && (await isConversationRated(conversationId)))
        return label('csat already recorded')
      // recordCsat requires the caller to BE the visitor (amendment 1); the
      // engine passes a visitor-scoped actor for this action specifically,
      // never its own service actor.
      try {
        await conversationService.recordCsat(conversationId, action.rating, action.comment, actor, {
          beforeWrite: (current) => {
            ctx.beforeWrite?.(current)
            // The customer's own rating can arrive after the check above.
            if (current.csatRating != null) throw new AlreadyRated()
          },
        })
      } catch (err) {
        if (err instanceof AlreadyRated) return label('csat already recorded')
        // A rating is only taken once the conversation is closed; a run that
        // reaches this step on an open one moves on without it.
        if (
          err instanceof ConflictError &&
          err.code === conversationService.CSAT_CONVERSATION_OPEN
        ) {
          return label('csat not recorded — conversation is open')
        }
        throw err
      }
      return label('csat recorded')
    case 'notify_teammates':
      return label((await notifyTeammates(action, ctx)) ? 'teammates notified' : null)
    case 'add_note': {
      // Authored by the assistant's service principal (see the module doc) —
      // the same identity send_block posts as — not ctx.actor's own
      // principalId-less service actor, since addAgentNote needs a real
      // principal to attribute the note to.
      const assistant = await ensureAssistantPrincipal()
      const author = { principalId: assistant.id, displayName: assistant.displayName }
      if (ctx.onActionInserted) {
        // Workflow notes are plain text, without attachments or ticket metadata.
        await conversationService.addAgentNote(
          conversationId,
          action.body,
          author,
          actor,
          null,
          undefined,
          undefined,
          ctx.onActionInserted
        )
      } else {
        await conversationService.addAgentNote(conversationId, action.body, author, actor)
      }
      return label('note added')
    }
    case 'set_ticket_status': {
      const ticketId = await linkedTicketId(ctx)
      if (!ticketId) {
        if (ctx.onTarget) return label(null)
        throw new NotFoundError('NOT_FOUND', 'This conversation has no linked ticket')
      }
      await ticketService.setTicketStatus(ticketId, action.statusId, ticketActionActor(actor))
      return label('ticket status updated')
    }
    case 'notify_team':
    case 'post_to_chat':
    case 'post_status_incident':
    case 'snooze_status_incident':
    case 'add_status_incident_update':
      throw new Error(`${action.type} runs only on a status workflow`)
    case 'convert_to_ticket': {
      const existing = await getLinkedCustomerTicket(conversationId, LINKED_TICKET_LOOKUP_ACTOR)
      if (existing) return label('already a ticket')

      const linkActor = ticketActionActor(actor)
      const { title, requesterPrincipalId } = await deriveTicketOpeningFields(conversationId)
      // CONVERGENCE PHASE 4: the configured registry type, else the
      // customer-category default (a workspace with no customer types converts
      // legacy-typeless, exactly as before). A misconfigured id — archived,
      // unknown, or NOT a customer-category type — fails the run loudly via
      // resolveTicketTypeForCreate rather than silently filing a
      // wrong-category ticket against the pair rule.
      const ticketTypeId = action.ticketTypeId
        ? (
            await resolveTicketTypeForCreate({
              ticketTypeId: action.ticketTypeId as TicketTypeId,
              category: 'customer',
            })
          ).ticketTypeId
        : ((await resolveCategoryDefaultType('customer'))?.id ?? null)
      await ticketService.createTicketCore(
        // Recheck the category under the same lock as the ticket insert.
        { type: 'customer', ticketTypeId, title, requesterPrincipalId },
        linkActor,
        { workflowConversationId: conversationId, onConverted: ctx.onActionInserted }
      )
      return label('converted to ticket')
    }
  }
}

/**
 * Title + requester for a fresh ticket opened from a conversation
 * (`convert_to_ticket`): the conversation's own subject when it has one, else
 * an excerpt of its first VISITOR message (mirrors
 * agent-conversation-thread.tsx's manual convert-to-ticket dialog default —
 * `conversation.subject ?? firstVisitorMessage.content.trim().slice(0, 200)`),
 * falling back to a plain placeholder for the rare case neither exists (an
 * empty conversation). The requester is always the conversation's visitor
 * principal, whether or not it resolves to a real principal (createTicketCore
 * accepts null).
 */
async function deriveTicketOpeningFields(
  conversationId: ConversationId
): Promise<{ title: string; requesterPrincipalId: PrincipalId | null }> {
  const [conv] = await db
    .select({
      subject: conversations.subject,
      visitorPrincipalId: conversations.visitorPrincipalId,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!conv) throw new NotFoundError('NOT_FOUND', 'Conversation not found')

  let title = conv.subject?.trim() || ''
  if (!title) {
    const [firstVisitorMessage] = await db
      .select({ content: conversationMessages.content })
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.senderType, 'visitor'),
          isNull(conversationMessages.deletedAt)
        )
      )
      .orderBy(asc(conversationMessages.createdAt))
      .limit(1)
    title = firstVisitorMessage?.content.trim().slice(0, 200) || 'Untitled ticket'
  }
  return {
    title,
    requesterPrincipalId: (conv.visitorPrincipalId ?? null) as PrincipalId | null,
  }
}
