/**
 * Quackback AI turn orchestration — the assistant side of the conversation<->assistant
 * cycle. `runAssistantTurnForConversation` runs one out-of-band turn for a widget
 * conversation (persisting Quackback AI's reply and maintaining the involvement record);
 * `attributeCsatIfLastHandler` mirrors a submitted CSAT rating onto the
 * involvement when Quackback AI was the last handler.
 *
 * Ownership lives in the assistant domain, but the cycle reaches back into the
 * conversation domain for the message-append + hand-off primitives it exports
 * (`appendAssistantReply`, `stageAssistantHandoff`). That direction of the
 * assistant<->conversation cycle is adjudicated and recorded in GRAPH.md.
 */
import {
  db,
  eq,
  conversations,
  type Transaction,
  type AssistantHandoffReason,
} from '@/lib/server/db'
import type { AssistantInvolvementId, ConversationId, PrincipalId } from '@quackback/ids'
import type {
  ConversationMessageCitation,
  ConversationStreamEvent,
} from '@/lib/shared/conversation/types'
import type { ConversationAuthorInput } from '@/lib/server/domains/conversation/conversation.types'
import {
  appendAssistantReply,
  appendAssistantHandoffNote,
  stageAssistantHandoff,
} from '@/lib/server/domains/conversation/conversation.service'
import {
  publishAgentConversationEvent,
  publishConversationOnlyEventAsync,
} from '@/lib/server/realtime/conversation-channels'
import { conversationScopeOf } from '@/lib/server/realtime/inbox-envelope'
import {
  writeActivitySnapshot,
  clearActivitySnapshot,
} from '@/lib/server/domains/assistant/assistant-activity-snapshot'
import { assistantLiveness } from '@/lib/server/domains/assistant/assistant-liveness'
import { getLiveWorkflowReferencedAttributeKeys } from '@/lib/server/domains/workflows/workflow.service'
import type { AssistantWait } from '@/lib/server/domains/workflows/workflow-wait-queue'
import { classifyConversationAttributes } from '@/lib/server/domains/conversation-attributes/ai-classification.service'
import {
  ensureAssistantPrincipal,
  loadConversationThread,
  loadThreadFileExcerpts,
  mapRowsToThreadMessages,
  getLatestInvolvement,
  openInvolvement,
  voidAssumedResolutionForConversation,
  recordHandoff,
  recordAssistantAnswer,
  respondEligible,
  runAssistantTurn,
  activityToStatus,
} from '.'
import { enqueueHandoff } from '../conversation/assistant-handoff-queue'
import { acceptTurn, readTurnState } from './assistant.turn-state'
import { logger } from '@/lib/server/logger'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'

const log = logger.child({ component: 'assistant-orchestrator' })

// The assistant's service principal is immutable once provisioned, so its id is
// memoized to skip the find-or-create round trip on every turn — but per workspace.
// This id is written as the author foreign key on every message the assistant
// sends, so one workspace's id memoized process-wide is another workspace's rows
// pointing at a principal that does not exist in its database.
const memoizedAssistantPrincipalId = new WorkspaceKeyedCache<PrincipalId>(256)
const ASSISTANT_PRINCIPAL_KEY = 'principal-id'

async function ensureAssistantPrincipalId(): Promise<PrincipalId> {
  const memoized = memoizedAssistantPrincipalId.get(ASSISTANT_PRINCIPAL_KEY)
  if (memoized) return memoized
  const principal = await ensureAssistantPrincipal()
  memoizedAssistantPrincipalId.set(ASSISTANT_PRINCIPAL_KEY, principal.id)
  return principal.id
}

/** Test-only: clear the principal-id memo between cases. */
export function __resetAssistantPrincipalMemo(): void {
  memoizedAssistantPrincipalId.clear()
}

/**
 * Phase 2 live re-check (AI-ATTRIBUTES-PARITY-SPEC.md §3): on an inbound
 * customer message, while Quackback AI is participating, re-classify JUST the
 * attribute keys some LIVE workflow condition actually references — so a
 * mid-conversation intent change is fresh by the time a handoff-triggered
 * workflow branches on it. Mirrors both competitors' cost gate: no live
 * workflow references an AI attribute at all, and this never even reaches
 * the classifier. Fire-and-forget from the caller; every gate here is a
 * cheap read and `classifyConversationAttributes` never throws on its own,
 * so the catch is defense in depth, not the primary safety net.
 */
