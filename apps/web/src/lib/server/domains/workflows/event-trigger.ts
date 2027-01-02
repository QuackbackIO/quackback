/**
 * Event bus -> workflow trigger bridge (support platform §4.6, Slice 5d-iii). Maps
 * a dispatched conversation/message event to a WorkflowTrigger and hands it to the
 * dispatcher. Non-conversation events (posts, comments, ...) map to null.
 *
 * A ticket event's own payload never carries a conversationId (see
 * ticket.webhooks.ts's EventTicketRef/EventTicketData), so these event types need an extra async step: dispatchWorkflowsForEvent's own ticket
 * branch below resolves the ticket's linked CUSTOMER conversation (one indexed
 * lookup — ticket_conversations' real primary key leads with ticket_id, wrapped
 * as resolveTicketConversationIdForDispatch — see its own doc for why
 * ticket.created ALSO bounded-retries this lookup a few times before giving up)
 * BEFORE calling eventToWorkflowTrigger, and passes the answer as
 * `resolvedConversationId`. With no linked conversation the run is on the
 * ticket itself (dispatchForStandaloneTicket). Since eventToWorkflowTrigger itself stays synchronous
 * (events/process.ts's own cheap pre-filter calls it with no resolution info,
 * purely to ask "could this event type ever become a trigger" before enqueuing
 * onto the durable dispatch queue — see the ticket cases below for how that
 * caller is kept working).
 *
 * The dispatch job checkpoints the wait it claimed, the interrupt and each
 * run it started. If the worker dies before acknowledgement, a retry must
 * skip those steps but still deliver to any remaining background workflows.
 */
import { isTypeId } from '@quackback/ids'
import { TICKET_DISPATCH_QUEUE, type DispatchProgress } from './workflow-dispatch-progress'
import type { EventData, EventTicketRef, MessageCreatedEvent } from '@/lib/server/events/types'
import type {
  ConversationId,
  PrincipalId,
  ConversationMessageId,
  TicketId,
  WorkflowId,
  WorkflowRunId,
} from '@quackback/ids'
import type { PrincipalType } from '@/lib/server/policy/types'
import { db, type BlockReplyMetadata, type WorkflowRun } from '@/lib/server/db'
import type { TicketStatusCategory } from '@/lib/shared/db-types'
import type { BlockAnswer, AssistantOutcome } from '@/lib/shared/workflows/condition.evaluator'
import { resolvePairConversationId } from '@/lib/server/domains/tickets/pair-thread.service'
import { dispatchWorkflowTrigger, type WorkflowTrigger } from './dispatcher'
import {
  interruptWaitingRuns,
  resumeRunWaitingOnRating,
  resumeWorkflowRun,
} from './workflow.engine'
import {
  findWaitingCustomerFacingRun,
  savedHandoffBeforeClose,
  readMessageBlockReply,
} from './dispatcher.guards'
import { isAssistantWaitEvent } from './workflow-assistant-wait'
import { readCursor } from './workflow-wait-queue'
import { keyActsAsPerson } from '@/lib/server/messages/reply-rule'
import { listLiveWorkflowsForTrigger } from './workflow.service'
import { statusEventToWorkflowTrigger } from './status-trigger'
import { dispatchStatusWorkflows } from './status-dispatcher'

/**
 * Placeholder conversationId returned ONLY when eventToWorkflowTrigger is
 * called for a ticket event with no resolution info at all (see the module
 * doc). The two callers that ever hit this branch — events/process.ts's
 * coarse pre-filter and this file's own DISPATCHABLE_TRIGGER_TYPES sync test
 * — only ever check the return value for truthiness/nullness, never read
 * this field, so a fake id here is safe: were it ever accidentally threaded
 * through to a real dispatch, resolveConditionContext would simply fail to
 * find a matching conversation and fail closed, rather than acting on the
 * wrong one.
 */
const UNRESOLVED_TICKET_CONVERSATION_ID = '' as ConversationId

/** ticket.created-only bounded re-poll (see dispatchWorkflowsForEvent's
 *  ticket branch doc for why): up to 3 extra lookups, ~1.5s apart. */
