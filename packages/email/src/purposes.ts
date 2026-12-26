/**
 * Why each email is sent.
 *
 * A purpose is one thing sent, to one audience, for one reason: "a customer's
 * idea changed status", "a teammate was assigned a ticket". It is the unit a
 * workspace will switch on or off and count, so it is named for what the
 * recipient gets, not for the template that renders it. One template can serve
 * two purposes (the ticket email's reply kind goes to the customer as a reply
 * from the team and to watching teammates as a ticket reply), and two templates
 * can serve one (an incident and a scheduled maintenance are both status
 * notices).
 *
 * Every send records its purpose on the outbound email log. A test holds every
 * template in ./mail-class, and every ticket email kind for each audience, to
 * exactly one purpose, so a new email is placed here on purpose.
 *
 * Pure data with no imports: the admin UI reads it too.
 */

export type EmailPurposeModule =
  'feedback' | 'support' | 'tickets' | 'changelog' | 'status' | 'security' | 'notices'

/** Who receives it. `account` is the person the account belongs to, whoever they are. */
export type EmailPurposeAudience = 'customers' | 'team' | 'both' | 'subscribers' | 'account'

/**
 * How a workspace controls it.
 *
 * - `switch`: a workspace can turn it off.
 * - `always`: always sent (sign-in, security, replies a person wrote).
 * - `workflow`: sent by a workflow step, so the workflow decides.
 * - `personal`: a notice to one teammate about their own setup.
 * - `on_request`: sent only when someone asks for it.
 */
export type EmailPurposeMode = 'switch' | 'always' | 'workflow' | 'personal' | 'on_request'

/** The ten copies the ticket email renders. */
export const TICKET_EMAIL_KINDS = [
  'created',
  'reply',
  'status_resolved',
  'assigned',
  'assigned_team',
  'sla_warning',
  'sla_breach',
  'due_soon',
  'overdue',
  'shared',
] as const

export type TicketEmailKind = (typeof TICKET_EMAIL_KINDS)[number]

/** Who a ticket email goes to: the customer who asked, or a teammate. */
export const TICKET_EMAIL_AUDIENCES = ['customers', 'team'] as const
export type TicketEmailAudience = (typeof TICKET_EMAIL_AUDIENCES)[number]

/** Who a conversation message email goes to: a teammate told of a customer's
 *  message, or the customer sent a teammate's reply. */
export const CONVERSATION_MESSAGE_AUDIENCES = ['customers', 'team'] as const

export interface EmailPurposeTemplate {
  /** The template, as named in ./mail-class. */
  emailType: string
  /** For a template with several copies (the ticket email's kinds). Absent = every copy. */
  kind?: string
  /** For a template sent to more than one audience. Absent = every audience. */
  audience?: 'customers' | 'team'
}

export interface EmailPurpose {
  id: string
  module: EmailPurposeModule
  audience: EmailPurposeAudience
  mode: EmailPurposeMode
  templates: readonly EmailPurposeTemplate[]
  /** For a `switch` purpose: false when a workspace starts with it off.
   *  Absent = on. */
  defaultOn?: false
}

