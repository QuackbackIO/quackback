/**
 * Email hook handler.
 * Sends email notifications to subscribers when events occur.
 */

import {
  sendStatusChangeEmail,
  sendNewCommentEmail,
  sendChangelogPublishedEmail,
  sendPostMentionEmail,
  sendStatusIncidentPublishedEmail,
  sendStatusMaintenanceScheduledEmail,
  sendStatusIncidentUpdateEmail,
  sendTicketEventEmail,
  sendNoteMentionEmail,
  sendModerationDecisionEmail,
  sendStatusDownAlertEmail,
  sendStatusCertExpiringEmail,
  slaClockLabel,
} from '@quackback/email'
import type {
  EmailResult,
  IncidentImpact,
  SendingIdentity,
  StatusUpdateImpact,
} from '@quackback/email'
import {
  ticketEmailPurpose,
  type EmailPurposeId,
  type TicketEmailPurpose,
} from '@quackback/email/purposes'
import type { ChangelogId, TicketId } from '@quackback/ids'
import type {
  HookHandler,
  HookResult,
  HookRunContext,
  EmailTarget,
  EmailConfig,
  TicketEmailConfig,
  NoteMentionEmailConfig,
  ModerationDecisionEmailConfig,
} from '../hook-types'
import {
  isModerationDecisionEventType,
  type EventData,
  type EventPostMentionedData,
} from '../types'
import {
  ticketRootMessageId,
  mintTicketOutboundMessageId,
  noteThreadRootMessageId,
  mintNoteOutboundMessageId,
} from '@/lib/server/domains/conversation/conversation.email-channel'
import type { ConversationId } from '@quackback/ids'
import { isRetryableError } from '../hook-utils'
import { withEmailIdempotencyKey } from '@quackback/email/idempotency'
import { permittedSendingIdentity } from '@/lib/server/domains/channel-accounts/outbound-identity'
import { getsAutomatedEmail } from '@/lib/server/domains/principals/blocking'
import { logger } from '@/lib/server/logger'
import type { MonitorAlert } from '@/lib/shared/status-monitor-alert'
import { emailLocaleFor, recipientLocale } from '@/lib/server/email/email-locale'
import {
  formatSlaDueFor,
  localizeStatusEmail,
  maintenanceWindow,
} from '@/lib/server/email/email-labels'

/** The event types whose email is one of the ten ticket-lifecycle kinds. */
const TICKET_EMAIL_EVENT_TYPES = new Set<string>([
  'ticket.created',
  'ticket.replied',
  // A customer ticket shared with someone (kind 'shared').
  'ticket.subscriber_added',
  'ticket.status_changed',
  'ticket.assigned',
  'ticket.due_soon',
  'ticket.overdue',
  'sla.approaching_breach',
  'sla.breached',
])

/**
 * Threading headers for a ticket email. The `created` confirmation IS the thread
 * root (its own Message-ID is the deterministic root id); every later ticket
 * email mints a fresh Message-ID and References the root, so a ticket's emails
 * collapse into one client conversation. The due-soon and overdue alerts carry
 * the ticket id and so join that thread too. SLA emails carry no ticket id
 * (they're conversation-scoped agent alerts) and so thread on nothing.
 *
 * These ids are what we ASK for, which is not always what goes out. A transport
 * that owns the Message-ID header replaces ours and reports back the id it
 * assigned, and this hook has nowhere to keep that id — there is no
 * ticket-scoped equivalent of the conversation threading map — so it is
 * discarded. Two consequences, neither of them a routing bug: a later ticket
 * email then References a root no client ever received, so on that transport
 * the mails do not collapse into one thread; and no ticket email is resolvable
 * by Message-ID. Nothing depends on the second, because a ticket reply routes
 * on its signed `+t` address alone (see conversation.email-inbound.service.ts),
 * never on this id.
 */
function ticketThreading(cfg: TicketEmailConfig): {
  messageId?: string
  inReplyTo?: string
  references?: string[]
} {
  if (!cfg.ticketId) return {}
  const ticketId = cfg.ticketId as TicketId
  const root = ticketRootMessageId(ticketId)
  if (cfg.kind === 'created') {
    // The root email threads on nothing above itself; keep the keys present
    // (value undefined) so the emitted param shape is uniform across kinds.
    return { messageId: root ?? undefined, inReplyTo: undefined, references: undefined }
  }
  return {
    messageId: mintTicketOutboundMessageId(ticketId) ?? undefined,
    inReplyTo: root ?? undefined,
    references: root ? [root] : undefined,
  }
}