async function triggerLiveAttributeRecheck(conversationId: ConversationId): Promise<void> {
  try {
    const keys = await getLiveWorkflowReferencedAttributeKeys()
    if (keys.size === 0) return
    await classifyConversationAttributes(conversationId, {
      trigger: 'live_recheck',
      restrictToKeys: [...keys],
    })
  } catch (err) {
    log.warn({ err, conversationId }, 'live attribute re-check failed')
  }
}

/**
 * Run one out-of-band assistant turn for a widget conversation. Gated on
 * {@link assistantLiveness} (AI client, deployment, plan, allowance); the silence rule
 * mutes it when a human has replied since Quackback AI's last message. Persists Quackback AI's
 * reply as an ordinary assistant-authored message, maintains the involvement
 * record, and executes any escalation the engine decided on. Best-effort
 * throughout — the caller invokes it fire-and-forget.
 *
 * `opts.stepInstructions` (Phase C conversational block layer, slice C-6):
 * threaded straight onto the turn's input, folded into just this one turn's
 * system prompt (see assistant.runtime.ts's buildStepInstructionsPrompt) —
 * never persisted config. Only action.executor.ts's `let_assistant_answer`
 * case ever passes this; every other caller (the ordinary customer-message
 * turn in conversation.service.ts) omits it.
 */
export type AssistantTurnEligibility = 'eligible' | 'declined'

/**
 * Cheap gates the orchestrator would exit on before spending on the model.
 * A workflow "Let Quackback AI answer" node uses this so a decline can resume the
 * escalated edge immediately instead of parking forever.
 */
export async function previewAssistantTurnForConversation(
  conversationId: ConversationId,
  opts?: { surface?: 'widget' | 'workflow_step' }
): Promise<AssistantTurnEligibility> {
  if ((await assistantLiveness()) !== 'live') return 'declined'

  const [assistantPrincipalId, threadRows] = await Promise.all([
    ensureAssistantPrincipalId(),
    loadConversationThread(conversationId),
  ])
  const messages = mapRowsToThreadMessages(threadRows, assistantPrincipalId)
  if (messages.length === 0) return 'declined'
  if (!respondEligible(messages)) return 'declined'

  if ((opts?.surface ?? 'widget') === 'widget') {
    const latest = await getLatestInvolvement(conversationId)
    if (latest?.status === 'handed_off') return 'declined'
  }
  return 'eligible'
}

