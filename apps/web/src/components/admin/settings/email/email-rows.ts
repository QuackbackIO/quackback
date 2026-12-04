/**
 * The rows of the Emails tab (Settings > Email): which emails it lists, under
 * which group, in what order and with what words. Pure, so the grouping,
 * module hiding and search are tested without rendering.
 *
 * A row is one thing a recipient gets, named for it. Most rows are one
 * purpose (packages/email/src/purposes.ts); Ticket resolved is two, the
 * customer's copy and the watching teammates' copy, switched together.
 * Admin settings copy is English only, kept here rather than in the catalogues.
 */
import {
  EMAIL_PURPOSES,
  getEmailPurpose,
  type EmailPurposeAudience,
  type EmailPurposeId,
  type EmailPurposeMode,
} from '@quackback/email/purposes'
import { emailSwitchWritePermissions } from '@/lib/shared/email-switch-permissions'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { emailModuleOn } from '@/lib/shared/email-settings-tabs'
import type { FeatureFlags } from '@/lib/shared/types/settings'

export type EmailGroupKey = 'feedback' | 'support' | 'changelog' | 'status'

export type SentTo = 'Customers' | 'Your team' | 'Customers and team' | 'Subscribers'

export interface EmailRowDef {
  key: string
  name: string
  /** A grey line under the name, only where the name is not enough. */
  when?: string
  purposes: readonly EmailPurposeId[]
  group: EmailGroupKey
  /** The Tickets sub-group of Support. */
  tickets?: true
}

export const GROUP_NAMES: Record<EmailGroupKey, string> = {
  feedback: 'Feedback & Roadmaps',
  support: 'Support',
  changelog: 'Changelog',
  status: 'Status',
}

/** The heading of Support's ticket emails. */
export const TICKETS_NAME = 'Tickets'

/** Settings-menu order. */
const GROUP_ORDER: readonly EmailGroupKey[] = ['feedback', 'support', 'changelog', 'status']