export const EMAIL_PURPOSES = [
  // Feedback and roadmaps
  {
    id: 'feedback.status_update',
    module: 'feedback',
    audience: 'both',
    mode: 'switch',
    templates: [{ emailType: 'StatusChangeEmail' }],
  },
  {
    id: 'feedback.new_comment',
    module: 'feedback',
    audience: 'both',
    mode: 'switch',
    templates: [{ emailType: 'NewCommentEmail' }],
  },
  {
    id: 'feedback.mention',
    module: 'feedback',
    audience: 'both',
    mode: 'switch',
    templates: [{ emailType: 'PostMentionEmail' }],
  },
  {
    id: 'feedback.moderation_decision',
    module: 'feedback',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'ModerationDecisionEmail' }],
  },

  // Support
  {
    // A teammate told of a customer's message when nobody is online to see it.
    id: 'support.new_message',
    module: 'support',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'ConversationMessageEmail', audience: 'team' }],
  },
  {
    id: 'support.note_mention',
    module: 'support',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'NoteMentionEmail' }],
  },
  {
    id: 'support.automatic_reply',
    module: 'support',
    audience: 'customers',
    mode: 'switch',
    // Off until a workspace turns it on.
    defaultOn: false,
    templates: [{ emailType: 'ConversationAutoAckEmail' }],
  },
  {
    // Carries the rating links when ratings are on.
    id: 'support.closing_message',
    module: 'support',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'ConversationClosedEmail' }],
  },
  {
    id: 'support.sla_warning',
    module: 'support',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'sla_warning' }],
  },
  {
    id: 'support.sla_breach',
    module: 'support',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'sla_breach' }],
  },
  {
    // What a teammate wrote to a customer who writes by email, on a
    // conversation or a ticket: the reply itself, so always sent. Also the
    // chat card when it is the customer's only copy of a message: the start of
    // a conversation a teammate opened, a reply on their ticket, a reply to
    // someone added to the thread.
    id: 'support.team_reply',
    module: 'support',
    audience: 'customers',
    mode: 'always',
    templates: [
      { emailType: 'ConversationReplyEmail' },
      { emailType: 'TicketEventEmail', kind: 'reply', audience: 'customers' },
    ],
  },
  {
    // A teammate's reply on a chat (the Messenger, the portal) mailed to a
    // customer who is not on the page to see it. The reply stays in the chat.
    id: 'support.offline_reply',
    module: 'support',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'ConversationMessageEmail', audience: 'customers' }],
  },
  {
    id: 'support.rating_request',
    module: 'support',
    audience: 'customers',
    mode: 'workflow',
    templates: [{ emailType: 'CsatRequestEmail' }],
  },

  // Tickets
  {
    id: 'tickets.received',
    module: 'tickets',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'created' }],
  },
  {
    id: 'tickets.resolved',
    module: 'tickets',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'status_resolved', audience: 'customers' }],
  },
  {
    // The same news, sent to the teammates who watch the ticket.
    id: 'tickets.resolved_watching',
    module: 'tickets',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'status_resolved', audience: 'team' }],
  },
  {
    // A teammate's reply, sent to the teammates who watch the ticket.
    id: 'tickets.reply',
    module: 'tickets',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'reply', audience: 'team' }],
  },
  {
    id: 'tickets.assigned',
    module: 'tickets',
    audience: 'team',
    mode: 'switch',
    templates: [
      { emailType: 'TicketEventEmail', kind: 'assigned' },
      { emailType: 'TicketEventEmail', kind: 'assigned_team' },
    ],
  },
  {
    // A ticket's due date is within 24 hours, sent to whoever answers for it.
    id: 'tickets.due_soon',
    module: 'tickets',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'due_soon' }],
  },
  {
    id: 'tickets.overdue',
    module: 'tickets',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'overdue' }],
  },
  {
    // A customer told that a teammate shared a ticket with them.
    id: 'tickets.shared',
    module: 'tickets',
    audience: 'customers',
    mode: 'switch',
    templates: [{ emailType: 'TicketEventEmail', kind: 'shared' }],
  },

  // Changelog
  {
    id: 'changelog.new_entry',
    module: 'changelog',
    audience: 'subscribers',
    mode: 'switch',
    templates: [{ emailType: 'ChangelogPublishedEmail' }],
  },

  // Status
  {
    id: 'status.incident_or_maintenance',
    module: 'status',
    audience: 'subscribers',
    mode: 'switch',
    templates: [
      { emailType: 'StatusIncidentPublishedEmail' },
      { emailType: 'StatusMaintenanceScheduledEmail' },
      { emailType: 'StatusIncidentUpdateEmail' },
    ],
  },
  {
    id: 'status.down_alert',
    module: 'status',
    audience: 'team',
    mode: 'switch',
    templates: [{ emailType: 'StatusDownAlertEmail' }, { emailType: 'StatusCertExpiringEmail' }],
  },
  {
    // The confirmation a visitor asks for when subscribing with just an address.
    id: 'status.subscribe_confirm',
    module: 'status',
    audience: 'subscribers',
    mode: 'always',
    templates: [{ emailType: 'StatusSubscribeConfirmEmail' }],
  },

  // Sign-in and security
  {
    id: 'security.magic_link',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'MagicLinkEmail' }],
  },
  {
    id: 'security.signup_not_allowed',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'SignupNotAllowedEmail' }],
  },
  {
    id: 'security.password_reset',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'PasswordResetEmail' }],
  },
  {
    id: 'security.verify_address',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'VerifyAddressEmail' }],
  },
  {
    id: 'security.new_sign_in',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'NewSignInEmail' }],
  },
  {
    id: 'security.recovery_code_used',
    module: 'security',
    audience: 'account',
    mode: 'always',
    templates: [{ emailType: 'RecoveryCodeUsedEmail' }],
  },
  {
    id: 'security.invitation',
    module: 'security',
    audience: 'team',
    mode: 'always',
    templates: [{ emailType: 'InvitationEmail' }],
  },
  {
    id: 'security.portal_invite',
    module: 'security',
    audience: 'customers',
    mode: 'always',
    templates: [{ emailType: 'PortalInviteEmail' }],
  },

  // Notices about the workspace itself
  {
    id: 'notices.sending_domain_attention',
    module: 'notices',
    audience: 'team',
    mode: 'personal',
    templates: [{ emailType: 'SendingDomainAttentionEmail' }],
  },
  {
    id: 'notices.domain_attention',
    module: 'notices',
    audience: 'team',
    mode: 'personal',
    templates: [{ emailType: 'DomainAttentionEmail' }],
  },
  {
    id: 'notices.onboarding_welcome',
    module: 'notices',
    audience: 'team',
    mode: 'personal',
    templates: [{ emailType: 'OnboardingWelcomeEmail' }],
  },
  {
    id: 'notices.onboarding_nudge',
    module: 'notices',
    audience: 'team',
    mode: 'personal',
    templates: [{ emailType: 'OnboardingNudgeEmail' }],
  },
  {
    id: 'notices.plan_limits',
    module: 'notices',
    audience: 'team',
    mode: 'always',
    templates: [{ emailType: 'PlanLimitsEmail' }],
  },
  {
    // The Messenger install code, sent to whoever a teammate names.
    id: 'notices.messenger_install',
    module: 'notices',
    audience: 'team',
    mode: 'on_request',
    templates: [{ emailType: 'MessengerInstallEmail' }],
  },
] as const satisfies readonly EmailPurpose[]