export async function runAssistantTurnForConversation(
  conversationId: ConversationId,
  opts?: {
    surface?: 'widget' | 'workflow_step'
    stepInstructions?: string | null
    expectedMessageId?: string
    beforeRequest?: () => Promise<boolean>
    /** The workflow question this turn answers. Saved with a transfer so a
     * late delivery cannot answer the run's next question instead. */
    workflowWait?: AssistantWait
  }
): Promise<void> {
  // The same verdict the widget fronts conversations by: without it the
  // conversation stays with the team.
  const liveness = await assistantLiveness()
  if (liveness !== 'live') {
    if (liveness === 'not_on_plan' || liveness === 'budget_used_up') {
      log.info({ conversationId, liveness }, 'assistant turn skipped')
    }
    return
  }

  // Capture ownership before loading the prompt. A public answer may
  // arrive during that read, generation or the final database write.
  const assistantPrincipalId = await ensureAssistantPrincipalId()
  const initial = await readTurnState(conversationId, assistantPrincipalId)
  const threadRows = await loadConversationThread(conversationId)
  // This is the one call site whose `messages` actually reaches the model
  // (streamed into runAssistantTurn below), so it is the one that pays for
  // the file-excerpt read — the eligibility probe and the failure floor only
  // need a turn count, not excerpt text.
  // This also keys write tools. Keep the latest visitor filter in sync with
  // loadAssistantItemState in assistant.thread.ts for suggestion retries.
  // A delayed job must never answer a newer question with the old
  // question's instructions or before that question's workflow runs.
  const latestCustomerMessageId =
    threadRows.filter((m) => m.senderType === 'visitor').at(-1)?.id ?? null
  if (opts?.expectedMessageId && opts.expectedMessageId !== latestCustomerMessageId) return

  const fileExcerpts = await loadThreadFileExcerpts(threadRows)
  const messages = mapRowsToThreadMessages(threadRows, assistantPrincipalId, fileExcerpts)
  if (messages.length === 0) return

  // Silence rule: a human is handling it. Bail before touching the involvement
  // record (no revive, no active lookup) or spending on the model.
  if (!respondEligible(messages)) return

  // Phase 2 live re-check: fire-and-forget, independent of how this turn
  // resolves (answer, hand-off, or an internally-suppressed reply all still
  // want fresh attribute values before any live workflow branches on them).
  // `messages` already reflects the just-persisted customer message, so the
  // re-check classifies against the freshest transcript.
  void triggerLiveAttributeRecheck(conversationId)

  // A returning customer revives an assumed-resolved involvement rather than
  // opening a new one; reuse the revived row as the active one when present.
  // One latest-row read answers both involvement questions below: a
  // conversation has at most one active involvement and it is always the most
  // recently created row (openInvolvement only inserts when none is active;
  // every other transition updates in place), so `latest.status` alone says
  // whether Quackback AI is engaged ('active') and whether it bowed out ('handed_off').
  const revived = await voidAssumedResolutionForConversation(conversationId)
  const latest = revived ?? (await getLatestInvolvement(conversationId))
  const active = latest?.status === 'active' ? latest : null

  // Handoff silence: once Quackback AI hands a conversation to the team, the team
  // owns it — including the window before a teammate's first reply, which the
  // message-based silence rule above cannot see. Quackback AI never re-enters on its
  // own; a workflow step is the explicit re-engagement path and bypasses this.
  if ((opts?.surface ?? 'widget') === 'widget' && latest?.status === 'handed_off') return

  // Ephemeral turn signals for the widget's live trace + streamed answer. These
  // go to the conversation channel ONLY (never the inbox) and are never
  // persisted; the final reply below is the durable record. `assistant_delta`
  // carries the FULL clean answer so far, reset per attempt via the `thinking`
  // activity, so a retry or a dropped frame self-heals.
  let streamed = ''
  // The live preview is OPTIMISTIC: an attempt can still fail after its text
  // streamed (a structural rejection of the decoded output, or a transport
  // error that forces a re-dial). Once that happens the customer has already
  // watched one answer get retracted — streaming a second candidate that could
  // ALSO be retracted reads as the bot answering twice. From the first
  // invalidation on, the turn goes preview-silent: activity statuses keep the
  // typing indicator alive and the retry's answer arrives once, as the final
  // reply.
  let previewSilent = false
  // Coalesce delta publishes: each carries the FULL answer so far, so publishing
  // on every fragment is O(N^2) bytes + one realtime publish per token. Throttle to
  // a smooth cadence — a dropped tail is harmless since the persisted reply is the
  // ground truth that replaces the buffer moments later.
  let lastDeltaAt = 0
  // A teammate's test thread also streams to the inbox, where the Try
  // Messenger sheet shows both sides at once. Test threads are a handful, so
  // this never churns a real inbox.
  const { isTestConversation } = await import('@/lib/server/test-data')
  const testThread = await isTestConversation(conversationId)
  // The mirror's scope envelope comes from that one read, not one per
  // streamed fragment.
  const mirrorScope = testThread ? conversationScopeOf(testThread) : undefined
  // The signals go out one at a time, each after the last is published, so
  // the widget sees them in the order they happened: a fire-and-forget publish
  // takes whichever pooled connection is free, and the first answer fragment
  // could otherwise overtake the 'thinking' status sent just before it (or a
  // late fragment the final reply). A failed publish is logged and the chain
  // carries on; the persisted reply is the durable record.
  let turnSignals: Promise<void> = Promise.resolve()
  const publishTurnSignal = (event: ConversationStreamEvent) => {
    turnSignals = turnSignals
      .then(() => publishConversationOnlyEventAsync(conversationId, event))
      .catch((err: unknown) =>
        log.warn({ err, conversationId, kind: event.kind }, 'assistant turn signal publish failed')
      )
    if (mirrorScope) publishAgentConversationEvent(event, mirrorScope)
  }
  // Mirrored into the KV cache on every publish (and cleared when the turn ends)
  // so a subscriber that connects mid-turn can replay the current state
  // instead of missing it — see assistant-activity-snapshot.ts. Writes are
  // chained so they land in publish order and the clear can wait for them.
  let snapshotWrites: Promise<void> = Promise.resolve()
  const publishActivity = (status: 'thinking' | 'searching_kb' | 'reviewing_conversation') => {
    const event = {
      kind: 'assistant_activity' as const,
      conversationId,
      status,
      at: new Date().toISOString(),
    }
    publishTurnSignal(event)
    snapshotWrites = snapshotWrites
      .then(() => writeActivitySnapshot(conversationId, event))
      .catch((err: unknown) =>
        log.warn({ err, conversationId }, 'assistant activity snapshot write failed')
      )
  }
  // Ends the live trace: drains the signals and the snapshot writes, then
  // clears the snapshot. It runs BEFORE any terminal message (reply, hand-off,
  // failure floor) is written, so a subscriber that connects on seeing that
  // message never replays a stale "Thinking...". Memoized: every exit path
  // calls it and the clear happens once.
  let traceEnd: Promise<void> | null = null
  const endActivityTrace = () =>
    (traceEnd ??= (async () => {
      await turnSignals
      await snapshotWrites
      await clearActivitySnapshot(conversationId)
    })())

  // The queue can retry preparation. Cross the no-retry boundary only
  // once the thread, eligibility and instructions are ready.
  if (opts?.beforeRequest && !(await opts.beforeRequest())) return

  // Every exit — suppressed, hand-off, answered, or the failure floor below —
  // must leave no stale trace for a later subscriber to replay.
  try {
    const result = await runAssistantTurn({
      messages,
      assistantPrincipalId,
      conversationId,
      role: 'customer_support',
      surface: opts?.surface ?? 'widget',
      involvementId: active?.id ?? null,
      latestCustomerMessageId,
      stepInstructions: opts?.stepInstructions ?? null,
      onActivity: (activity) => {
        if (activity.kind === 'thinking') {
          // A fresh 'thinking' after answer text already streamed is a retry:
          // the finished attempt was invalidated after the fact. Retract the
          // dead preview EXPLICITLY (the widget also clears on the activity
          // event, but an empty delta closes the race for any consumer that
          // handles only deltas) and go preview-silent for the rest of the
          // turn — see `previewSilent`.
          if (streamed.length > 0 && !previewSilent) {
            previewSilent = true
            publishTurnSignal({
              kind: 'assistant_delta',
              conversationId,
              text: '',
              at: new Date().toISOString(),
            })
          }
          streamed = ''
        }
        publishActivity(activityToStatus(activity))
      },
      onTextDelta: (delta) => {
        streamed += delta
        if (previewSilent) return
        const now = Date.now()
        if (now - lastDeltaAt < 90) return
        lastDeltaAt = now
        publishTurnSignal({
          kind: 'assistant_delta',
          conversationId,
          text: streamed,
          at: new Date(now).toISOString(),
        })
      },
    })
    // Every streamed signal is out, and the trace is cleared, before the
    // reply that replaces them.
    await endActivityTrace()
    // Suppressed by the engine's own silence check — nothing to persist. An
    // honest cannot-answer outcome is still a customer-visible terminal reply
    // and must be persisted; it simply must not advance resolution state.
    if (result.status === 'suppressed') return

    // Defense in depth: public delivery is forbidden if any internal context
    // reached the model, even when the model omitted that source from its final
    // citations. Retrieval should prevent this upstream; persistence also
    // fails closed so a future source cannot silently weaken the boundary.
    if (result.internalSourced) {
      throw new InternalSourcedReplyError()
    }

    // A filed proposal ("ask first" write tool) waits on a teammate, so the
    // conversation goes to the team the same way a model-led handoff does.
    // The model's own handoff wins when it chose one (one handoff only), and a
    // conversation Quackback AI already handed off (a workflow-step re-engagement) is
    // left with the team it already has.
    const handoff =
      result.escalation?.mode === 'handoff'
        ? result.escalation
        : result.proposedActions.length > 0 && latest?.status !== 'handed_off'
          ? proposalHandoffNote(result.proposedActions)
          : null
    const waiting = handoff !== null || result.proposedActions.length > 0

    // Open an involvement only for a reply that will actually commit.
    // A standalone inability reply still leaves the resolution clock alone.
    let involvement = active
    const author: ConversationAuthorInput = {
      principalId: assistantPrincipalId,
      displayName: result.identity.name,
      avatarUrl: result.identity.avatarUrl,
    }

    // Answer, inability, or handoff: persist the model-authored reply. This is
    // the ONE persistence
    // point for citations, and the projection is an ALLOWLIST typed as the
    // stored shape (ConversationMessageCitation): the persisted shape is
    // structural, so a new ephemeral field on the in-flight AssistantCitation
    // (today `internal`, the copilot leak gate, and `updatedAt`, the copilot
    // freshness line) can never leak into storage — it simply isn't projected,
    // no per-field strip to forget.
    const persistedCitations = result.citations.map((c): ConversationMessageCitation => ({
      type: c.type,
      id: c.id,
      title: c.title,
      url: c.url,
    }))
    let committed = false
    const announcements: Array<() => void | Promise<void>> = []

    await appendAssistantReply(conversationId, result.text, author, {
      // A filed proposal waits on the team even when no new handoff is needed.
      waiting,
      citations: persistedCitations,
      // The model ended the conversation with a tool call before writing these
      // words; posting them must not reopen what it just closed.
      closedThisTurn: result.trace.toolCalls.some(
        (call) => call.name === 'end_conversation' && call.outcome === 'executed'
      ),
      answer: true,
      onCommitted: () => {
        committed = true
      },
      onInserted: async (tx, messageId) => {
        // The message and preview are still private. The preview UPDATE
        // serializes us with other senders, so a new statement sees the
        // winner even if we waited on its uncommitted conversation row.
        const current = await getLatestInvolvement(conversationId, tx)
        const now = await readTurnState(conversationId, assistantPrincipalId, tx, messageId)
        const outcome = waiting ? 'team' : result.status === 'answered' ? 'answer' : 'unable'
        if (!(await acceptTurn(tx, conversationId, initial, now, outcome))) {
          throw new SupersededAnswer()
        }
        involvement = current?.status === 'active' ? current : null
        if (!involvement && (result.status === 'answered' || result.escalation || handoff)) {
          involvement = await openInvolvement({ conversationId, triggeredBy: 'first_touch' }, tx)
        }
        // A promise to transfer a conversation must never be visible
        // while the assistant can still take the next question. Losing
        // the claim rolls back this message and the conversation preview.
        if (handoff) {
          if (!involvement) throw new Error('assistant handoff requires an involvement')
          if (!(await recordHandoff(involvement.id, handoff.reason, tx))) {
            throw new SupersededAnswer()
          }
          announcements.push(
            await stageHandoff(
              tx,
              conversationId,
              involvement.id,
              handoff.reason,
              author,
              handoff,
              opts?.workflowWait
            )
          )
        }
      },
    }).catch((err) => {
      if (!handoff || !committed) throw err
      // The promise and claim are durable. A failed realtime update must
      // not strand routing. The failure floor ignores completed handoffs.
      log.warn({ err, conversationId }, 'could not publish the committed handoff reply')
    })

    if (handoff) {
      for (const publish of announcements) await publish()
      return
    }

    if (result.status === 'answered') {
      if (!involvement) {
        throw new Error('assistant answer requires an involvement')
      }
      // Only a validated answer stamps the inactivity clock and can later be
      // interpreted as an assumed resolution.
      await recordAssistantAnswer(involvement.id, {
        sources: result.citations.map((c) => ({
          type: c.type,
          id: c.id,
          title: c.title,
          url: c.url,
        })),
      })
    }
  } catch (err) {
    // The insert and preview were rolled back together. Cancellation
    // must never trigger another handoff through the failure floor.
    if (err instanceof SupersededAnswer) {
      if (streamed) {
        publishTurnSignal({
          kind: 'assistant_delta',
          conversationId,
          text: '',
          at: new Date().toISOString(),
        })
        await turnSignals
      }
      return
    }
    // An abort is a cancellation, not a failure, and must not escalate.
    if (err instanceof Error && err.name === 'AbortError') throw err
    // The leak guard gets its own log line: an internal-content near-miss is a
    // different operational event than a provider failure, even though both
    // resolve the same way for the customer (a human takes over).
    if (err instanceof InternalSourcedReplyError) {
      log.error({ conversationId }, 'internal-sourced reply blocked; escalating to a human')
    } else {
      log.error({ err, conversationId }, 'assistant turn failed; escalating to a human')
    }
    await endActivityTrace()
    try {
      await runAssistantFailureFloor(conversationId, assistantPrincipalId, opts?.workflowWait)
    } catch (floorErr) {
      // A broken floor must stay observable: log it and surface the ORIGINAL
      // failure to the caller's catch instead of masking it with the floor's.
      log.error({ err: floorErr, conversationId }, 'assistant failure floor could not hand off')
      throw err
    }
  } finally {
    // The abort path and any early exit end the trace here.
    await endActivityTrace()
  }
}