const TICKET_CREATED_LINK_POLL_ATTEMPTS = 3
const TICKET_CREATED_LINK_POLL_MS = 1500

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The ticket's linked customer conversation (via pair-thread.service's
 * `resolvePairConversationId` — one indexed lookup on ticket_conversations'
 * ticket_id-leading PK), plus — for `ticket.created` ONLY — a bounded
 * inline re-poll when the first lookup comes back empty. `ticket.created` is
 * emitted inside createTicketCore BEFORE its caller links the conversation
 * (both the convert_to_ticket action and the inbox create-ticket dialog link
 * the conversation AFTER the ticket row + its event already exist), so a
 * dispatch landing on that first lookup routinely races the link and misses
 * it for exactly the tickets a ticket.created workflow trigger exists to
 * catch — a silent no-op with nothing in the timeline to explain it.
 *
 * Keep the retry on the serial consumer for a customer pair. A later event
 * for the same conversation must not overtake the ticket's creation while
 * the dialog is linking it. Back-office and tracker links can never become
 * customer pairs, so waiting for them would delay every unrelated chat by
 * 4.5 seconds. Keep the initial lookup for compatibility and the full retry
 * for older events without a category.
 *
 * `ticket.status_changed` is unaffected — it fires well after a ticket
 * already exists and is normally linked long before any status changes, so
 * it keeps the original single, immediate lookup.
 */
async function resolveTicketConversationIdForDispatch(
  eventType: 'ticket.created' | 'ticket.updated' | 'ticket.status_changed',
  ticket: Pick<EventTicketRef, 'id' | 'type'>
): Promise<ConversationId | null> {
  const ticketId = ticket.id as TicketId
  const first = await resolvePairConversationId(ticketId)
  if (first || eventType !== 'ticket.created') return first
  if (ticket.type === 'back_office' || ticket.type === 'tracker') return null

  let conversationId: ConversationId | null = null
  for (let attempt = 0; attempt < TICKET_CREATED_LINK_POLL_ATTEMPTS && !conversationId; attempt++) {
    await delay(TICKET_CREATED_LINK_POLL_MS)
    conversationId = await resolvePairConversationId(ticketId)
  }
  return conversationId
}

/**
 * A ticket event with no conversation. Hand it to the ticket queue first, so
 * only a worker that knows these runs can start one or take it over. That job
 * looks for a conversation again and uses it if one was linked meanwhile.
 */
async function dispatchForStandaloneTicket(
  event: Extract<
    EventData,
    { type: 'ticket.created' | 'ticket.updated' | 'ticket.status_changed' }
  >,
  progress?: DispatchProgress
) {
  // Without the mark, an older server saved the event before the update.
  if (!progress || !event.ticketRuns) return
  const trigger = eventToWorkflowTrigger(event)
  if (!trigger) return
  if (progress.queue === TICKET_DISPATCH_QUEUE) {
    await dispatchWorkflowTrigger(
      { ...trigger, conversationId: null, ticketId: event.data.ticket.id as TicketId },
      { progress }
    )
    return
  }
  if (trigger.actorType === 'service' && !trigger.allowServiceActor) return
  const live = await listLiveWorkflowsForTrigger(trigger.triggerType)
  if (!live.some((workflow) => workflow.class === 'background')) return
  await db.transaction((tx) =>
    progress.deferWarning(tx, {
      queue: TICKET_DISPATCH_QUEUE,
      payload: { event: event as unknown as Record<string, unknown> },
      dedupeKey: `${TICKET_DISPATCH_QUEUE}:${event.id}`,
      maxAttempts: 3,
    })
  )
}

/** Map an event to a workflow trigger, or null when it isn't conversation-scoped.
 *  The event's trigger_type is its event type verbatim, so a workflow subscribes
 *  by the same name the bus dispatches. The switch below is the source of truth
 *  DISPATCHABLE_TRIGGER_TYPES (lib/shared/workflow-trigger-types.ts) mirrors for
 *  authoring validation — keep the two in sync by hand when a case is added. */