/**
 * Why a ticket email is sent. The target builder names it, since only it knows
 * whether the recipient is the customer or a teammate. A job queued before it
 * did carries none; only a reply goes to both audiences, and of the two configs
 * only the customer's names its sender (`fromDisplayName`), so that tells them
 * apart.
 */
function ticketPurpose(cfg: TicketEmailConfig): TicketEmailPurpose {
  if (cfg.purpose) return cfg.purpose
  return ticketEmailPurpose(cfg.kind, cfg.fromDisplayName ? 'customers' : 'team')
}

/**
 * Threading headers for an internal-note @-mention alert. Each send mints its
 * own Message-ID and References the conversation's deterministic note-thread
 * root, so every mention on one conversation lands in a single thread in the
 * teammate's client instead of a stack of unrelated mails. The root lives in a
 * namespace of its own, disjoint from the customer-facing conversation ids, so
 * an internal alert never joins the thread the customer sees.
 *
 * Same caveat as {@link ticketThreading}: on a transport that assigns its own
 * Message-ID the minted id never reaches the wire and the assigned one is
 * discarded, so the alerts thread on a root no client received. Being
 * unroutable is the intended state here either way — the inbound map's
 * authority is the recorded customer-facing ids alone.
 */
function noteMentionThreading(cfg: NoteMentionEmailConfig): {
  messageId?: string
  inReplyTo?: string
  references?: string[]
} {
  if (!cfg.conversationId) return {}
  const conversationId = cfg.conversationId as ConversationId
  const root = noteThreadRootMessageId(conversationId)
  return {
    messageId: mintNoteOutboundMessageId(conversationId) ?? undefined,
    inReplyTo: root ?? undefined,
    references: root ? [root] : undefined,
  }
}

const log = logger.child({ component: 'email' })

/**
 * The From and display name a send goes out with, re-asked HERE rather than
 * trusted from the payload. The target builder resolved the address when the
 * event was enqueued, and this send happens after the queue, which may be
 * minutes later and is certainly after a re-check could have demoted the
 * domain. Sending is the moment the claim is made, so it is the moment the
 * claim is checked; the enqueue-time resolution stays because it decides WHICH
 * address to try, and this decides whether it may be used.
 *
 * The address's sender name goes with the address. Mail that falls back to the
 * platform address carries no name from here: the email package names it for
 * the `workspaceName` every sender is already given.
 */
async function checkedSender(cfg: {
  from?: string
  fromDisplayName?: string
  workspaceName: string
}): Promise<{ from: SendingIdentity | undefined; fromDisplayName: string | undefined }> {
  // No From asked for: nothing to check.
  const from = cfg.from ? ((await permittedSendingIdentity(cfg.from)) ?? undefined) : undefined
  return { from, fromDisplayName: from ? (cfg.fromDisplayName ?? cfg.workspaceName) : undefined }
}

/** Email that carries a teammate's own reply rather than a notice about something. */
const TEAMMATE_REPLY_EVENTS = new Set(['ticket.replied'])

const BROADCAST_EMAIL_EVENTS = new Set([
  'changelog.published',
  'status.incident_created',
  'status.maintenance_scheduled',
  'status.incident_updated',
])

/** Each broadcast's purpose and template, for its switch and its log row. */
const BROADCAST_EMAIL: Record<string, { purpose: EmailPurposeId; emailType: string }> = {
  'changelog.published': { purpose: 'changelog.new_entry', emailType: 'ChangelogPublishedEmail' },
  'status.incident_created': {
    purpose: 'status.incident_or_maintenance',
    emailType: 'StatusIncidentPublishedEmail',
  },
  'status.maintenance_scheduled': {
    purpose: 'status.incident_or_maintenance',
    emailType: 'StatusMaintenanceScheduledEmail',
  },
  'status.incident_updated': {
    purpose: 'status.incident_or_maintenance',
    emailType: 'StatusIncidentUpdateEmail',
  },
}

