import { isDeepStrictEqual } from 'node:util'
import type { ConversationId } from '@quackback/ids'
import { and, assistantInvolvements, desc, eq, lte, type Transaction } from '@/lib/server/db'
import { addOfficeHoursSeconds, type EngineSchedule } from '../office-hours/office-hours.service'
import { responseCycles, responseMessagesSince } from './sla.messages'
import { snoozedSpans, withExcludedSpans } from './sla.pause-history'
import type { SlaApplied } from './sla.service'

// The same original deadline is needed for both the markers and
// shifting any pending reminder through a snooze.
export function priorResponseClock(
  stamp: SlaApplied,
  cycleAt: string | null | undefined
): SlaApplied {
  const prior = stamp.displacedNextResponse
  return prior && prior.nextResponseCycleAt === cycleAt ? { ...stamp, ...prior } : stamp
}

/**
 * A handoff can wait in the queue or park on a timer while a teammate helps
 * the visitor. Read the messages after locking the conversation. Earlier
 * reactions may already have finished against a different policy or none.
 */
export async function handoffResponses(
  tx: Transaction,
  conversationId: ConversationId,
  at: Date,
  schedule: EngineSchedule,
  stamp: SlaApplied,
  previous: SlaApplied | null
): Promise<Partial<SlaApplied>> {
  // Like the ordinary recorders, next response requires a first response target.
  if (!stamp.firstResponseDueAt) return {}
  const [latest] = await tx
    .select({ since: assistantInvolvements.endedAt })
    .from(assistantInvolvements)
    .where(
      and(
        eq(assistantInvolvements.conversationId, conversationId),
        eq(assistantInvolvements.status, 'handed_off'),
        lte(assistantInvolvements.endedAt, at)
      )
    )
    .orderBy(desc(assistantInvolvements.endedAt))
    .limit(1)
  const since = latest?.since
  if (!since) return {}

  const patch: Partial<SlaApplied> = { responsesSince: since.toISOString() }
  if (stamp.pauseOnSnooze && stamp.nextResponseTargetSecs) {
    // Retain pauses before application for a question already in flight.
    // The normal ledger takes over at application, even mid-snooze.
    const spans = await snoozedSpans(conversationId, since, tx)
    patch.pausedSpans = spans
      .filter((span) => span.from < at)
      .map(({ from, until }) => ({
        from: from.toISOString(),
        until: (until && until < at ? until : at).toISOString(),
      }))
  }

  const samePolicy =
    previous?.policyId === stamp.policyId &&
    previous.nextResponseTargetSecs === stamp.nextResponseTargetSecs &&
    previous.pauseOnSnooze === stamp.pauseOnSnooze &&
    isDeepStrictEqual(previous.scheduleSnapshot, stamp.scheduleSnapshot)
  const repeated = samePolicy && previous.responsesSince === patch.responsesSince
  // Capture only the automated replies this read can see, using the same
  // snapshot as the first deadline. A later commit can have an earlier
  // timestamp. Keep the original list across repeats, including an empty
  // list or a continuing policy from before this field was recorded.
  const excluded = repeated ? (previous.handoffExcludedMessageIds ?? []) : undefined
  // Use the same handoff and policy checks as the reply history above.
  // Changing the first response or resolution target alone does not
  // erase an answer. The new targets still determine their own deadlines.
  if (repeated) patch.handoffReplyCutoff = previous.handoffReplyCutoff ?? previous.appliedAt
  const history = await responseMessagesSince(conversationId, since, tx, {
    appliedAt: stamp.appliedAt,
    handoffReplyCutoff: patch.handoffReplyCutoff,
    handoffExcludedMessageIds: excluded,
  })
  patch.handoffExcludedMessageIds =
    excluded ?? history.flatMap((m) => (m.automaticId ? [m.automaticId] : []))
  const messages = excluded ? history : history.filter((m) => !m.automaticId)
  if (repeated) {
    // A withdrawal can start before the original read and commit later.
    // Preserve any settlement the earlier application actually observed.
    const visibleCount = messages.length
    for (const settledAt of [previous.firstResponseAt, previous.nextResponseAt]) {
      if (!settledAt) continue
      const reply = new Date(settledAt)
      if (!messages.some((m) => m.kind === 'reply' && m.at.getTime() === reply.getTime())) {
        messages.push({ at: reply, kind: 'reply' })
      }
    }
    if (messages.length !== visibleCount) messages.sort((a, b) => a.at.getTime() - b.at.getTime())
  }
  const first = messages.find((m) => m.kind === 'reply' && m.at > since)
  if (!first) return patch
  patch.firstResponseAt = first.at.toISOString()

  const target = stamp.nextResponseTargetSecs
  if (!target) return patch
  const question = responseCycles(messages, since, first.at).at(-1)
  if (!question || question.reply) {
    // A withdrawal can start before this read and commit afterwards. Keep
    // the answer we saw so a late question cannot reopen a settled clock.
    // A question and reply in the same millisecond leave no cycle to read.
    const lastReply = messages.filter((m) => m.kind === 'reply').at(-1)
    if (
      lastReply &&
      messages.some((m) => m.kind === 'opener' && m.at > first.at && m.at <= lastReply.at)
    ) {
      patch.nextResponseAt = lastReply.at.toISOString()
    }
    return patch
  }

  const { opener } = question
  patch.nextResponseCycleAt = opener.toISOString()
  patch.nextResponseDueAt = withExcludedSpans(
    addOfficeHoursSeconds(schedule, opener, target),
    patch,
    opener
  ).toISOString()
  if (samePolicy) {
    const original = priorResponseClock(previous, patch.nextResponseCycleAt)
    if (original.nextResponseCycleAt !== patch.nextResponseCycleAt) return patch
    // A repeat can keep the update running. Its removal may still reveal
    // the saved question on the next application.
    if (repeated && previous.nextResponseCycleAt === patch.nextResponseCycleAt) {
      patch.displacedNextResponse = previous.displacedNextResponse
    }
    // Compare the policy inputs. A snooze can move a deadline without
    // starting a new question. Reporting a breach and notifying workflows
    // are independent, so neither marker implies the other.
    patch.nextResponseBreachedAt = original.nextResponseBreachedAt
    patch.nextResponseWarningOrigin = original.nextResponseWarningOrigin ?? original.appliedAt
    patch.nextResponseWarningFiredAt = original.nextResponseWarningFiredAt
    patch.nextResponseBreachTriggerFiredAt = original.nextResponseBreachTriggerFiredAt
  }
  return patch
}
