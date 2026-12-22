/**
 * Assistant involvement service — the audit/KPI unit for Quackback AI.
 *
 * One `assistant_involvements` row per conversation Quackback AI engages. The locked
 * outcome semantics (converged across the market references) live here as pure,
 * unit-tested functions; persistence is a thin layer over them. The inactivity
 * TIMER that drives an assumed resolution is wired in the next wave — this wave
 * only encodes the rule that decides whether one may be recorded.
 */
import {
  db,
  assistantInvolvements,
  conversationMessages,
  conversations,
  and,
  eq,
  inArray,
  lte,
  gt,
  lt,
  isNull,
  notExists,
  or,
  desc,
  sql,
  type AssistantInvolvementSource,
  type AssistantInvolvementStatus,
  type AssistantInvolvementTrigger,
  type AssistantHandoffReason,
} from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import { logger } from '@/lib/server/logger'
import { notTestConversation } from '@/lib/server/test-data'
import type { AssistantInvolvementId, ConversationId } from '@quackback/ids'
import { classifyConversationAttributes } from '@/lib/server/domains/conversation-attributes/ai-classification.service'
import { getAssistantPrincipal } from './assistant.principal'
import { surveyStillApplies } from './assistant.survey'

const log = logger.child({ component: 'assistant-involvement' })

export type AssistantInvolvement = typeof assistantInvolvements.$inferSelect

/**
 * Inactivity window before a thread with no customer reply after Quackback AI's last
 * answer is assumed resolved. The stale-involvement sweep
 * (`finalizeStaleAssistantInvolvements`) trips it; the pure eligibility rule
 * defaults to the same window. Single source for both.
 */
export const ASSUMED_RESOLUTION_INACTIVITY_MINUTES = 10

/**
 * The Quackback AI inbox buckets, mapped to involvement lifecycle statuses — the
 * outcome vocabulary the "Quackback AI" inbox view filters and counts by.
 */
export const AI_INBOX_BUCKETS = {
  resolved: ['resolved_confirmed', 'resolved_assumed'],
  escalated: ['handed_off'],
  pending: ['active'],
} as const satisfies Record<string, AssistantInvolvementStatus[]>

export type AiInboxBucket = keyof typeof AI_INBOX_BUCKETS

/**
 * Conversation-count per Quackback AI inbox bucket, for the inbox nav badges. One
 * grouped scan of `assistant_involvements` (there is one row per conversation
 * Quackback AI engaged), folded into the three buckets.
 */
export async function countAssistantInboxBuckets(
  exec: Executor = db
): Promise<Record<AiInboxBucket, number>> {
  const rows = await exec
    .select({ status: assistantInvolvements.status, n: sql<number>`count(*)::int` })
    .from(assistantInvolvements)
    // Badges count real conversations; a teammate's test thread is not work.
    .where(notTestConversation(assistantInvolvements.conversationId))
    .groupBy(assistantInvolvements.status)
  const byStatus = new Map(rows.map((r) => [r.status, r.n]))
  const sum = (statuses: readonly AssistantInvolvementStatus[]) =>
    statuses.reduce((total, s) => total + (byStatus.get(s) ?? 0), 0)
  return {
    resolved: sum(AI_INBOX_BUCKETS.resolved),
    escalated: sum(AI_INBOX_BUCKETS.escalated),
    pending: sum(AI_INBOX_BUCKETS.pending),
  }
}

// --------------------------------------------------------------- pure rules ---

/** Context the outcome rules reason over (all supplied by the caller). */
export interface OutcomeContext {
  /** Quackback AI produced a substantive answer this involvement (a greeting is not one). */
  gaveRealAnswer: boolean
  /** Minutes since the customer's last activity after Quackback AI's real answer. */
  inactivityMinutes: number
  /** The customer came back needing help after the assumed window. */
  customerReturned: boolean
}

/**
 * Whether an assumed resolution may be recorded: only after a real answer,
 * only past the inactivity window, and never once the customer has returned
 * needing help (which voids it).
 */
export function assumedResolutionEligible(
  ctx: OutcomeContext,
  thresholdMinutes: number = ASSUMED_RESOLUTION_INACTIVITY_MINUTES
): boolean {
  if (!ctx.gaveRealAnswer) return false
  if (ctx.customerReturned) return false
  return ctx.inactivityMinutes >= thresholdMinutes
}