export const emailHook: HookHandler = {
  async run(
    event: EventData,
    target: unknown,
    config: unknown,
    ctx?: HookRunContext
  ): Promise<HookResult> {
    // One hook job is one send, and its id is stable across the queue's
    // retries, so it is the identity every attempt carries to the provider.
    return withEmailIdempotencyKey(ctx?.jobId ? `hook:${ctx.jobId}` : undefined, () =>
      deliverEmail(event, target, config, ctx?.finalAttempt ?? true)
    )
  },
}

async function deliverEmail(
  event: EventData,
  target: unknown,
  config: unknown,
  finalAttempt: boolean
): Promise<HookResult> {
  const { email, unsubscribeUrl, principalId } = target as EmailTarget
  const cfg = config as EmailConfig

  log.debug({ event_type: event.type }, 'sending email notification')

  try {
    // Automated email never goes to a blocked person. A ticket reply carries a
    // teammate's own words, so it still does.
    if (
      principalId &&
      !TEAMMATE_REPLY_EVENTS.has(event.type) &&
      !(await getsAutomatedEmail(principalId))
    ) {
      log.info({ event_type: event.type }, 'email skipped: the person is blocked')
      return { success: true }
    }

    if (BROADCAST_EMAIL_EVENTS.has(event.type)) {
      // The workspace's switch first: a broadcast it turned off is not one the
      // budget skipped, so the Plan limits page never counts it. A switch that
      // cannot be read throws a retryable error, and the job waits.
      const broadcast = BROADCAST_EMAIL[event.type]
      const { isEmailPurposeOn } =
        await import('@/lib/server/domains/settings/settings.email-switches')
      if (!(await isEmailPurposeOn(broadcast.purpose))) {
        const { recordSwitchedOffEmail } = await import('@/lib/server/email/email-log.sink')
        await recordSwitchedOffEmail({
          emailType: broadcast.emailType,
          to: email,
          purpose: broadcast.purpose,
        })
        log.info({ event_type: event.type }, 'email off for this workspace; not sent')
        return { success: true }
      }

      const { emailBudgetAvailable } = await import('@/lib/server/domains/settings/tier-enforce')
      if (!(await emailBudgetAvailable())) {
        // With plan limits on, one line per broadcast (not per recipient) that
        // the Plan limits page also counts; otherwise the line per delivery.
        const { recordSkippedBroadcast } =
          await import('@/lib/server/domains/plan-limits/plan-limits.broadcasts')
        const firstForBroadcast = await recordSkippedBroadcast(event.id)
        if (firstForBroadcast !== false) {
          log.warn(
            { event_type: event.type, event_id: event.id, broadcast_skipped: true },
            'email budget exhausted; broadcast skipped'
          )
        }
        return { success: true }
      }
    }

    // The From the config asks for, once the send guard permits it; nothing
    // when it asks for none.
    const sender = await checkedSender(cfg)
    // The reader's language; the words people wrote stay as written.
    const locale = await recipientLocale({ principalId, email })
    const i18n = await emailLocaleFor(locale)
    let result: EmailResult

    if ((event.type as string) === 'status.monitor_down') {
      const c = config as {
        monitorAlert: MonitorAlert
        incidentUrl: string | null
        workspaceName?: string
        logoUrl?: string
      }
      const a = c.monitorAlert
      result = await sendStatusDownAlertEmail({
        to: email,
        i18n,
        name: a.name,
        monitorName: a.friendlyName,
        posted: a.posted,
        hidden: a.hidden,
        neverUp: a.neverUp,
        startedAt: a.startedAt,
        postAt: a.postAt,
        postedAt: a.postedAt,
        rootCause: a.rootCause,
        statusPageShows: a.statusPageShows,
        ifPosted: a.ifPosted,
        incidentUrl: c.incidentUrl,
        workspaceName: c.workspaceName,
        logoUrl: c.logoUrl,
      })
    } else if ((event.type as string) === 'status.monitor_cert_expiring') {
      const c = config as {
        monitorAlert: MonitorAlert
        incidentUrl: string | null
        workspaceName?: string
        logoUrl?: string
      }
      const a = c.monitorAlert
      result = await sendStatusCertExpiringEmail({
        to: email,
        i18n,
        name: a.friendlyName,
        expiresAt: a.certExpiresAt ?? new Date().toISOString(),
        daysLeft: a.certDaysLeft ?? 0,
        monitorUrl: c.incidentUrl,
        workspaceName: c.workspaceName,
        logoUrl: c.logoUrl,
      })
    } else if (event.type === 'post.status_changed') {
      result = await sendStatusChangeEmail({
        to: email,
        i18n,
        postTitle: cfg.postTitle,
        postUrl: cfg.postUrl,
        previousStatus: cfg.previousStatus!,
        newStatus: cfg.newStatus!,
        // The comment the teammate posted with the change, when there is one:
        // its text, its files, or both.
        ...(cfg.commentPreview || cfg.attachments?.length
          ? {
              comment: {
                authorName: cfg.commenterName ?? '',
                text: cfg.commentPreview ?? '',
                attachments: cfg.attachments,
              },
            }
          : {}),
        isPostAuthor: cfg.isPostAuthor === true,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl,
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'comment.created') {
      result = await sendNewCommentEmail({
        to: email,
        i18n,
        postTitle: cfg.postTitle,
        postUrl: cfg.postUrl,
        commenterName: cfg.commenterName!,
        commentPreview: cfg.commentPreview!,
        isTeamMember: cfg.isTeamMember ?? false,
        isPostAuthor: cfg.isPostAuthor === true,
        attachments: cfg.attachments,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl,
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'post.mentioned') {
      const data = event.data as EventPostMentionedData
      result = await sendPostMentionEmail({
        to: email,
        i18n,
        mentionerName:
          cfg.mentionerName?.trim() ||
          (event.actor.type === 'user' ? event.actor.displayName?.trim() : undefined) ||
          '',
        postTitle: data.postTitle,
        excerpt: data.excerpt,
        postUrl: data.postUrl,
        attachments: cfg.attachments,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl,
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'comment.mentioned') {
      // Worded like a post mention; the link (resolved by the target) opens
      // the comment itself.
      result = await sendPostMentionEmail({
        to: email,
        i18n,
        mentionerName:
          cfg.mentionerName?.trim() ||
          (event.actor.type === 'user' ? event.actor.displayName?.trim() : undefined) ||
          '',
        postTitle: event.data.postTitle,
        excerpt: event.data.excerpt,
        postUrl: cfg.postUrl,
        attachments: cfg.attachments,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl,
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (isModerationDecisionEventType(event.type)) {
      const c = config as unknown as ModerationDecisionEmailConfig
      result = await sendModerationDecisionEmail({
        to: email,
        i18n,
        item: c.item,
        decision: c.decision,
        postTitle: c.postTitle,
        postUrl: c.postUrl,
        workspaceName: c.workspaceName,
        unsubscribeUrl,
        preferencesUrl: c.preferencesUrl,
        logoUrl: c.logoUrl,
        ...sender,
      })
    } else if (event.type === 'conversation.note_mentioned') {
      const c = config as unknown as NoteMentionEmailConfig
      result = await sendNoteMentionEmail({
        to: email,
        i18n,
        authorName: c.authorName,
        preview: c.preview,
        conversationUrl: c.ctaUrl,
        onTicket: Boolean(c.ticketId),
        workspaceName: c.workspaceName,
        preferencesUrl: c.preferencesUrl,
        logoUrl: c.logoUrl,
        ...noteMentionThreading(c),
      })
    } else if (event.type === 'changelog.published') {
      const changelogCfg = config as Record<string, unknown>
      // The entry in the email's language when it has a published version
      // there, chosen now; else its own text, marked with its language.
      const text = changelogCfg.changelogId
        ? await import('@/lib/server/domains/changelog/changelog-email-version').then(
            ({ changelogEmailText }) =>
              changelogEmailText(changelogCfg.changelogId as ChangelogId, locale)
          )
        : null
      result = await sendChangelogPublishedEmail({
        to: email,
        i18n,
        changelogTitle: text?.title ?? (changelogCfg.changelogTitle as string),
        changelogUrl: changelogCfg.changelogUrl as string,
        contentPreview: text?.contentPreview ?? (changelogCfg.contentPreview as string) ?? '',
        contentHtml: text?.contentHtml ?? (changelogCfg.contentHtml as string) ?? '',
        contentLang: text?.contentLang,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl,
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'status.incident_created') {
      const c = config as Record<string, unknown>
      result = await sendStatusIncidentPublishedEmail({
        to: email,
        i18n,
        incidentTitle: c.incidentTitle as string,
        impact: (c.impact as IncidentImpact) ?? 'none',
        ...localizeStatusEmail(c, i18n),
        body: (c.body as string) ?? '',
        incidentUrl: c.incidentUrl as string,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl: unsubscribeUrl ?? '',
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'status.incident_updated') {
      // Only an update posted with "Notify subscribers" has email targets.
      const c = config as Record<string, unknown>
      const resolves = event.data.kind === 'incident' && event.data.status === 'resolved'
      result = await sendStatusIncidentUpdateEmail({
        to: email,
        i18n,
        kind: resolves ? 'resolved' : 'update',
        incidentTitle: c.incidentTitle as string,
        impact: (c.impact as StatusUpdateImpact) ?? 'none',
        ...localizeStatusEmail(c, i18n),
        body: (c.body as string) ?? '',
        // Absent when the status page no longer shows the incident.
        incidentUrl: (c.incidentUrl as string | null) ?? null,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl: unsubscribeUrl ?? '',
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (event.type === 'status.maintenance_scheduled') {
      const c = config as Record<string, unknown>
      result = await sendStatusMaintenanceScheduledEmail({
        to: email,
        i18n,
        maintenanceTitle: c.incidentTitle as string,
        body: (c.body as string) ?? '',
        ...maintenanceWindow(c, i18n),
        affectedComponents: ((c.affectedComponents as Array<{ name: string }>) ?? []).map(
          (a) => a.name
        ),
        incidentUrl: c.incidentUrl as string,
        workspaceName: cfg.workspaceName,
        unsubscribeUrl: unsubscribeUrl ?? '',
        preferencesUrl: cfg.preferencesUrl,
        logoUrl: cfg.logoUrl,
        ...sender,
      })
    } else if (TICKET_EMAIL_EVENT_TYPES.has(event.type)) {
      // Every ticket/SLA event type here maps onto sendTicketEventEmail; the
      // per-recipient config already carries the copy `kind`, CTA, per-team
      // From, and reply-by-email Reply-To, so the hook only computes threading.
      const t = config as TicketEmailConfig
      // TicketEmailConfig's field names already match SendTicketEventEmailParams;
      // spread it plus the hook-computed threading (the extra `ticketId` the
      // config carries for threading is a harmless excess property).
      result = await sendTicketEventEmail({
        to: email,
        ...t,
        ...(t.clock ? { clockLabel: slaClockLabel(t.clock, i18n) } : {}),
        ...(t.dueAt ? { dueLabel: formatSlaDueFor(t.dueAt, i18n.lang) } : {}),
        purpose: ticketPurpose(t),
        i18n,
        // Agent-facing ticket mail carries no From, so no name either: it goes
        // from the platform address, which the email package names for
        // `workspaceName`.
        ...sender,
        ...ticketThreading(t),
      })
    } else {
      return { success: false, error: `Unsupported event type: ${event.type}` }
    }

    if (!result.sent) {
      // Every `sent: false` is the system declining on purpose: an install
      // with no provider configured, or a refused synthetic anonymous
      // address. Neither is a hook failure. A send that was attempted and
      // went wrong throws instead, and is caught below.
      log.debug({ event_type: event.type, reason: result.reason }, 'email skipped, not sent')
      return { success: true }
    }

    log.info({ event_type: event.type }, 'email sent')
    return { success: true }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error'
    const shouldRetry = isRetryableError(error)
    // A retryable failure with attempts left (a throttled send in a bulk
    // announcement, most often) is a warning: the queue sends it again. The
    // attempt that gives up, or a failure no retry can fix, is the error.
    if (shouldRetry && !finalAttempt) {
      log.warn({ err: error, event_type: event.type }, 'email send failed')
    } else {
      log.error({ err: error, event_type: event.type }, 'email send failed')
    }
    return {
      success: false,
      error: errorMsg,
      shouldRetry,
    }
  }
}