export function eventToWorkflowTrigger(
  event: EventData,
  /** Ticket events only: the ticket's linked customer conversation, resolved
   *  ASYNCHRONOUSLY by dispatchWorkflowsForEvent's own ticket branch before
   *  calling this (otherwise synchronous) function — see the module doc.
   *  `null` = resolved, definitely no linked conversation (maps to null
   *  here); omitted = not resolved at all (the coarse pre-filter / sync-test
   *  callers), which must NOT be read as "definitely unlinked". */
  resolvedConversationId?: ConversationId | null
): (WorkflowTrigger & { conversationId: ConversationId }) | null {
  // An automated (service) actor is carried through; the dispatcher gates it out.
  const actorType: PrincipalType = event.actor?.type === 'service' ? 'service' : 'user'

  switch (event.type) {
    case 'conversation.created': {
      const c = event.data.conversation
      return {
        triggerType: event.type,
        conversationId: c.id as ConversationId,
        actorType,
        subjectPrincipalId: (c.visitorPrincipalId ?? null) as PrincipalId | null,
        message: null,
      }
    }
    case 'conversation.status_changed':
    case 'conversation.assigned':
    case 'conversation.priority_changed':
    case 'conversation.csat_submitted':
    case 'conversation.csat_changed': {
      // As with linked tickets below, the actor can be a teammate. Omit
      // the subject so the dispatcher uses the conversation's customer.
      return {
        triggerType: event.type,
        conversationId: event.data.conversation.id as ConversationId,
        actorType,
        message: null,
      }
    }
    case 'message.created':
    case 'message.note_created': {
      const m = event.data.message
      return {
        triggerType: event.type,
        conversationId: m.conversationId as ConversationId,
        actorType,
        // The customer is the frequency-cap subject; a teammate message has none.
        subjectPrincipalId: (m.senderType === 'visitor'
          ? m.authorPrincipalId
          : null) as PrincipalId | null,
        ...(event.type === 'message.created' && m.senderType === 'visitor'
          ? { visitorMessageId: m.id as ConversationMessageId }
          : {}),
        message: { body: m.content, senderType: m.senderType },
      }
    }
    case 'conversation.attribute_changed': {
      // An AI classification write is service-actored (Quackback AI), same as
      // assistant.handed_off below, so this trigger opts out of the
      // automated-actor gate the same way. IMPORTANT: this opt-out is NOT
      // where the re-trigger loop is prevented — a workflow's own
      // set_attribute action never even reaches here, because
      // set-attribute.service.ts (the emit site) never fires this event for
      // src 'workflow' in the first place. allowServiceActor only lets a
      // real AI write (src 'ai', service-actored) through; actorType stays
      // truthful for any other consumer.
      return {
        triggerType: event.type,
        conversationId: event.data.conversationId as ConversationId,
        actorType,
        allowServiceActor: true,
        subjectPrincipalId: null,
        message: null,
      }
    }
    case 'assistant.handed_off':
    case 'assistant.resolved': {
      // The assistant's own service principal authors these events, so the
      // dispatcher's automated-actor gate would silently swallow them. That gate
      // exists to stop a workflow's own automated action from re-triggering
      // workflows; a terminal "Quackback AI handed off / Quackback AI resolved" signal is not
      // that loop, so the trigger opts out explicitly.
      return {
        triggerType: event.type,
        conversationId: event.data.conversationId as ConversationId,
        actorType,
        allowServiceActor: true,
        subjectPrincipalId: null,
        message: null,
      }
    }
    case 'conversation.customer_unresponsive':
    case 'conversation.teammate_unresponsive': {
      // Synthetic, timer-driven (workflow-sweep.ts's 5-minute tick) — no human
      // or service principal ever "causes" silence, so this opts out of the
      // automated-actor gate the same way assistant.handed_off does above.
      // Mapped here mainly so processEvent's own eventToWorkflowTrigger
      // pre-check (events/process.ts) enqueues the event onto the durable
      // dispatch queue at all, and so this switch keeps its 1:1 coverage of
      // DISPATCHABLE_TRIGGER_TYPES. dispatchWorkflowsForEvent below hands this
      // trigger to dispatchWorkflowTrigger with `targetWorkflowId:
      // event.data.workflowId` — the ONE live workflow the sweep already
      // determined qualifies (its own inactivityMinutes threshold) — rather
      // than the untargeted generic fan-out, because the fan-out has no
      // concept of a per-workflow threshold.
      //
      // subjectPrincipalId is deliberately OMITTED (not set to null): this
      // event's payload (conversationId/workflowId/silenceMinutes/sinceAt)
      // never carries the visitor's principal id, so there is nothing to put
      // here — dispatchWorkflowTrigger derives the real subject itself from
      // the resolved ctx.conversation.visitorPrincipalId once it has a
      // context to read (see its own doc). The conversation's visitor IS the
      // frequency-cap subject for "this customer/teammate has gone quiet".
      return {
        triggerType: event.type,
        conversationId: event.data.conversationId as ConversationId,
        actorType,
        allowServiceActor: true,
        message: null,
      }
    }
    case 'sla.approaching_breach':
    case 'sla.breached': {
      // The first warning also schedules any later workflow windows.
      // Both SLA event types are service-authored and keyed to a clock.
      return {
        triggerType: event.type,
        conversationId: event.data.conversationId as ConversationId,
        actorType,
        allowServiceActor: true,
        ...(event.type === 'sla.approaching_breach' ? { slaWarning: event } : {}),
        subjectPrincipalId: null,
        message: null,
      }
    }
    case 'ticket.created': {
      // Do NOT opt into allowServiceActor: a workflow's own set_ticket_status/
      // convert_to_ticket action runs under the engine's bounded service actor
      // (action.executor.ts's ticketActionActor), and ticket.created is never
      // itself produced by an action, so no loop-safety opt-out is needed —
      // the automated-actor gate simply blocks a service-authored ticket.created
      // from ever reaching here (there isn't one in practice for this event).
      if (resolvedConversationId === null) return null
      return {
        triggerType: event.type,
        conversationId: resolvedConversationId ?? UNRESOLVED_TICKET_CONVERSATION_ID,
        actorType,
        message: null,
      }
    }
    case 'ticket.updated': {
      const { ticket, changedBy, changes } = event.data
      // Workflow writes are webhook-only, even after a wait or a manual start.
      if (resolvedConversationId === null || changedBy.source === 'workflow') return null
      const [change] = Object.values(changes)
      if (!change) return null
      const { source, key, to } = change
      return {
        triggerType: event.type,
        conversationId: resolvedConversationId ?? UNRESOLVED_TICKET_CONVERSATION_ID,
        actorType,
        // An edit through the API runs workflows as one in the panel does.
        allowServiceActor: changedBy.source === 'ai' || changedBy.source === 'api',
        message: null,
        ticketField:
          source === 'workspace' ? `workspace.${key}` : `ticket_type.${ticket.ticketTypeId}.${key}`,
        ticketNewValue: Array.isArray(to)
          ? to.map((option) => option.name).join(', ')
          : to === null
            ? null
            : typeof to === 'object'
              ? to.name
              : String(to),
      }
    }
    case 'ticket.status_changed': {
      // Loop safety: setTicketStatus (called by the engine's set_ticket_status
      // action, via a bounded service actor) fires this same event type. No
      // allowServiceActor opt-out here means the human-actor gate blocks a
      // workflow's own status write from ever re-triggering a
      // ticket.status_changed workflow — see action.executor.test.ts's
      // dedicated loop-safety coverage.
      if (resolvedConversationId === null) return null
      // previousStatus/newStatus are already the INTERNAL CATEGORY axis (see
      // ticket.webhooks.ts's TicketStatusChangedPayload doc — not the raw
      // status name), so no extra status lookup is needed here. A genuine
      // category crossing (previousStatus !== newStatus; same-category churn
      // between two statuses that share a category is NOT a crossing) is what
      // triggerSettings.ticketStatusCategory's "enters this category" wording
      // means — dispatcher.ts's own per-workflow filter compares against this
      // resolved value, never the raw event payload.
      const { previousStatus, newStatus } = event.data
      return {
        triggerType: event.type,
        conversationId: resolvedConversationId ?? UNRESOLVED_TICKET_CONVERSATION_ID,
        actorType,
        message: null,
        ticketStatusCategory:
          previousStatus === newStatus ? null : (newStatus as TicketStatusCategory),
      }
    }
    default:
      return null
  }
}