/** Whether a confirmed resolution may be recorded: a real answer the customer explicitly affirmed. */
export function confirmedResolutionEligible(ctx: {
  gaveRealAnswer: boolean
  explicitAffirmation: boolean
}): boolean {
  return ctx.gaveRealAnswer && ctx.explicitAffirmation
}

/** The terminal status for a recorded outcome. */
export function outcomeStatus(kind: 'confirmed' | 'assumed'): AssistantInvolvementStatus {
  return kind === 'confirmed' ? 'resolved_confirmed' : 'resolved_assumed'
}

// -------------------------------------------------------------- persistence ---

/** Open a fresh involvement for a conversation Quackback AI is engaging. */
export async function openInvolvement(
  input: { conversationId: ConversationId; triggeredBy: AssistantInvolvementTrigger },
  exec: Executor = db
): Promise<AssistantInvolvement> {
  const [row] = await exec
    .insert(assistantInvolvements)
    .values({ conversationId: input.conversationId, triggeredBy: input.triggeredBy })
    .returning()
  return row
}

/** The currently-active involvement for a conversation, or null. */
export async function getActiveInvolvement(
  conversationId: ConversationId,
  exec: Executor = db
): Promise<AssistantInvolvement | null> {
  const [row] = await exec
    .select()
    .from(assistantInvolvements)
    .where(
      and(
        eq(assistantInvolvements.conversationId, conversationId),
        eq(assistantInvolvements.status, 'active')
      )
    )
    .orderBy(desc(assistantInvolvements.createdAt))
    .limit(1)
  return row ?? null
}

/** The most recent involvement for a conversation regardless of status, or null. */
export async function getLatestInvolvement(
  conversationId: ConversationId,
  exec: Executor = db
): Promise<AssistantInvolvement | null> {
  const [row] = await exec
    .select()
    .from(assistantInvolvements)
    .where(eq(assistantInvolvements.conversationId, conversationId))
    .orderBy(desc(assistantInvolvements.createdAt), desc(assistantInvolvements.id))
    .limit(1)
  return row ?? null
}

/**
 * Record the outcome of one answered turn on the involvement in a single UPDATE:
 * the sources Quackback AI cited and the substantive-answer time (the inactivity
 * clock the stale-involvement sweep reads). Handoff is a separate tool-led
 * terminal operation and is recorded through recordHandoff.
 */
export async function recordAssistantAnswer(
  id: AssistantInvolvementId,
  input: { sources: AssistantInvolvementSource[]; at?: Date },
  exec: Executor = db
): Promise<void> {
  const at = input.at ?? new Date()
  await exec
    .update(assistantInvolvements)
    .set({
      sources: input.sources,
      lastAssistantAnswerAt: at,
    })
    .where(eq(assistantInvolvements.id, id))
}

/**
 * Record a hand-off: Quackback AI decided THAT it escalates and why (never WHERE).
 * Returns the updated row, or null when the involvement was no longer active —
 * the same conditional-UPDATE guard as recordOutcome, so concurrent turns
 * cannot double-record a handoff. Callers must skip the conversation-side
 * handoff effects (system message, routing, events) on null.
 */
export async function recordHandoff(
  id: AssistantInvolvementId,
  reason: AssistantHandoffReason,
  exec: Executor = db
): Promise<AssistantInvolvement | null> {
  const [row] = await exec
    .update(assistantInvolvements)
    .set({ status: 'handed_off', handoffReason: reason, endedAt: new Date() })
    .where(and(eq(assistantInvolvements.id, id), eq(assistantInvolvements.status, 'active')))
    .returning()
  return row ?? null
}

/**
 * Record a resolution outcome — at most one per conversation. Returns the
 * updated row, or null if a terminal outcome was already recorded (the
 * at-most-one guard, enforced with a conditional UPDATE so concurrent callers
 * cannot double-record).
 */
