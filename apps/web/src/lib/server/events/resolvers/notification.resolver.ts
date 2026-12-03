/**
 * Notification sink resolver (EVENTING-V2 WO-8c) — the per-user fan-out:
 * subscriber email + in-app, @-mentions, changelog subscribers, and status-page
 * subscribers, each with their own audience gating and the notification
 * preference matrix.
 *
 * This is the trickiest sink, so the transitional implementation DELEGATES to
 * the already-tested builders in targets.ts (via the reconstructed EventData +
 * hook context) rather than re-porting ~700 lines and risking a parity gap.
 * A later phase folds the builders in and retires the legacy module. See
 * to-legacy-event.ts for the actor-fidelity caveat.
 */
import { buildHookContext } from '../hook-context'
import { toLegacyEvent } from '../to-legacy-event'
import {
  SUBSCRIBER_EVENT_TYPES,
  MENTION_EVENT_TYPES,
  getSubscriberTargets,
  getMentionTargets,
  getChangelogSubscriberTargets,
  getStatusSubscriberTargets,
  getConversationAssignedTargets,
  getTicketAssignedTargets,
  getPostOwnerAssignedTargets,
  getPostSubscriberAddedTargets,
  getAssistantHandedOffTargets,
  getConversationNoteMentionedTargets,
  getTicketStatusChangedTargets,
  getTicketRepliedTargets,
  getTicketNoteAddedTargets,
  getTicketExternalStatusChangedTargets,
  getTicketSubscriberAddedTargets,
  getMessageCreatedTargets,
  getTicketCreatedEmailTargets,
  getTicketRepliedEmailTargets,
  getTicketSharedEmailTargets,
  getTicketResolvedEmailTargets,
  getTicketAssignedEmailTargets,
  getSlaEmailTargets,
  getConversationNoteMentionedEmailTargets,
  getTicketDueTargets,
  getTicketDueEmailTargets,
  getModerationDecisionTargets,
} from '../targets'
import { dropSwitchedOffEmail } from '../email-switch-filter'
import { getMonitorAlertTargets } from '../monitor-alert-targets'
import { isMonitorAlertEvent } from '@/lib/shared/status-monitor-alert'
import type { SinkResolver } from './registry'
import type { DomainEvent } from '../envelope'
import type { EventData } from '../types'
import type { HookContext } from '../hook-context'
import type { HookTarget } from '../hook-types'

const SUBSCRIBER_SET = new Set<string>(SUBSCRIBER_EVENT_TYPES)
const MENTION_SET = new Set<string>(MENTION_EVENT_TYPES)
/** Status events that drive the status-subscription fan-out: the two
 *  publishes, and an update posted with "Notify subscribers". */
const STATUS_NOTIFY_SET = new Set<string>([
  'status.incident_created',
  'status.maintenance_scheduled',
  'status.incident_updated',
])

/**
 * Support-inbox "bell" events: each resolves to at most one notification target
 * from the payload/DB (no hook context needed). One table, so `interestedIn` and
 * the resolve loop share a single source of truth — adding a bell is one entry,
 * not a Set line plus a branch that must stay aligned. (ticket.status_changed and
 * message.created were relocated onto these events on `next`.)
 */
type BellBuilder = (event: EventData) => Promise<HookTarget | null> | HookTarget | null
const BELL_BUILDERS: Record<string, BellBuilder> = {
  'conversation.assigned': getConversationAssignedTargets,
  'ticket.assigned': getTicketAssignedTargets,
  'post.owner_assigned': getPostOwnerAssignedTargets,
  'post.subscriber_added': getPostSubscriberAddedTargets,
  'assistant.handed_off': getAssistantHandedOffTargets,
  'conversation.note_mentioned': getConversationNoteMentionedTargets,
  'ticket.status_changed': getTicketStatusChangedTargets,
  'ticket.replied': getTicketRepliedTargets,
  'ticket.note_added': getTicketNoteAddedTargets,
  'ticket.external_status_changed': getTicketExternalStatusChangedTargets,
  'ticket.subscriber_added': getTicketSubscriberAddedTargets,
  'message.created': getMessageCreatedTargets,
  'ticket.due_soon': getTicketDueTargets,
  'ticket.overdue': getTicketDueTargets,
}