/**
 * A reply (any HUMAN message — visitor or teammate) or a close ends pending
 * waits on the conversation. A service-authored message (Quackback AI's own replies,
 * and — Phase C, slice C-1 — a workflow's own send_block post) is explicitly
 * EXCLUDED: it must never count as "someone replied" for THIS purpose.
 *
 * Without this exclusion, a block's own send_block action would self-
 * interrupt the very run that just parked waiting for it: appendAssistantReply
 * fires a message.created event for the block message it just posted, that
 * event flows through this same dispatch path (asynchronously, via the
 * workflow-dispatch queue), and — before this fix — every message.created
 * unconditionally interrupted every waiting/running run on the conversation,
 * including the one whose OWN action produced the message. The pre-existing
 * (pre-Phase-C) action catalogue never posted a message, so this race was
 * unreachable before send_block existed.
 *
 * This mirrors the contract's amendment 2 exactly ("later assistant/run
 * messages do not supersede" a block) — the same principle, applied on the
 * server's interrupt side rather than the widget's derived supersede state.
 * One pre-existing case DOES change, deliberately: a timed wait created by
 * the same customer message that also engaged the assistant used to be
 * cancelled moments later by the assistant's own reply (so an idle-close
 * timer never survived on assistant-handled conversations). It now survives,
 * which is the intended reading: a timer measuring customer silence should
 * not reset on automated replies, only on human ones.
 */
function isInterruptingEvent(event: EventData): boolean {
  return (
    (event.type === 'message.created' && event.actor.type !== 'service') ||
    (event.type === 'conversation.status_changed' && event.data.newStatus === 'closed')
  )
}