export async function recordOutcome(
  id: AssistantInvolvementId,
  kind: 'confirmed' | 'assumed',
  exec: Executor = db
): Promise<AssistantInvolvement | null> {
  // A retry only transitions an active involvement. Store the event in the
  // same transaction so a committed transition also guarantees its dispatch job.
  return exec.transaction(async (tx) => {
    const [row] = await tx
      .update(assistantInvolvements)
      .set({ status: outcomeStatus(kind), endedAt: new Date() })
      .where(
        and(
          eq(assistantInvolvements.id, id),
          // Only a non-terminal involvement can be resolved (at most one outcome).
          eq(assistantInvolvements.status, 'active')
        )
      )
      .returning()
    if (!row) return null
    const { dispatchAssistantResolved, buildEventActor } =
      await import('@/lib/server/events/dispatch')
    const { ensureAssistantPrincipal } =
      await import('@/lib/server/domains/assistant/assistant.principal')
    const assistant = await ensureAssistantPrincipal(tx)
    await dispatchAssistantResolved(
      buildEventActor({
        principalId: assistant.id,
        displayName: assistant.displayName ?? undefined,
      }),
      row.conversationId,
      row.status,
      tx
    )
    return row
  })
}

/**
 * Positive end of the 1-5 CSAT scale — the threshold treated as the customer's
 * explicit affirmation of Quackback AI's answer.
 */
const POSITIVE_CSAT_RATING = 4

/**
 * Both the fast path and worker retries use the score on file. A correction
 * keeps the first submission time even if another session has since started.
 * Only the worker and an explicit correction may change the outcome.
 */
async function applySurvey(
  conversationId: ConversationId,
  rating: number,
  update: { kind: 'score' } | { kind: 'outcome'; submittedAt: Date }
): Promise<void> {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ rating: conversations.csatRating, submittedAt: conversations.csatSubmittedAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('no key update')
    if (!current) return
    const eventTime = update.kind === 'outcome' ? update.submittedAt : undefined
    if (current.submittedAt && eventTime && current.submittedAt.getTime() !== eventTime.getTime())
      return

    const at = current.submittedAt ?? eventTime
    const score = current.rating ?? rating
    const [involvement] = await tx
      .select({
        id: assistantInvolvements.id,
        status: assistantInvolvements.status,
        rating: assistantInvolvements.rating,
        lastAssistantAnswerAt: assistantInvolvements.lastAssistantAnswerAt,
      })
      .from(assistantInvolvements)
      .where(
        and(
          eq(assistantInvolvements.conversationId, conversationId),
          at ? lte(assistantInvolvements.createdAt, at) : undefined
        )
      )
      .orderBy(desc(assistantInvolvements.createdAt), desc(assistantInvolvements.id))
      .limit(1)
      .for('update')
    if (!involvement) return

    // Attribution and resolution are independent. A handoff can still have
    // a score, and a teammate reply must not prevent a retraction.
    if (involvement.rating !== score && (await assistantRepliedLast(tx, conversationId, at))) {
      await setInvolvementRating(involvement.id, score, tx)
    }
    if (update.kind === 'score') return

    const positive = score >= POSITIVE_CSAT_RATING
    if (involvement.status === 'resolved_confirmed' && !positive) {
      // Preserve the original end time. Never promote an assumed resolution
      // back to confirmed, which would emit assistant.resolved a second time.
      await tx
        .update(assistantInvolvements)
        .set({ status: 'resolved_assumed' })
        .where(eq(assistantInvolvements.id, involvement.id))
      return
    }
    if (involvement.status !== 'active' || !involvement.lastAssistantAnswerAt) return
    if (!confirmedResolutionEligible({ gaveRealAnswer: true, explicitAffirmation: positive }))
      return
    if (
      !(await surveyStillApplies(
        tx,
        conversationId,
        update.submittedAt,
        involvement.lastAssistantAnswerAt
      ))
    )
      return
    await recordOutcome(involvement.id, 'confirmed', tx)
  })
}

async function assistantRepliedLast(tx: Executor, conversationId: ConversationId, at?: Date) {
  const assistant = await getAssistantPrincipal(tx)
  if (!assistant) return false
  // A teammate message removed after submission was still visible at the time.
  const [last] = await tx
    .select({ principalId: conversationMessages.principalId })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'agent'),
        eq(conversationMessages.isInternal, false),
        at ? lte(conversationMessages.createdAt, at) : undefined,
        at
          ? or(isNull(conversationMessages.deletedAt), gt(conversationMessages.deletedAt, at))
          : isNull(conversationMessages.deletedAt)
      )
    )
    .orderBy(desc(conversationMessages.createdAt), desc(conversationMessages.id))
    .limit(1)
  return last?.principalId === assistant.id
}

