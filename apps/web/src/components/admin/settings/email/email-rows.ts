/**
 * The rows of the Emails tab (Settings > Email): which emails it lists, under
 * which group, in what order and with what words. Pure, so the grouping,
 * module hiding are tested without rendering.
 *
 * A row is one thing a recipient gets, named for it. Most rows are one
 * purpose (packages/email/src/purposes.ts); Ticket resolved is two, the
 * customer's copy and the watching teammates' copy, switched together.
 * The words are message descriptors (admin.settings.workspace.email.*), formatted
 * where they are shown. Emails nobody can turn off are listed apart from the
 * rest, under Always sent.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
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

/** Who an email goes to. `both` is customers and the team. */
export type SentTo = 'customers' | 'team' | 'both' | 'subscribers'

export const SENT_TO_NAMES: Record<SentTo, MessageDescriptor> = defineMessages({
  customers: { id: 'admin.settings.workspace.email.sentTo.customers', defaultMessage: 'Customers' },
  team: { id: 'admin.settings.workspace.email.sentTo.team', defaultMessage: 'Your team' },
  both: { id: 'admin.settings.workspace.email.sentTo.both', defaultMessage: 'Customers and team' },
  subscribers: {
    id: 'admin.settings.workspace.email.sentTo.subscribers',
    defaultMessage: 'Subscribers',
  },
})

/** Words more than one part of the tab shows. */
export const SHARED_WORDS = defineMessages({
  always: { id: 'admin.settings.workspace.email.alwaysSent', defaultMessage: 'Always sent' },
  tickets: { id: 'admin.settings.workspace.email.tickets', defaultMessage: 'Tickets' },
})

export interface EmailRowDef {
  key: string
  name: MessageDescriptor
  /** A grey line under the name, only where the name is not enough. */
  when?: MessageDescriptor
  purposes: readonly EmailPurposeId[]
  group: EmailGroupKey | 'security'
  /** The Tickets sub-group of Support. */
  tickets?: true
}

export const GROUP_NAMES: Record<EmailGroupKey, MessageDescriptor> = defineMessages({
  feedback: {
    id: 'admin.settings.workspace.email.group.feedback',
    defaultMessage: 'Feedback & Roadmaps',
  },
  support: { id: 'admin.settings.workspace.email.group.support', defaultMessage: 'Support' },
  changelog: { id: 'admin.settings.workspace.email.group.changelog', defaultMessage: 'Changelog' },
  status: { id: 'admin.settings.workspace.email.group.status', defaultMessage: 'Status' },
})

/** Settings-menu order. */
const GROUP_ORDER: readonly EmailGroupKey[] = ['feedback', 'support', 'changelog', 'status']