/** Map a stored BlockReplyMetadata (the visitor message's own metadata.blockReply)
 *  to the BlockAnswer resumeWorkflowRun threads into the resume's
 *  ConditionContext — same shape minus the correlation key, which its caller
 *  (tryResumeInputWait) has already spent matching against the cursor. */
function toBlockAnswer(reply: BlockReplyMetadata): BlockAnswer {
  switch (reply.kind) {
    case 'buttons':
      return { kind: 'buttons', buttonKey: reply.buttonKey }
    case 'collect':
      return { kind: 'collect', value: reply.value }
    case 'collectReply':
      return { kind: 'collectReply', value: reply.value }
    case 'csat':
      return { kind: 'csat', rating: reply.rating, comment: reply.comment }
  }
}

/** The outcome of a resume attempt: `runId` is the run that MATCHED (found
 *  waiting, before the resume attempt), independent of whether the resume
 *  itself actually took effect — a caller that needs to exclude this run from
 *  a follow-up interruptWaitingRuns call always has an id to exclude, even
 *  when `resumed` is null (the atomic claim no-op'd, e.g. raced by something
 *  else). `resumed` is resumeWorkflowRun's own return value, threaded through
 *  so the caller can decide the activeCustomerFacingRunHint off the run's
 *  ACTUAL post-resume state rather than assuming "matched" means "still
 *  active" (see dispatchWorkflowsForEvent's isRunStillActive). */
interface ResumeAttempt {
  runId: WorkflowRunId
  resumed: WorkflowRun | null
}

/**
 * Phase C conversational block layer (slice C-1): on a VISITOR message.created
 * only, check whether a customer-facing run is parked at an input wait on this
 * conversation and whether the new message is its matching structured reply —
 * if so, resume the run instead of interrupting it (the exclusive lock means
 * at most one customer-facing run can ever be waiting on this conversation, so
 * there's nothing else to interrupt in that case). Returns the resume attempt,
 * or null when nothing matched.
 *
 * Two DB touches, the second gated by the first: one indexed lookup
 * (findWaitingCustomerFacingRun) covers every visitor message.created event,
 * cheap and unconditional; the narrower PK read of the new message's own
 * metadata (readMessageBlockReply) only runs when that lookup actually found
 * a parked input wait to match against — the overwhelming majority of visitor
 * messages (no waiting run on the conversation at all) never reach it.
 */
async function tryResumeInputWait(
  event: MessageCreatedEvent,
  progress?: DispatchProgress
): Promise<ResumeAttempt | null> {
  const conversationId = event.data.message.conversationId as ConversationId
  const run = await findWaitingCustomerFacingRun(conversationId)
  if (!run) return null

  const cursor = readCursor(run)
  if (cursor.ratingMessageEventId === event.id) return null
  if (
    cursor.assistantConfirmationMessageId &&
    cursor.assistantConfirmationMessageId === event.data.message.id
  )
    return null
  if (cursor.waitKind !== 'input' || (!cursor.blockMessageId && !cursor.watchesRating)) return null

  const blockReply = await readMessageBlockReply(event.data.message.id as ConversationMessageId)
  if (!blockReply) return null
  // A rule can wait on the survey another rule already posted for this
  // close. The reply is an answer, even when the message job beats the
  // rating event. The engine checks the stored time against the exact wait.
  const watching = cursor.watchesRating && cursor.blockKind === 'csat' && blockReply.kind === 'csat'
  if (!watching && blockReply.inReplyToMessageId !== cursor.blockMessageId) return null

  const resumed = await resumeWorkflowRun(run.id, {
    blockAnswer: toBlockAnswer(blockReply),
    ...(watching ? { ratingReplyCreatedAt: event.data.message.createdAt } : {}),
    claimEvent: 'block_engaged',
    expectedWaitSeq: cursor.waitSeq,
    progress,
  })
  return { runId: run.id, resumed }
}

/**
 * Phase C conversational block layer (slice C-6): resume a conversation's
 * parked `let_assistant_answer` wait, if there is one, down the edge `outcome`
 * selects. Mirrors tryResumeInputWait's shape (same findWaitingCustomerFacingRun
 * lookup — an assistant-wait is always on a customer_facing run, since only
 * that class's runs are ever reachable to resume at all, see
 * workflow.schemas.ts's classRestrictedNodeIssue) but keys off
 * `cursor.waitKind === 'assistant'` instead of 'input'. A teammate close
 * can arrive before the handoff it follows. Return the matching wait
 * even when it must stay parked (for the caller to exclude from a
 * follow-up interruptWaitingRuns call, and to read the post-resume state off
 * of) or null when nothing was parked there.
 */
