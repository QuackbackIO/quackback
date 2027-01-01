/**
 * `event-reactions` job handler: one event's reactions that read state an
 * earlier event left (SLA clocks, pair-ticket reopen, ticket first response,
 * CSAT attribution and resolution, the GitHub issue state of a ticket opened
 * from an issue; see
 * `event-reactions.ts`, including why they do not rely on the queue's order).
 */
import type { ConversationId } from '@quackback/ids'
import { confirmResolutionFromCsat } from '@/lib/server/domains/assistant/assistant.involvement'
import { recordSlaFromEvent } from '@/lib/server/domains/sla/sla.event-hooks'
import {
  autoReopenPairTicketFromEvent,
  recomputePairTicketFirstResponseFromEvent,
} from '@/lib/server/domains/tickets/ticket.event-hooks'
import { syncGitHubIssueFromTicketEvent } from '@/lib/server/domains/conversation/conversation.github-tickets'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { EVENT_REACTIONS_QUEUE, runReactionJob } from './event-reactions'

export function runEventReactions(job: ClaimedJob): Promise<void> {
  return runReactionJob(EVENT_REACTIONS_QUEUE, job, {
    sla: (event) => recordSlaFromEvent(event),
    'pair-ticket-reopen': (event) => autoReopenPairTicketFromEvent(event),
    'ticket-first-response': (event) => recomputePairTicketFirstResponseFromEvent(event),
    'github-issue-state': (event) => syncGitHubIssueFromTicketEvent(event),
    // Bound to the involvement the rating was given about, by its time.
    'assistant-csat-confirm': (event) => {
      if (
        event.type !== 'conversation.csat_submitted' &&
        event.type !== 'conversation.csat_changed'
      )
        return undefined
      const submittedAt = new Date(event.data.submittedAt)
      // A correction's own timestamp may refer to a completely different
      // exchange. Only first submissions can fall back to the event time.
      if (event.type === 'conversation.csat_changed' && Number.isNaN(submittedAt.getTime())) {
        throw new Error('Changed rating is missing its original submission time')
      }
      return confirmResolutionFromCsat(
        event.data.conversation.id as ConversationId,
        event.data.rating,
        Number.isNaN(submittedAt.getTime()) ? new Date(event.timestamp) : submittedAt
      )
    },
  })
}