/** First submissions and corrections use the same idempotent reaction.
 * Let write failures reach the queue so a retry can finish the update. */
export function confirmResolutionFromCsat(
  conversationId: ConversationId,
  rating: number,
  submittedAt: Date
): Promise<void> {
  return applySurvey(conversationId, rating, { kind: 'outcome', submittedAt })
}

export const reconcileResolutionAfterCsatChange = confirmResolutionFromCsat

export function attributeCsatIfLastHandler(conversationId: ConversationId, rating: number) {
  return applySurvey(conversationId, rating, { kind: 'score' })
}

/**
 * Resume only the latest involvement if its resolution was assumed. A correction
 * to an earlier survey can leave an older involvement in this state even after
 * a handoff. Returning that row would bypass the orchestrator's handoff check.
 */
export async function voidAssumedResolutionForConversation(
  conversationId: ConversationId,
  exec: Executor = db
): Promise<AssistantInvolvement | null> {
  const latest = exec
    .select({ id: assistantInvolvements.id })
    .from(assistantInvolvements)
    .where(eq(assistantInvolvements.conversationId, conversationId))
    .orderBy(desc(assistantInvolvements.createdAt), desc(assistantInvolvements.id))
    .limit(1)
  const [row] = await exec
    .update(assistantInvolvements)
    .set({ status: 'active', endedAt: null })
    .where(
      and(
        inArray(assistantInvolvements.id, latest),
        eq(assistantInvolvements.status, 'resolved_assumed')
      )
    )
    .returning()
  return row ?? null
}

/**
 * Sweep active involvements whose last answer has gone quiet and record an
 * assumed resolution on each, in one set-based UPDATE. An involvement qualifies
 * when it is still active (the at-most-one guard — a resolved/handed-off one is
 * excluded), its last real answer is older than the inactivity window (a NULL
 * answer time fails the `<` and is excluded too), and no non-deleted customer
 * message has arrived since (a later one means they returned needing help, which
 * voids the assumption). Returns how many were resolved. Called from the
 * periodic snooze-sweep tick.
 */
export async function finalizeStaleAssistantInvolvements(
  thresholdMinutes: number = ASSUMED_RESOLUTION_INACTIVITY_MINUTES,
  exec: Executor = db,
  now: Date = new Date()
): Promise<{ resolved: number }> {
  const cutoff = new Date(now.getTime() - thresholdMinutes * 60_000)
  const laterCustomerMessage = exec
    .select({ one: sql`1` })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, assistantInvolvements.conversationId),
        eq(conversationMessages.senderType, 'visitor'),
        isNull(conversationMessages.deletedAt),
        gt(conversationMessages.createdAt, assistantInvolvements.lastAssistantAnswerAt)
      )
    )
  const resolvedRows = await exec
    .update(assistantInvolvements)
    .set({ status: 'resolved_assumed', endedAt: new Date() })
    .where(
      and(
        eq(assistantInvolvements.status, 'active'),
        lt(assistantInvolvements.lastAssistantAnswerAt, cutoff),
        notExists(laterCustomerMessage)
      )
    )
    .returning({
      id: assistantInvolvements.id,
      conversationId: assistantInvolvements.conversationId,
    })
  // AI attribute classification (AI-ATTRIBUTES-PARITY-SPEC.md Phase 1): the
  // inactivity "job done" moment. Fire-and-forget per conversation — the
  // classifier is itself flag-gated and never throws, so this never slows
  // down or risks the sweep tick itself; the extra catch here is defense in
  // depth in case that contract is ever violated.
  for (const row of resolvedRows) {
    void classifyConversationAttributes(row.conversationId, { trigger: 'inactivity' }).catch(
      (err) => {
        log.warn(
          { err, conversationId: row.conversationId },
          'inactivity-close attribute classification failed'
        )
      }
    )
  }
  return { resolved: resolvedRows.length }
}

/** Attach a CSAT rating (recorded when Quackback AI was the last handler). */
export async function setInvolvementRating(
  id: AssistantInvolvementId,
  rating: number,
  exec: Executor = db
): Promise<void> {
  await exec.update(assistantInvolvements).set({ rating }).where(eq(assistantInvolvements.id, id))
}