async function tryResumeAssistantWait(
  conversationId: ConversationId,
  outcome: AssistantOutcome,
  event: EventData,
  progress?: DispatchProgress,
  closingRunId?: WorkflowRunId,
  humanCloseId?: string
): Promise<ResumeAttempt | null> {
  if (!isAssistantWaitEvent(event.type)) return null
  const run = await findWaitingCustomerFacingRun(conversationId, { type: event.type, id: event.id })
  if (!run || run.id === closingRunId) return null

  const cursor = readCursor(run)
  if (cursor.waitKind !== 'assistant') return null
  // Classification can finish after a teammate starts another check.
  // Ignore only the resume. The transfer still triggers independent rules.
  if (
    event.type === 'assistant.handed_off' &&
    event.handoffRunId !== undefined &&
    (event.handoffRunId !== run.id || event.handoffWaitSeq !== cursor.waitSeq)
  )
    return null

  // Do not choose a branch until classification is available. Exclude
  // just this wait from Close. The handoff job (or the existing timeout)
  // still owns the next decision, and other Close rules run normally.
  if (
    humanCloseId &&
    cursor.waitSeq != null &&
    (await savedHandoffBeforeClose(conversationId, humanCloseId, {
      runId: run.id,
      waitSeq: cursor.waitSeq,
    }))
  )
    return { runId: run.id, resumed: null }

  const resumed = await resumeWorkflowRun(run.id, {
    assistantOutcome: outcome,
    ...(event.type === 'conversation.status_changed' &&
    event.actor.type === 'service' &&
    event.data.assistantResolution &&
    !event.data.workflowRunId &&
    event.assistantConfirmationMessageId
      ? { assistantConfirmationMessageId: event.assistantConfirmationMessageId }
      : {}),
    ...(event.type === 'conversation.status_changed' &&
    outcome === 'escalated' &&
    event.closeReplies !== undefined &&
    (cursor.silenceReplies !== undefined || cursor.reminderReview !== 'unnecessary')
      ? { assistantCloseReplies: event.closeReplies }
      : {}),
    // An automated close can also take the escalated path. Only a handoff
    // represents engagement by the customer.
    ...(event.type === 'assistant.handed_off'
      ? { claimEvent: 'block_engaged' as const, resumedHandoff: true }
      : {}),
    expectedWaitSeq: cursor.waitSeq,
    progress,
  })
  return { runId: run.id, resumed }
}

/** Resume the csat step waiting on this conversation's rating, if any. */
async function tryResumeRatingWait(
  conversationId: ConversationId,
  data: { rating: number; comment: string | null; submittedAt: string },
  progress?: DispatchProgress
): Promise<WorkflowRun | null> {
  const submittedAt = new Date(data.submittedAt)
  if (Number.isNaN(submittedAt.getTime())) return null
  return resumeRunWaitingOnRating(conversationId, {
    rating: data.rating,
    comment: data.comment,
    submittedAt,
    progress,
  })
}

/** True only when a resumed run is still occupying the customer-facing slot
 *  (running mid-actions, or re-parked at a new wait) — the two states in
 *  which dispatchWorkflowTrigger's own exclusive-lock probe would find it.
 *  A run that resumed-and-finished (done/interrupted) or whose claim no-op'd
 *  (resumed is null — already claimed/settled by something else in the
 *  interim) is NOT still active: the hint must be omitted in that case so the
 *  same-event customer-facing dispatch falls back to actually checking,
 *  instead of trusting a stale "still active" signal and skipping workflows
 *  that should now be free to start. */
function isRunStillActive(resumed: WorkflowRun | null): boolean {
  // Loose null check (not `!== null`): resumeWorkflowRun's real return type is
  // WorkflowRun | null, but this stays defensive against an unconfigured test
  // double resolving undefined rather than crashing on `.state`.
  return resumed != null && (resumed.state === 'running' || resumed.state === 'waiting')
}

/**
 * A change made with a personal API key counts as the teammate who owns the
 * key, so it starts workflows (and ends a parked assistant wait) exactly like
 * the same change in the app. The key's requests run as its service principal,
 * so its events arrive service-actored; this reads the shared reply rule for
 * that principal and, for a personal key made at or after the cutoff, hands on
 * the event as a person's. A workspace key, an older personal key and every
 * other service principal stay automated and keep the dispatcher's gate, so a
 * workflow's own actions (a bounded service actor that is never a key) still
 * cannot trigger it again.
 */
async function asTeammateWhenPersonalKey(event: EventData): Promise<EventData> {
  const actor = event.actor
  if (actor?.type !== 'service' || !actor.principalId) return event
  if (!(await keyActsAsPerson(actor.principalId as PrincipalId))) return event
  return { ...event, actor: { type: 'user', principalId: actor.principalId } } as EventData
}