/**
 * Per-recipient EMAIL builders. Unlike the bells, these fan out one
 * `type: 'email'` target per recipient and need the hook context
 * (portalBaseUrl/workspaceName/logoUrl), so they're kept in their own table —
 * built once per resolve, shared by every matching builder. A type can appear
 * in both tables (ticket.replied and conversation.note_mentioned each resolve
 * a bell AND emails); their targets concat.
 */
type EmailBuilder = (event: EventData, context: HookContext) => Promise<HookTarget[]>
const EMAIL_BUILDERS: Record<string, EmailBuilder> = {
  'ticket.created': getTicketCreatedEmailTargets,
  'ticket.replied': getTicketRepliedEmailTargets,
  'ticket.status_changed': getTicketResolvedEmailTargets,
  'ticket.assigned': getTicketAssignedEmailTargets,
  'ticket.subscriber_added': getTicketSharedEmailTargets,
  'sla.approaching_breach': getSlaEmailTargets,
  'sla.breached': getSlaEmailTargets,
  'ticket.due_soon': getTicketDueEmailTargets,
  'ticket.overdue': getTicketDueEmailTargets,
  'conversation.note_mentioned': getConversationNoteMentionedEmailTargets,
  // The author's bell and email for the team's decision on their held item.
  'post.approved': getModerationDecisionTargets,
  'post.rejected': getModerationDecisionTargets,
  'comment.approved': getModerationDecisionTargets,
  'comment.rejected': getModerationDecisionTargets,
}

export const notificationResolver: SinkResolver = {
  sink: 'notification',
  interestedIn(type: string): boolean {
    return (
      SUBSCRIBER_SET.has(type) ||
      MENTION_SET.has(type) ||
      STATUS_NOTIFY_SET.has(type) ||
      type in BELL_BUILDERS ||
      type in EMAIL_BUILDERS ||
      isMonitorAlertEvent(type)
    )
  },
  async resolve(event: DomainEvent): Promise<HookTarget[]> {
    const legacy = toLegacyEvent(event)
    const out: HookTarget[] = []

    // Subscriber/mention/status fan-outs and the per-recipient email builders
    // all need the hook context; the bells resolve a single recipient from the
    // payload/DB and don't. Build it ONCE, shared by every matching builder.
    const emailBuilder = EMAIL_BUILDERS[event.type]
    const needsContext =
      SUBSCRIBER_SET.has(event.type) ||
      MENTION_SET.has(event.type) ||
      STATUS_NOTIFY_SET.has(event.type) ||
      isMonitorAlertEvent(event.type) ||
      Boolean(emailBuilder)

    if (needsContext) {
      const context = await buildHookContext()
      if (!context) throw new Error('Failed to build notification hook context')
      if (SUBSCRIBER_SET.has(event.type)) {
        out.push(
          ...(event.type === 'changelog.published'
            ? await getChangelogSubscriberTargets(legacy, context)
            : await getSubscriberTargets(legacy, context))
        )
      }
      if (MENTION_SET.has(event.type)) {
        out.push(...(await getMentionTargets(legacy, context)))
      }
      if (STATUS_NOTIFY_SET.has(event.type)) {
        out.push(...(await getStatusSubscriberTargets(legacy, context)))
      }
      if (emailBuilder) {
        out.push(...(await emailBuilder(legacy, context)))
      }
      // A monitor's Down and Up alerts: the bell, and the Down alert email.
      if (isMonitorAlertEvent(event.type)) {
        out.push(...(await getMonitorAlertTargets(legacy, context)))
      }
    }

    // Support-inbox bell (at most one target). `await` normalizes the one
    // synchronous builder (note-mention) alongside the async ones.
    const bell = BELL_BUILDERS[event.type]
    if (bell) {
      const t = await bell(legacy)
      if (t) out.push(t)
    }

    // An email the workspace turned off is not queued at all; the bells stay.
    return dropSwitchedOffEmail(event.type, out)
  },
}