class SupersededAnswer extends Error {}

/** The defense-in-depth leak guard's own error type, so the failure floor can
 *  log it distinctly from an ordinary provider failure. */
class InternalSourcedReplyError extends Error {
  constructor() {
    super('refusing to persist an internal-sourced customer reply')
  }
}

/**
 * Failure floor: a hard turn failure must not strand the customer with a
 * vanished typing indicator and no reply. There is no model-authored text to
 * persist — and the server never authors words as Quackback AI — so the honest
 * terminal outcome is a human handoff: stageAssistantHandoff opens and
 * routes the conversation, and its system message ("Connecting you to the
 * team") is what the customer sees. Deliberately NOT surface-scoped: a
 * workflow-step turn serves the same waiting customer, so its failure
 * escalates identically.
 */
async function runAssistantFailureFloor(
  conversationId: ConversationId,
  assistantPrincipalId: PrincipalId,
  workflowWait?: AssistantWait
): Promise<void> {
  // Re-check ownership at floor time with FRESH reads (never state from the
  // failed turn): a human may have replied and another turn may have handed
  // off while this one was failing. Either way the conversation is in human
  // hands and the floor must stay out.
  const rowsNow = await loadConversationThread(conversationId)
  const messagesNow = mapRowsToThreadMessages(rowsNow, assistantPrincipalId)
  if (!respondEligible(messagesNow)) return
  // One latest-row read answers both involvement questions — same invariant
  // as the pre-turn gate.
  const publish = await db.transaction(async (tx) => {
    // The reply path also locks the conversation before the involvement.
    const [chat] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('no key update')
    if (!chat) return
    const latest = await getLatestInvolvement(conversationId, tx)
    if (latest?.status === 'handed_off') return
    const involvement =
      latest?.status === 'active'
        ? latest
        : await openInvolvement({ conversationId, triggeredBy: 'first_touch' }, tx)
    if (!(await recordHandoff(involvement.id, 'system_error', tx))) return
    return stageHandoff(
      tx,
      conversationId,
      involvement.id,
      'system_error',
      { principalId: assistantPrincipalId },
      undefined,
      workflowWait
    )
  })
  await publish?.()
}