/** Every row, in the order shown within its group (switch rows first). */
export const EMAIL_ROWS: readonly EmailRowDef[] = [
  // Feedback & Roadmaps
  {
    key: 'status-update',
    name: {
      id: 'admin.settings.workspace.email.rows.statusUpdate',
      defaultMessage: 'Status update',
    },
    purposes: ['feedback.status_update'],
    group: 'feedback',
  },
  {
    key: 'new-comment',
    name: { id: 'admin.settings.workspace.email.rows.newComment', defaultMessage: 'New comment' },
    purposes: ['feedback.new_comment'],
    group: 'feedback',
  },
  {
    key: 'mention',
    name: { id: 'admin.settings.workspace.email.rows.mention', defaultMessage: 'Mention' },
    purposes: ['feedback.mention'],
    group: 'feedback',
  },
  {
    key: 'moderation-decision',
    name: {
      id: 'admin.settings.workspace.email.rows.moderationDecision',
      defaultMessage: 'Moderation decision',
    },
    purposes: ['feedback.moderation_decision'],
    group: 'feedback',
  },

  // Support
  {
    key: 'new-message',
    name: { id: 'admin.settings.workspace.email.rows.newMessage', defaultMessage: 'New message' },
    when: {
      id: 'admin.settings.workspace.email.rows.newMessageWhen',
      defaultMessage: 'When a customer writes and nobody is online',
    },
    purposes: ['support.new_message'],
    group: 'support',
  },
  {
    key: 'note-mention',
    name: { id: 'admin.settings.workspace.email.rows.noteMention', defaultMessage: 'Note mention' },
    purposes: ['support.note_mention'],
    group: 'support',
  },
  {
    key: 'automatic-reply',
    name: {
      id: 'admin.settings.workspace.email.rows.automaticReply',
      defaultMessage: 'Automatic reply',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.automaticReplyWhen',
      defaultMessage: 'When a customer emails your support address',
    },
    purposes: ['support.automatic_reply'],
    group: 'support',
  },
  {
    key: 'closing-message',
    name: {
      id: 'admin.settings.workspace.email.rows.closingMessage',
      defaultMessage: 'Closing message',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.closingMessageWhen',
      defaultMessage: 'When an email conversation is closed. Carries the rating links',
    },
    purposes: ['support.closing_message'],
    group: 'support',
  },
  {
    key: 'offline-reply',
    name: {
      id: 'admin.settings.workspace.email.rows.offlineReply',
      defaultMessage: 'Reply while offline',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.offlineReplyWhen',
      defaultMessage: 'When your team replies in a chat the customer has left',
    },
    purposes: ['support.offline_reply'],
    group: 'support',
  },
  {
    key: 'sla-warning',
    name: { id: 'admin.settings.workspace.email.rows.slaWarning', defaultMessage: 'SLA warning' },
    purposes: ['support.sla_warning'],
    group: 'support',
  },
  {
    key: 'sla-breach',
    name: { id: 'admin.settings.workspace.email.rows.slaBreach', defaultMessage: 'SLA breach' },
    purposes: ['support.sla_breach'],
    group: 'support',
  },
  {
    key: 'team-reply',
    name: {
      id: 'admin.settings.workspace.email.rows.teamReply',
      defaultMessage: 'Reply from your team',
    },
    purposes: ['support.team_reply'],
    group: 'support',
  },
  {
    key: 'rating-request',
    name: {
      id: 'admin.settings.workspace.email.rows.ratingRequest',
      defaultMessage: 'Rating request',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.ratingRequestWhen',
      defaultMessage: 'Rating links also ride on the Closing message',
    },
    purposes: ['support.rating_request'],
    group: 'support',
  },
  {
    key: 'ticket-received',
    name: {
      id: 'admin.settings.workspace.email.rows.ticketReceived',
      defaultMessage: 'Ticket received',
    },
    purposes: ['tickets.received'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-resolved',
    name: {
      id: 'admin.settings.workspace.email.rows.ticketResolved',
      defaultMessage: 'Ticket resolved',
    },
    purposes: ['tickets.resolved', 'tickets.resolved_watching'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-reply',
    name: { id: 'admin.settings.workspace.email.rows.ticketReply', defaultMessage: 'Ticket reply' },
    when: {
      id: 'admin.settings.workspace.email.rows.ticketReplyWhen',
      defaultMessage: 'On tickets you watch',
    },
    purposes: ['tickets.reply'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'assigned-ticket',
    name: {
      id: 'admin.settings.workspace.email.rows.assignedTicket',
      defaultMessage: 'Assigned ticket',
    },
    purposes: ['tickets.assigned'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-due-soon',
    name: {
      id: 'admin.settings.workspace.email.rows.ticketDueSoon',
      defaultMessage: 'Ticket due soon',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.ticketDueSoonWhen',
      defaultMessage: 'Within a day of its due date',
    },
    purposes: ['tickets.due_soon'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-overdue',
    name: {
      id: 'admin.settings.workspace.email.rows.ticketOverdue',
      defaultMessage: 'Ticket overdue',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.ticketOverdueWhen',
      defaultMessage: 'When it is still open past its due date',
    },
    purposes: ['tickets.overdue'],
    group: 'support',
    tickets: true,
  },
  {
    key: 'ticket-shared',
    name: {
      id: 'admin.settings.workspace.email.rows.ticketShared',
      defaultMessage: 'Ticket shared',
    },
    when: {
      id: 'admin.settings.workspace.email.rows.ticketSharedWhen',
      defaultMessage: 'When a teammate shares a ticket with a customer',
    },
    purposes: ['tickets.shared'],
    group: 'support',
    tickets: true,
  },

  // Changelog
  {
    key: 'changelog-entry',
    name: {
      id: 'admin.settings.workspace.email.rows.changelogEntry',
      defaultMessage: 'New changelog entry',
    },
    purposes: ['changelog.new_entry'],
    group: 'changelog',
  },

  // Status
  {
    key: 'status-notice',
    name: {
      id: 'admin.settings.workspace.email.rows.statusNotice',
      defaultMessage: 'Incident or maintenance',
    },
    purposes: ['status.incident_or_maintenance'],
    group: 'status',
  },
  {
    key: 'status-down-alert',
    name: { id: 'admin.settings.workspace.email.rows.downAlert', defaultMessage: 'Down alert' },
    when: {
      id: 'admin.settings.workspace.email.rows.downAlertWhen',
      defaultMessage: "To each monitor's Down alert recipients",
    },
    purposes: ['status.down_alert'],
    group: 'status',
  },
  {
    key: 'status-subscribe-confirm',
    name: {
      id: 'admin.settings.workspace.email.rows.subscribeConfirm',
      defaultMessage: 'Subscription confirmation',
    },
    purposes: ['status.subscribe_confirm'],
    group: 'status',
  },
]

/** What each sign-in and security email is called, in registry order. */
const SECURITY_NAMES: Partial<Record<EmailPurposeId, MessageDescriptor>> = {
  'security.magic_link': {
    id: 'admin.settings.workspace.email.security.magicLink',
    defaultMessage: 'Sign-in link',
  },
  'security.signup_not_allowed': {
    id: 'admin.settings.workspace.email.security.signupNotAllowed',
    defaultMessage: 'Sign-up not allowed',
  },
  'security.password_reset': {
    id: 'admin.settings.workspace.email.security.passwordReset',
    defaultMessage: 'Password reset',
  },
  'security.verify_address': {
    id: 'admin.settings.workspace.email.security.verifyAddress',
    defaultMessage: 'Verify email address',
  },
  'security.new_sign_in': {
    id: 'admin.settings.workspace.email.security.newSignIn',
    defaultMessage: 'New sign-in',
  },
  'security.recovery_code_used': {
    id: 'admin.settings.workspace.email.security.recoveryCodeUsed',
    defaultMessage: 'Recovery code used',
  },
  'security.invitation': {
    id: 'admin.settings.workspace.email.security.invitation',
    defaultMessage: 'Team invitation',
  },
  'security.portal_invite': {
    id: 'admin.settings.workspace.email.security.portalInvite',
    defaultMessage: 'Portal invitation',
  },
}

/** The sign-in and security emails, all always sent, in registry order. */
export const SECURITY_ROWS: readonly EmailRowDef[] = EMAIL_PURPOSES.flatMap((p) => {
  const name = SECURITY_NAMES[p.id]
  return p.module === 'security' && name
    ? [{ key: p.id, name, purposes: [p.id], group: 'security' as const }]
    : []
})

/** How a row is controlled: every purpose in a row shares one mode. */
export function rowMode(row: EmailRowDef): EmailPurposeMode {
  return getEmailPurpose(row.purposes[0]).mode
}

/** Who a row's email goes to, from its purposes' audiences. */
export function rowSentTo(row: EmailRowDef): SentTo {
  const audiences = new Set<EmailPurposeAudience>(
    row.purposes.map((id) => getEmailPurpose(id).audience)
  )
  if (audiences.has('subscribers')) return 'subscribers'
  if (audiences.has('both') || (audiences.has('customers') && audiences.has('team'))) return 'both'
  return audiences.has('team') ? 'team' : 'customers'
}

const ACCOUNT_HOLDERS: MessageDescriptor = {
  id: 'admin.settings.workspace.email.tab.accountHolders',
  defaultMessage: 'Account holders',
}

/** Who a row's email goes to, in words. */
export function rowAudience(row: EmailRowDef): MessageDescriptor {
  return row.group === 'security' ? ACCOUNT_HOLDERS : SENT_TO_NAMES[rowSentTo(row)]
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
  /** Every purpose of the row is on. A combined row with one copy off reads
   *  as off, so one click turns the missing copy back on. */
  on: boolean
  /** A combined row whose copies disagree: who still gets it. */
  onlyTo: SentTo | null
  /** The purposes on now, the ones turning the row off would stop. */
  onPurposes: EmailPurposeId[]
  canChange: boolean
  /** Why the viewer cannot change it, for a switch row they cannot change. */
  lockedReason: MessageDescriptor | null
}

const LOCKED_REASONS = defineMessages({
  moderation: {
    id: 'admin.settings.workspace.email.locked.moderation',
    defaultMessage: 'Needs Moderation access',
  },
  boards: {
    id: 'admin.settings.workspace.email.locked.boards',
    defaultMessage: 'Needs Boards access',
  },
  supportChannels: {
    id: 'admin.settings.workspace.email.locked.supportChannels',
    defaultMessage: 'Needs Support channels access',
  },
  changelog: {
    id: 'admin.settings.workspace.email.locked.changelog',
    defaultMessage: 'Needs Changelog access',
  },
  statusPage: {
    id: 'admin.settings.workspace.email.locked.statusPage',
    defaultMessage: 'Needs Status page access',
  },
  settings: {
    id: 'admin.settings.workspace.email.locked.settings',
    defaultMessage: 'Needs Settings access',
  },
})

const PERMISSION_REASONS: Partial<Record<PermissionKey, MessageDescriptor>> = {
  [PERMISSIONS.SETTINGS_MODERATION]: LOCKED_REASONS.moderation,
  [PERMISSIONS.BOARD_MANAGE]: LOCKED_REASONS.boards,
  [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE]: LOCKED_REASONS.supportChannels,
  [PERMISSIONS.CHANGELOG_MANAGE]: LOCKED_REASONS.changelog,
  [PERMISSIONS.STATUS_PAGE_MANAGE]: LOCKED_REASONS.statusPage,
}

/** "Needs Moderation access": the purpose's own permission, named. */
export function lockedReasonFor(id: EmailPurposeId): MessageDescriptor {
  const own = emailSwitchWritePermissions(id).find((p) => p !== PERMISSIONS.SETTINGS_MANAGE)
  return (own ? PERMISSION_REASONS[own] : undefined) ?? LOCKED_REASONS.settings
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

export interface EmailGroupView {
  key: EmailGroupKey
  name: MessageDescriptor
  rows: EmailRowView[]
  ticketRows: EmailRowView[]
}

/** Whether a row's module is on, as the Sender tab reads it. */
function rowShown(row: EmailRowDef, flags: Partial<FeatureFlags> | null | undefined) {
  return row.group === 'security' || emailModuleOn(flags, row.tickets ? 'tickets' : row.group)
}

/**
 * The groups the tab shows: modules that are off are hidden (the Tickets
 * sub-group with tickets), and so are always-sent emails, listed apart.
 */
export function buildEmailGroups(input: {
  switches: readonly SwitchState[]
  flags: Partial<FeatureFlags> | null | undefined
}): EmailGroupView[] {
  const switches = new Map(input.switches.map((s) => [s.id, s]))
  return GROUP_ORDER.filter((group) => emailModuleOn(input.flags, group))
    .map((group) => {
      const rows = EMAIL_ROWS.filter(
        (r) => r.group === group && rowShown(r, input.flags) && rowMode(r) !== 'always'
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

/** The emails nobody can turn off: those of the modules that are on, then sign-in and security. */
export function alwaysSentRows(flags: Partial<FeatureFlags> | null | undefined): EmailRowDef[] {
  return [...EMAIL_ROWS, ...SECURITY_ROWS].filter(
    (r) => rowMode(r) === 'always' && rowShown(r, flags)
  )
}

const TURN_OFF_WORDS = {
  title: { id: 'admin.settings.workspace.email.turnOff.title', defaultMessage: 'Turn off {name}?' },
  note: {
    id: 'admin.settings.workspace.email.turnOff.note',
    defaultMessage: 'You can turn it back on any time.',
  },
} satisfies Record<string, MessageDescriptor>

/** Who stops getting it, without and with the rating links a Closing message carries. */
const TURN_OFF_BODIES: Record<SentTo, { plain: MessageDescriptor; rating: MessageDescriptor }> = {
  customers: defineMessages({
    plain: {
      id: 'admin.settings.workspace.email.turnOff.customers',
      defaultMessage:
        'Customers stop getting this email. New emails stop now; any already on their way may still arrive.',
    },
    rating: {
      id: 'admin.settings.workspace.email.turnOff.customersRating',
      defaultMessage:
        'Customers stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
    },
  }),
  team: defineMessages({
    plain: {
      id: 'admin.settings.workspace.email.turnOff.team',
      defaultMessage:
        'Your team stop getting this email. New emails stop now; any already on their way may still arrive.',
    },
    rating: {
      id: 'admin.settings.workspace.email.turnOff.teamRating',
      defaultMessage:
        'Your team stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
    },
  }),
  both: defineMessages({
    plain: {
      id: 'admin.settings.workspace.email.turnOff.both',
      defaultMessage:
        'Customers and your team both stop getting this email. New emails stop now; any already on their way may still arrive.',
    },
    rating: {
      id: 'admin.settings.workspace.email.turnOff.bothRating',
      defaultMessage:
        'Customers and your team both stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
    },
  }),
  subscribers: defineMessages({
    plain: {
      id: 'admin.settings.workspace.email.turnOff.subscribers',
      defaultMessage:
        'Subscribers stop getting this email. New emails stop now; any already on their way may still arrive.',
    },
    rating: {
      id: 'admin.settings.workspace.email.turnOff.subscribersRating',
      defaultMessage:
        'Subscribers stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
    },
  }),
}

/**
 * The words of the dialog that asks before a row reaching customers is turned
 * off, for the purposes the change stops (those still on).
 */
export function turnOffCopy(
  intl: IntlShape,
  row: EmailRowDef,
  stopping: readonly EmailPurposeId[] = row.purposes
): { title: string; body: string; note: string } {
  const bodies = TURN_OFF_BODIES[rowSentTo({ ...row, purposes: stopping })]
  const carriesRating = stopping.includes('support.closing_message')
  return {
    title: intl.formatMessage(TURN_OFF_WORDS.title, { name: intl.formatMessage(row.name) }),
    body: intl.formatMessage(carriesRating ? bodies.rating : bodies.plain),
    note: intl.formatMessage(TURN_OFF_WORDS.note),
  }
}

/** One email the preview can show (email-preview.tsx): a purpose and one of its templates. */
export interface PreviewChoice {
  purposeId: EmailPurposeId
  templateIndex: number
  label: string
}

/** What tells the templates of one row apart, where a row has several. */
const CHOICE_WORDS = defineMessages({
  incident: { id: 'admin.settings.workspace.email.choice.incident', defaultMessage: 'Incident' },
  maintenance: {
    id: 'admin.settings.workspace.email.choice.maintenance',
    defaultMessage: 'Maintenance',
  },
  customer: { id: 'admin.settings.workspace.email.choice.customer', defaultMessage: 'Customer' },
  team: { id: 'admin.settings.workspace.email.choice.team', defaultMessage: 'Team' },
  conversation: {
    id: 'admin.settings.workspace.email.choice.conversation',
    defaultMessage: 'Conversation',
  },
  ticket: { id: 'admin.settings.workspace.email.choice.ticket', defaultMessage: 'Ticket' },
  update: { id: 'admin.settings.workspace.email.choice.update', defaultMessage: 'Update' },
  downAlert: {
    id: 'admin.settings.workspace.email.choice.downAlert',
    defaultMessage: 'Down alert',
  },
  certificateExpiring: {
    id: 'admin.settings.workspace.email.choice.certificateExpiring',
    defaultMessage: 'Certificate expiring',
  },
  toTeammate: {
    id: 'admin.settings.workspace.email.choice.toTeammate',
    defaultMessage: 'To a teammate',
  },
  toTeam: { id: 'admin.settings.workspace.email.choice.toTeam', defaultMessage: 'To a team' },
})

const CHOICE_LABELS: Partial<Record<EmailPurposeId, readonly MessageDescriptor[]>> = {
  'status.incident_or_maintenance': [
    CHOICE_WORDS.incident,
    CHOICE_WORDS.maintenance,
    CHOICE_WORDS.update,
  ],
  'status.down_alert': [CHOICE_WORDS.downAlert, CHOICE_WORDS.certificateExpiring],
  'tickets.resolved': [CHOICE_WORDS.customer],
  'tickets.resolved_watching': [CHOICE_WORDS.team],
  'support.team_reply': [CHOICE_WORDS.conversation, CHOICE_WORDS.ticket],
  'tickets.assigned': [CHOICE_WORDS.toTeammate, CHOICE_WORDS.toTeam],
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
export function previewChoices(
  intl: IntlShape,
  purposes: readonly EmailPurposeId[]
): PreviewChoice[] {
  return purposes.flatMap((purposeId) =>
    getEmailPurpose(purposeId).templates.map((template, templateIndex) => {
      const label = CHOICE_LABELS[purposeId]?.[templateIndex]
      return {
        purposeId,
        templateIndex,
        label: label ? intl.formatMessage(label) : template.emailType,
      }
    })
  )
}