export type EmailPurposeId = (typeof EMAIL_PURPOSES)[number]['id']

/** The purposes the ticket email serves. */
export type TicketEmailPurpose = Extract<
  EmailPurposeId,
  `tickets.${string}` | 'support.team_reply' | 'support.sla_warning' | 'support.sla_breach'
>

/** The purposes the conversation message email serves (with its human reply template). */
export type ConversationMessagePurpose =
  'support.new_message' | 'support.team_reply' | 'support.offline_reply'

export function isEmailPurposeId(id: string): id is EmailPurposeId {
  return EMAIL_PURPOSES.some((p) => p.id === id)
}

export function getEmailPurpose(id: EmailPurposeId): EmailPurpose {
  return EMAIL_PURPOSES.find((p) => p.id === id)!
}

/** Whether a workspace that never touched a purpose's switch sends it. */
export function emailPurposeDefaultOn(id: EmailPurposeId): boolean {
  return getEmailPurpose(id).defaultOn !== false
}

/**
 * The switch of a purpose sent to a list of subscribers (a changelog entry, a
 * status notice) could not be read. Such a send waits for the switch rather
 * than going out on a guess, so this is retryable (status 503): the queued job
 * tries again.
 */
export class EmailSwitchUnreadableError extends Error {
  readonly code = 'EMAIL_SWITCH_UNREADABLE'
  readonly status = 503
  constructor(purpose: string, cause?: unknown) {
    super(`The '${purpose}' email switch could not be read`, { cause })
    this.name = 'EmailSwitchUnreadableError'
  }
}

/**
 * What to do with a send when its switch cannot be read: wait (throw) for a
 * subscriber broadcast, else whatever the purpose's default is.
 */
export function onUnreadableEmailSwitch(id: EmailPurposeId, cause?: unknown): boolean {
  if (getEmailPurpose(id).audience === 'subscribers')
    throw new EmailSwitchUnreadableError(id, cause)
  return emailPurposeDefaultOn(id)
}

/**
 * The one purpose a template, copy and audience is sent for. Throws when none
 * or more than one fits: either is a registry mistake, and the coverage test
 * is what keeps it from reaching a send.
 */
export function emailPurposeFor(query: {
  emailType: string
  kind?: string
  audience?: 'customers' | 'team'
}): EmailPurposeId {
  const found = EMAIL_PURPOSES.filter((p) =>
    (p.templates as readonly EmailPurposeTemplate[]).some(
      (t) =>
        t.emailType === query.emailType &&
        (t.kind === undefined || t.kind === query.kind) &&
        (t.audience === undefined || t.audience === query.audience)
    )
  )
  if (found.length !== 1) {
    throw new Error(
      `email purpose: ${found.length} purposes fit ${query.emailType}` +
        `${query.kind ? `/${query.kind}` : ''}${query.audience ? `/${query.audience}` : ''}`
    )
  }
  return found[0].id
}

/** The purpose of one ticket email, from its copy and who reads it. */
export function ticketEmailPurpose(
  kind: TicketEmailKind,
  audience: TicketEmailAudience
): TicketEmailPurpose {
  return emailPurposeFor({ emailType: 'TicketEventEmail', kind, audience }) as TicketEmailPurpose
}