/** The teammate-facing handoff note for a turn that filed actions to confirm. */
function proposalHandoffNote(proposed: readonly { summary: string }[]) {
  const summaries = proposed.map((p) => p.summary.trim().replace(/[.!?]+$/u, ''))
  return {
    reason: 'awaiting_confirmation' as const,
    customerNeed:
      summaries.length === 1
        ? `a teammate to confirm this action: ${summaries[0]}`
        : `a teammate to confirm these actions: ${summaries.join('; ')}`,
    attempted: [],
    recommendedNextStep: 'Confirm or decline the action card in this conversation',
  }
}

async function stageHandoff(
  tx: Transaction,
  conversationId: ConversationId,
  involvementId: AssistantInvolvementId,
  reason: AssistantHandoffReason,
  author: ConversationAuthorInput,
  note?: Parameters<typeof appendAssistantHandoffNote>[1],
  workflowWait?: AssistantWait
) {
  const publishNote = note
    ? await appendAssistantHandoffNote(conversationId, note, author, tx)
    : undefined
  const staged = await stageAssistantHandoff(tx, conversationId, author.principalId)
  await enqueueHandoff(tx, involvementId, conversationId, staged.team, reason, author, workflowWait)
  return async () => {
    try {
      publishNote?.()
      await staged.publish()
    } catch (err) {
      // The recovery job owns the durable work. Do not announce twice.
      log.warn({ err, conversationId }, 'could not publish the committed handoff')
    }
  }
}

export { attributeCsatIfLastHandler } from './assistant.involvement'