/** Every row, in the order shown within its group (switch rows first). */
export const EMAIL_ROWS: readonly EmailRowDef[] = [
  // Feedback & Roadmaps
  {
    key: 'status-update',
    name: 'Status update',
    purposes: ['feedback.status_update'],
    group: 'feedback',
  },
  {
    key: 'new-comment',
    name: 'New comment',
    purposes: ['feedback.new_comment'],
    group: 'feedback',
  },
  { key: 'mention', name: 'Mention', purposes: ['feedback.mention'], group: 'feedback' },
  {
    key: 'moderation-decision',
    name: 'Moderation decision',
    when: 'When a held post or comment is approved or rejected',
    purposes: ['feedback.moderation_decision'],
    group: 'feedback',
  },

  // Support
  {
    key: 'new-message',
    name: 'New message',
    when: 'When a customer writes and nobody is online',
    purposes: ['support.new_message'],
    group: 'support',
  },
  {
    key: 'note-mention',
    name: 'Note mention',
    purposes: ['support.note_mention'],
    group: 'support',
  },
  {
    key: 'automatic-reply',
    name: 'Automatic reply',
    when: 'When a customer emails your support address',
    purposes: ['support.automatic_reply'],
    group: 'support',
  },
  {
    key: 'closing-message',
    name: 'Closing message',
    when: 'When an email conversation is closed. Carries the rating links',
    purposes: ['support.closing_message'],
    group: 'support',
  },
  {
    key: 'offline-reply',
    name: 'Reply while offline',
    when: 'When your team replies in a chat the customer has left',
    purposes: ['support.offline_reply'],
    group: 'support',
  },
  { key: 'sla-warning', name: 'SLA warning', purposes: ['support.sla_warning'], group: 'support' },
  { key: 'sla-breach', name: 'SLA breach', purposes: ['support.sla_breach'], group: 'support' },
  {
    key: 'team-reply',
    name: 'Reply from your team',
    when: 'Customers can stop replies on tickets they no longer watch',
    purposes: ['support.team_reply'],
    group: 'support',
  },
  {
    key: 'rating-request',
    name: 'Rating request',
    when: 'Rating links also ride on the Closing message',
    purposes: ['support.rating_request'],
    group: 'support',
  },
  {
    key: 'ticket-received',
    name: 'Ticket received',
    when: 'When a customer raises a ticket',
    purposes: ['tickets.received'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-resolved',
    name: 'Ticket resolved',
    purposes: ['tickets.resolved', 'tickets.resolved_watching'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-reply',
    name: 'Ticket reply',
    when: 'On tickets you watch',
    purposes: ['tickets.reply'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'assigned-ticket',
    name: 'Assigned ticket',
    purposes: ['tickets.assigned'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-due-soon',
    name: 'Ticket due soon',
    when: 'Within a day of its due date',
    purposes: ['tickets.due_soon'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-overdue',
    name: 'Ticket overdue',
    when: 'When it is still open past its due date',
    purposes: ['tickets.overdue'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-shared',
    name: 'Ticket shared',
    when: 'When a teammate shares a ticket with a customer',
    purposes: ['tickets.shared'],
    group: 'support',
    tickets: true,
  },

  // Changelog
  {
    key: 'changelog-entry',
    name: 'New changelog entry',
    purposes: ['changelog.new_entry'],
    group: 'changelog',
  },

  // Status
  {
    key: 'status-notice',
    name: 'Incident or maintenance',
    purposes: ['status.incident_or_maintenance'],
    group: 'status',
  },
  {
    key: 'status-down-alert',
    name: 'Down alert',
    when: "To each monitor's Down alert recipients",
    purposes: ['status.down_alert'],
    group: 'status',
  },
  {
    key: 'status-subscribe-confirm',
    name: 'Subscription confirmation',
    when: 'When someone subscribes with just an email address',
    purposes: ['status.subscribe_confirm'],
    group: 'status',
  },
]

/** What each sign-in and security email is called, in registry order. */
const SECURITY_NAMES: Partial<Record<EmailPurposeId, string>> = {
  'security.magic_link': 'Sign-in link',
  'security.signup_not_allowed': 'Sign-up not allowed',
  'security.password_reset': 'Password reset',
  'security.verify_address': 'Verify email address',
  'security.new_sign_in': 'New sign-in',
  'security.recovery_code_used': 'Recovery code used',
  'security.invitation': 'Team invitation',
  'security.portal_invite': 'Portal invitation',
}

/** The sign-in and security emails, all always sent, listed read-only. */
export const SECURITY_EMAILS: readonly { id: EmailPurposeId; name: string }[] =
  EMAIL_PURPOSES.filter((p) => p.module === 'security').map((p) => ({
    id: p.id,
    name: SECURITY_NAMES[p.id] ?? p.id,
  }))

export const SECURITY_TITLE = 'Sign-in and security'
export const securitySummary = (count: number) =>
  `${count} emails, such as sign-in links and password resets`

/** How a row is controlled: every purpose in a row shares one mode. */
export function rowMode(row: EmailRowDef): EmailPurposeMode {
  return getEmailPurpose(row.purposes[0]).mode
}

/** Who a row's email goes to, from its purposes' audiences. */
export function rowSentTo(row: EmailRowDef): SentTo {
  const audiences = new Set<EmailPurposeAudience>(
    row.purposes.map((id) => getEmailPurpose(id).audience)
  )
  if (audiences.has('subscribers')) return 'Subscribers'
  if (audiences.has('both') || (audiences.has('customers') && audiences.has('team')))
    return 'Customers and team'
  return audiences.has('team') ? 'Your team' : 'Customers'
}

/**
 * Whether turning a row off asks first: anything that reaches people outside
 * the team. Judged on the purposes still on, the ones the change stops.
 */
export function rowNeedsConfirm(
  row: EmailRowDef,
  stopping: readonly EmailPurposeId[] = row.purposes
): boolean {
  return stopping.some((id) => getEmailPurpose(id).audience !== 'team')
}

/** One switch as the server lists it (getEmailSwitchesFn). */
export interface SwitchState {
  id: string
  on: boolean
  canChange: boolean
}

export interface EmailRowView extends EmailRowDef {
  mode: EmailPurposeMode
  sentTo: SentTo
  /** Every purpose of the row is on. A combined row with one copy off reads
   *  as off, so one click turns the missing copy back on. */
  on: boolean
  /** A combined row whose copies disagree: who still gets it. */
  onlyTo: SentTo | null
  /** The purposes on now, the ones turning the row off would stop. */
  onPurposes: EmailPurposeId[]
  canChange: boolean
  /** Why the viewer cannot change it, for a switch row they cannot change. */
  lockedReason: string | null
}

const PERMISSION_NAMES: Partial<Record<PermissionKey, string>> = {
  [PERMISSIONS.SETTINGS_MODERATION]: 'Moderation',
  [PERMISSIONS.BOARD_MANAGE]: 'Boards',
  [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE]: 'Support channels',
  [PERMISSIONS.CHANGELOG_MANAGE]: 'Changelog',
  [PERMISSIONS.STATUS_PAGE_MANAGE]: 'Status page',
}

/** "Needs Moderation access": the purpose's own permission, named. */
export function lockedReasonFor(id: EmailPurposeId): string {
  const own = emailSwitchWritePermissions(id).find((p) => p !== PERMISSIONS.SETTINGS_MANAGE)
  const name = own ? PERMISSION_NAMES[own] : undefined
  return name ? `Needs ${name} access` : 'Needs Settings access'
}

function rowView(row: EmailRowDef, switches: ReadonlyMap<string, SwitchState>): EmailRowView {
  const mode = rowMode(row)
  const states = row.purposes.map((id) => switches.get(id))
  const onStates = states.map((s) => s?.on ?? true)
  const stillOn = row.purposes.filter((_, i) => onStates[i])
  const mixed = mode === 'switch' && stillOn.length > 0 && stillOn.length < row.purposes.length
  const canChange = mode === 'switch' && states.every((s) => s?.canChange === true)
  return {
    ...row,
    mode,
    sentTo: rowSentTo(row),
    on: mode === 'switch' ? stillOn.length === row.purposes.length : true,
    onlyTo: mixed ? rowSentTo({ ...row, purposes: stillOn }) : null,
    onPurposes: stillOn,
    canChange,
    lockedReason:
      mode === 'switch' && !canChange
        ? lockedReasonFor(
            row.purposes[states.findIndex((s) => s?.canChange !== true)] ?? row.purposes[0]
          )
        : null,
  }
}

/** One row as the viewer sees it now, for the sheet. */
export function emailRowView(row: EmailRowDef, switches: readonly SwitchState[]): EmailRowView {
  return rowView(row, new Map(switches.map((s) => [s.id, s])))
}

export interface EmailGroupView {
  key: EmailGroupKey
  name: string
  rows: EmailRowView[]
  ticketRows: EmailRowView[]
}

/** Whether a group's module is on, as the Sender tab reads it. */
function groupShown(group: EmailGroupKey, flags: Partial<FeatureFlags> | null | undefined) {
  return emailModuleOn(flags, group)
}

const matches = (name: string, query: string) =>
  !query || name.toLowerCase().includes(query.trim().toLowerCase())

/** Whether a row matches the search: by its name, or by its module heading. */
function rowMatches(row: EmailRowDef, query: string): boolean {
  return (
    matches(row.name, query) ||
    matches(GROUP_NAMES[row.group], query) ||
    (row.tickets === true && matches(TICKETS_NAME, query))
  )
}

/**
 * The groups the tab shows: modules that are off are hidden (the Tickets
 * sub-group with tickets), rows not matching the search are left out, and a
 * group with no rows left is hidden. A search matching a module's heading
 * (Changelog, Support, Tickets) shows every email of that module.
 */
export function buildEmailGroups(input: {
  switches: readonly SwitchState[]
  flags: Partial<FeatureFlags> | null | undefined
  query?: string
}): EmailGroupView[] {
  const switches = new Map(input.switches.map((s) => [s.id, s]))
  const query = input.query?.trim() ?? ''
  const ticketsOn = emailModuleOn(input.flags, 'tickets')
  return GROUP_ORDER.filter((group) => groupShown(group, input.flags))
    .map((group) => {
      const rows = EMAIL_ROWS.filter(
        (r) => r.group === group && rowMatches(r, query) && (!r.tickets || ticketsOn)
      ).map((r) => rowView(r, switches))
      return {
        key: group,
        name: GROUP_NAMES[group],
        rows: rows.filter((r) => !r.tickets),
        ticketRows: rows.filter((r) => r.tickets),
      }
    })
    .filter((g) => g.rows.length + g.ticketRows.length > 0)
}

/** The sign-in and security emails a search matches: all of them when the title matches. */
export function securityMatches(query: string | undefined): typeof SECURITY_EMAILS {
  const q = query?.trim() ?? ''
  if (!q || matches(SECURITY_TITLE, q)) return SECURITY_EMAILS
  return SECURITY_EMAILS.filter((e) => matches(e.name, q))
}

/** The row a key names, for the sheet. */
export function findRow(key: string): EmailRowDef | undefined {
  return EMAIL_ROWS.find((r) => r.key === key)
}

/** The Sender tab's surface a row's email is sent from. */
export function rowSenderSurface(
  row: EmailRowDef
): 'feedback' | 'support' | 'changelog' | 'status' {
  return row.group
}

/**
 * The words of the dialog that asks before a row reaching customers is turned
 * off, for the purposes the change stops (those still on).
 */
export function turnOffCopy(
  row: EmailRowDef,
  stopping: readonly EmailPurposeId[] = row.purposes
): { title: string; body: string; note: string } {
  const sentTo = rowSentTo({ ...row, purposes: stopping })
  const who =
    sentTo === 'Customers and team'
      ? 'Customers and your team both stop getting this email'
      : `${sentTo} stop getting this email`
  const carries = stopping.includes('support.closing_message')
    ? ', and the rating links it carries stop too'
    : ''
  return {
    title: `Turn off ${row.name}?`,
    body: `${who}${carries}. New emails stop now; any already on their way may still arrive.`,
    note: 'You can turn it back on any time.',
  }
}

/** One email a sheet can preview (email-preview.tsx): a purpose and one of its templates. */
export interface PreviewChoice {
  purposeId: EmailPurposeId
  templateIndex: number
  label: string
}

/** What tells the templates of one row apart, where a row has several. */
const CHOICE_LABELS: Partial<Record<EmailPurposeId, readonly string[]>> = {
  'status.incident_or_maintenance': ['Incident', 'Maintenance', 'Update'],
  'status.down_alert': ['Down alert', 'Certificate expiring'],
  'tickets.resolved': ['Customer'],
  'tickets.resolved_watching': ['Team'],
  'support.team_reply': ['Conversation', 'Ticket'],
  'tickets.assigned': ['To a teammate', 'To a team'],
}

/**
 * Whether a viewer may send themselves a test of an email: one they can switch,
 * or, for one that is always sent, only with settings.manage. The server holds
 * the same rule.
 */
export function canTestEmail(purposeId: EmailPurposeId, holds: (p: PermissionKey) => boolean) {
  const writers = emailSwitchWritePermissions(purposeId)
  return (writers.length > 0 ? writers : [PERMISSIONS.SETTINGS_MANAGE]).some(holds)
}

/** Every email a row sends, one per purpose and template, in registry order. */
export function previewChoices(purposes: readonly EmailPurposeId[]): PreviewChoice[] {
  return purposes.flatMap((purposeId) =>
    getEmailPurpose(purposeId).templates.map((template, templateIndex) => ({
      purposeId,
      templateIndex,
      label: CHOICE_LABELS[purposeId]?.[templateIndex] ?? template.emailType,
    }))
  )
}