/**
 * Fire workflow triggers for a dispatched event. Called from inside the
 * workflow-dispatch queue's job processor. Errors propagate so the next
 * delivery can pick up any work the failed attempt did not commit.
 *
 * A reply or close first interrupts any pending waits on the conversation —
 * done BEFORE the new dispatch, and both inside this same call (and therefore
 * the same job), so a wait-bearing run the customer already answered doesn't
 * fire, while the run this same event triggers is created afterwards and
 * never caught by its own event's interrupt. Two resume-instead-of-interrupt
 * exceptions, both Phase C:
 *
 *  - (slice C-1) a visitor message matching a parked input wait's block
 *    resumes that run instead of interrupting it — but a matched reply is
 *    still genuine customer activity, so it ALSO still interrupts every OTHER
 *    waiting run on the conversation (e.g. an idle auto-close timer measuring
 *    customer silence), via the same excludeRunId carve-out the close path
 *    uses, so it doesn't undo the resume it just did.
 *  - (slice C-6) `assistant.handed_off` resumes a parked let_assistant_answer
 *    wait down its escalated edge. A teammate close or the assistant's
 *    end_conversation tool takes the resolved edge. Other automated closes
 *    (including spam) escalate. A close still interrupts other waiting runs
 *    via the excludeRunId carve-out (see interruptWaitingRuns's doc).
 *
 * Everything else (a non-matching reply, free-typed text, a teammate
 * message, a close with nothing parked at an assistant-wait) falls through to
 * the interrupt path unchanged — except that a VISITOR message never
 * interrupts a parked assistant-wait either way (excludeWaitKind: 'assistant'
 * below): a multi-turn conversation with Quackback AI is normal, so only a teammate
 * message or the two resume triggers above can ever end one. Either way,
 * other triggers for this same event still dispatch afterward.
 */
