/**
 * The workspace email switches at fan-out: an email target whose purpose the
 * workspace turned off is dropped before it is queued, so nothing is sent for
 * it. In-app targets built beside it (the bell) are kept. The email hook's
 * send checks the switch again, for jobs queued before it was turned off.
 */
import {
  isEmailPurposeId,
  ticketEmailPurpose,
  TICKET_EMAIL_KINDS,
  type EmailPurposeId,
  type TicketEmailKind,
} from '@quackback/email/purposes'
import { isEmailPurposeOn } from '@/lib/server/domains/settings/settings.email-switches'
import type { HookTarget } from './hook-types'

/** The events whose emails are ticket emails, placed by copy and audience. */
const TICKET_EMAIL_EVENT_TYPES = new Set<string>([
  'ticket.created',
  'ticket.replied',
  'ticket.status_changed',
  'ticket.assigned',
  'sla.approaching_breach',
  'sla.breached',
])

/** The single purpose each non-ticket email event sends for. */
const EVENT_PURPOSE: Record<string, EmailPurposeId> = {
  'post.status_changed': 'feedback.status_update',
  'comment.created': 'feedback.new_comment',
  'post.mentioned': 'feedback.mention',
  'comment.mentioned': 'feedback.mention',
  'post.approved': 'feedback.moderation_decision',
  'post.rejected': 'feedback.moderation_decision',
  'comment.approved': 'feedback.moderation_decision',
  'comment.rejected': 'feedback.moderation_decision',
  'conversation.note_mentioned': 'support.note_mention',
  'changelog.published': 'changelog.new_entry',
  'status.incident_created': 'status.incident_or_maintenance',
  'status.maintenance_scheduled': 'status.incident_or_maintenance',
  'status.incident_updated': 'status.incident_or_maintenance',
  'status.monitor_down': 'status.down_alert',
  'status.monitor_cert_expiring': 'status.down_alert',
}

/**
 * Why an email target is sent. A ticket email names its purpose on its config;
 * one built without it is placed by its copy and audience the way the email
 * hook places it (only the customer's copy names a sender).
 */
export function emailPurposeOfTarget(
  eventType: string,
  config: Record<string, unknown>
): EmailPurposeId | null {
  if (typeof config.purpose === 'string' && isEmailPurposeId(config.purpose)) return config.purpose
  const kind = config.kind
  if (
    TICKET_EMAIL_EVENT_TYPES.has(eventType) &&
    typeof kind === 'string' &&
    (TICKET_EMAIL_KINDS as readonly string[]).includes(kind)
  )
    return ticketEmailPurpose(
      kind as TicketEmailKind,
      config.fromDisplayName ? 'customers' : 'team'
    )
  return EVENT_PURPOSE[eventType] ?? null
}

/** The targets without the email ones whose purpose the workspace turned off. */
export async function dropSwitchedOffEmail(
  eventType: string,
  targets: HookTarget[]
): Promise<HookTarget[]> {
  const purposeOf = (t: HookTarget) => emailPurposeOfTarget(eventType, t.config)
  const purposes = new Set(
    targets
      .filter((t) => t.type === 'email')
      .map(purposeOf)
      .filter((p) => p !== null)
  )
  if (purposes.size === 0) return targets
  const off = new Set<EmailPurposeId>()
  for (const purpose of purposes) if (!(await isEmailPurposeOn(purpose))) off.add(purpose)
  if (off.size === 0) return targets
  return targets.filter((t) => {
    if (t.type !== 'email') return true
    const purpose = purposeOf(t)
    return purpose === null || !off.has(purpose)
  })
}