export async function dispatchWorkflowsForEvent(
  received: EventData,
  progress?: DispatchProgress
): Promise<void> {
  if (progress?.complete) return

  // The status subject: keyed to a monitor or an incident, never a
  // conversation, so it never reaches the conversation dispatch below.
  const statusTrigger = statusEventToWorkflowTrigger(received)
  if (statusTrigger) {
    await dispatchStatusWorkflows(statusTrigger, progress)
    return
  }
  const event = await asTeammateWhenPersonalKey(received)
  // The unresponsive pair routes to a single pre-selected workflow — see
  // dispatchWorkflowTrigger's `targetWorkflowId` doc — instead of the generic
  // fan-out below — never interrupts/resumes anything (silence can't matter
  // to a parked wait the way a reply or close does), so this returns
  // immediately rather than falling into the interrupt-then-dispatch
  // machinery below.
  if (
    event.type === 'conversation.customer_unresponsive' ||
    event.type === 'conversation.teammate_unresponsive'
  ) {
    const trigger = eventToWorkflowTrigger(event)
    if (!trigger) return // unreachable: the switch above always maps these two types
    await dispatchWorkflowTrigger(trigger, {
      targetWorkflowId: event.data.workflowId as WorkflowId,
      silenceSinceAt: event.data.sinceAt ?? '',
      progress,
    })
    return
  }

  // Ticket triggers: resolve the
  // ticket's linked customer conversation FIRST (the async step
  // eventToWorkflowTrigger itself can't do — see its doc), then hand the
  // resolved id to eventToWorkflowTrigger to build the real trigger. No
  // linked conversation -> the ticket itself is the subject, see below
  // (ticket.created bounded-retries this lookup first — see
  // resolveTicketConversationIdForDispatch's doc for why).
  // Ticket events never interrupt/resume anything (that machinery is keyed
  // off message/close activity on the conversation side, not a ticket
  // lifecycle event), so — like the unresponsive pair above — this
  // dispatches straight through rather than falling into the
  // interrupt-then-dispatch machinery below.
  if (
    event.type === 'ticket.created' ||
    event.type === 'ticket.updated' ||
    event.type === 'ticket.status_changed'
  ) {
    // The ticket queue's job comes after that wait, so one more look is enough.
    const conversationId =
      progress?.queue === TICKET_DISPATCH_QUEUE
        ? await resolvePairConversationId(event.data.ticket.id as TicketId)
        : await resolveTicketConversationIdForDispatch(event.type, event.data.ticket)
    if (!conversationId) return dispatchForStandaloneTicket(event, progress)
    const trigger = eventToWorkflowTrigger(event, conversationId)
    if (!trigger) return
    if (progress) await dispatchWorkflowTrigger(trigger, { progress })
    else await dispatchWorkflowTrigger(trigger)
    return
  }

  const trigger = eventToWorkflowTrigger(event)
  if (!trigger) return

  // These events and the runs they belong to can be delivered out of order.
  // Use the producer's identity, never elapsed time or a count of messages.
  const isVisitorMessage =
    event.type === 'message.created' && event.data.message.senderType === 'visitor'
  const openingMessage =
    event.type === 'message.created' &&
    (isVisitorMessage ? event.data.isFirstMessage === true : event.teammateOpening === true)
  const isClose = event.type === 'conversation.status_changed' && event.data.newStatus === 'closed'
  const origin = isClose && event.actor.type === 'service' && event.data.workflowRunId
  const closingRunId = origin && isTypeId(origin, 'workflow_run') ? origin : undefined
  const preserve = {
    ...(openingMessage ? { openingMessage: true } : {}),
    ...(event.type === 'message.created' && event.data.message.senderType === 'agent'
      ? { teammateReply: true }
      : {}),
    ...(isVisitorMessage
      ? { visitorEventId: event.id, visitorMessageId: event.data.message.id }
      : {}),
    ...(event.type === 'message.created' && event.data.message.senderType === 'agent'
      ? { teammateEventId: event.id }
      : {}),
    ...(isClose ? { closeEventId: event.id } : {}),
    ...(closingRunId ? { closingRunId } : {}),
  }

  // A claimed answer can be committed while its sibling interrupts are
  // still pending. Finish those, keeping the answering run out of the set.
  const prior = progress?.previous.wait
  if (prior) {
    if (prior !== 'handled' && isInterruptingEvent(event)) {
      await interruptWaitingRuns(trigger.conversationId, {
        ...preserve,
        excludeRunId: prior,
        progress,
      })
    }
    return dispatchWorkflowTrigger(trigger, { progress })
  }

  const inputResume =
    isVisitorMessage && !openingMessage ? await tryResumeInputWait(event, progress) : null

  let assistantOutcome: AssistantOutcome | null = null
  if (event.type === 'assistant.handed_off') assistantOutcome = 'escalated'
  else if (event.type === 'assistant.resolved') assistantOutcome = 'resolved'
  else if (isClose) {
    const solved =
      event.actor.type !== 'service' || (!origin && event.data.assistantResolution === true)
    assistantOutcome = solved ? 'resolved' : 'escalated'
  }
  const assistantResume =
    !inputResume && assistantOutcome
      ? await tryResumeAssistantWait(
          trigger.conversationId,
          assistantOutcome,
          event,
          progress,
          closingRunId,
          isClose && event.actor.type !== 'service' ? event.id : undefined
        )
      : null
  // A rating, however it arrived, answers a csat step waiting for it: one
  // that left this close's ask to the closing message, or one whose own
  // rating email's link was used instead of its in-thread block.
  const ratingResume =
    event.type === 'conversation.csat_submitted'
      ? await tryResumeRatingWait(trigger.conversationId, event.data, progress)
      : null

  // Only a successful resume can prove the slot is occupied. Even a
  // teammate reply can leave a newer manual workflow running, so let
  // dispatch check the slot after an interruption.
  let activeCustomerFacingRunHint: boolean | undefined
  if (!inputResume && !assistantResume && isInterruptingEvent(event)) {
    await interruptWaitingRuns(trigger.conversationId, {
      ...preserve,
      excludeWaitKind: isVisitorMessage ? 'assistant' : undefined,
      progress,
    })
  } else if (assistantResume && isClose) {
    await interruptWaitingRuns(trigger.conversationId, {
      ...preserve,
      excludeRunId: assistantResume.runId,
      progress,
    })
    if (isRunStillActive(assistantResume.resumed)) activeCustomerFacingRunHint = true
  } else if (inputResume) {
    await interruptWaitingRuns(trigger.conversationId, {
      ...preserve,
      excludeRunId: inputResume.runId,
      progress,
    })
    if (isRunStillActive(inputResume.resumed)) activeCustomerFacingRunHint = true
  } else if (assistantResume) {
    if (isRunStillActive(assistantResume.resumed)) activeCustomerFacingRunHint = true
  } else if (ratingResume) {
    if (isRunStillActive(ratingResume)) activeCustomerFacingRunHint = true
  }
  await (activeCustomerFacingRunHint === undefined && !progress
    ? dispatchWorkflowTrigger(trigger)
    : dispatchWorkflowTrigger(trigger, { activeCustomerFacingRunHint, progress }))
}
