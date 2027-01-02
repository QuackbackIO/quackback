/**
 * Sample content for every email the registry lists, for previews and test
 * sends.
 *
 * Each sample calls the email's real sender with made-up but realistic facts
 * (a post, a ticket, a teammate) and the real workspace's name, logo, From and
 * reader language from the caller. Run inside ./preview, the sender renders the
 * email exactly as a real send would, and stops before anything leaves.
 *
 * Codes and links in sign-in and security emails are clearly fake: the code is
 * 000000 and the links point at an `email-preview` page that does not exist.
 * No sample carries a reply address or a message id, so a test send never
 * threads into a real conversation.
 *
 * A test holds every template, copy and audience of every purpose to a sample
 * that renders as that template, for that purpose.
 */
import { ENGLISH_EMAIL, type EmailLocale } from './i18n'
import {
  sendChangelogPublishedEmail,
  sendConversationAutoAckEmail,
  sendConversationClosedEmail,
  sendConversationMessageEmail,
  sendCsatRequestEmail,
  sendDomainAttentionEmail,
  sendInvitationEmail,
  sendMagicLinkEmail,
  sendMessengerInstallEmail,
  sendModerationDecisionEmail,
  sendNewCommentEmail,
  sendNewSignInEmail,
  sendWorkflowNotificationEmail,
  sendNoteMentionEmail,
  sendOnboardingNudgeEmail,
  sendOnboardingWelcomeEmail,
  sendPasswordResetEmail,
  sendPlanLimitsEmail,
  sendPortalInviteEmail,
  sendPostMentionEmail,
  sendRecoveryCodeUsedEmail,
  sendSendingDomainAttentionEmail,
  sendStatusDownAlertEmail,
  sendStatusCertExpiringEmail,
  sendSignupNotAllowedEmail,
  sendStatusChangeEmail,
  sendStatusIncidentPublishedEmail,
  sendStatusMaintenanceScheduledEmail,
  sendStatusIncidentUpdateEmail,
  sendStatusSubscribeConfirmEmail,
  sendTicketEventEmail,
  sendVerifyAddressEmail,
} from './index'
import {
  getEmailPurpose,
  type ConversationMessagePurpose,
  type EmailPurposeId,
  type EmailPurposeTemplate,
  type TicketEmailKind,
  type TicketEmailPurpose,
} from './purposes'
import type { ContactEmail, SecureRecipient } from './recipient'
import type { InvitationEmailCopy } from './templates/invitation'
import type { SendingIdentity } from './sender'

/** What a sample takes from the real workspace and reader. */
export interface EmailSampleContext {
  workspaceName: string
  /** The address it is addressed to. A test send replaces it anyway. */
  to: string
  /** The reader's name, where an email greets them. */
  recipientName?: string
  /** The workspace's own web address, for links. No trailing slash. */
  baseUrl: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
  /** The From a real send of this email uses, when not the platform default. */
  from?: SendingIdentity
  fromDisplayName?: string
  /** The team invitation's words in the reader's language, which the app
   *  builds itself (subject included). English without them. */
  invitationCopy?: InvitationEmailCopy & { subject: string }
}

/** The fake code shown in sign-in and address emails. */
export const SAMPLE_CODE = '000000'

const CUSTOMER = 'Jordan Lee'
const TEAMMATE = 'Sam Rivera'
const POST_TITLE = 'Export reports as CSV'
const TICKET_LABEL = '#1042'
const TICKET_TITLE = 'Invoices show the wrong currency'

type Sample = (ctx: EmailSampleContext, purpose: EmailPurposeId) => Promise<unknown>

/** A sample's recipient. The preview never sends, and a test send replaces it
 *  with the signed-in person's own address, so the class is not a claim. */
const recipient = (ctx: EmailSampleContext) => ctx.to as SecureRecipient

const i18nOf = (ctx: EmailSampleContext) => ctx.i18n ?? ENGLISH_EMAIL

/** A link to a page that does not exist, for codes and links that must not work. */
const fakeLink = (ctx: EmailSampleContext, what: string) => `${ctx.baseUrl}/email-preview/${what}`

const links = (ctx: EmailSampleContext) => ({
  post: `${ctx.baseUrl}/`,
  unsubscribe: fakeLink(ctx, 'sample-unsubscribe'),
  preferences: `${ctx.baseUrl}/settings/preferences`,
  inbox: `${ctx.baseUrl}/admin/inbox`,
  changelog: `${ctx.baseUrl}/changelog`,
  status: `${ctx.baseUrl}/status`,
  settings: `${ctx.baseUrl}/admin/settings`,
})

/** A fixed moment, written the way the reader's language writes it. */
function sampleDate(ctx: EmailSampleContext, iso = '2026-11-30T09:41:00Z'): string {
  const lang = i18nOf(ctx).lang
  return new Date(iso).toLocaleString(lang === 'en' ? 'en-US' : lang, {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC',
  })
}

const from = (ctx: EmailSampleContext) => ({
  from: ctx.from,
  fromDisplayName: ctx.fromDisplayName,
})

const common = (ctx: EmailSampleContext) => ({
  workspaceName: ctx.workspaceName,
  logoUrl: ctx.logoUrl,
  i18n: i18nOf(ctx),
})

function ticketSample(kind: TicketEmailKind): Sample {
  return (ctx, purpose) => {
    // Teammates (assignees, SLA owners, watchers) are sent to the inbox.
    const team = getEmailPurpose(purpose).audience === 'team'
    return sendTicketEventEmail({
      to: ctx.to,
      kind,
      purpose: purpose as TicketEmailPurpose,
      ticketLabel: TICKET_LABEL,
      title: TICKET_TITLE,
      ...common(ctx),
      ...from(ctx),
      ctaUrl: team ? links(ctx).inbox : links(ctx).post,
      messageBody:
        kind === 'reply'
          ? 'Thanks for the screenshots. The currency now follows your billing country, and the invoices from this month have been corrected.'
          : undefined,
      authorName: kind === 'reply' ? TEAMMATE : undefined,
      statusChange:
        kind === 'status_resolved'
          ? { previousLabel: 'In progress', newLabel: 'Resolved' }
          : undefined,
      dueLabel: kind.startsWith('sla_') ? sampleDate(ctx, '2026-11-30T13:00:00Z') : undefined,
      preferencesUrl: links(ctx).preferences,
    })
  }
}

function conversationSample(direction: 'agent_reply' | 'visitor_message', channel: string): Sample {
  return (ctx, purpose) =>
    sendConversationMessageEmail({
      to: ctx.to,
      direction,
      senderName:
        purpose === 'support.workflow_message'
          ? ctx.workspaceName
          : direction === 'visitor_message'
            ? CUSTOMER
            : TEAMMATE,
      senderIsTeam: purpose === 'support.workflow_message',
      messagePreview:
        direction === 'visitor_message'
          ? 'Hi, I was charged twice this month. Can you take a look?'
          : 'You were right, the second charge was a mistake. We have refunded it, and it should reach your account in 3 to 5 days.',
      ctaUrl: direction === 'visitor_message' ? links(ctx).inbox : links(ctx).post,
      channel,
      conversationSubject: channel === 'email' ? 'Charged twice this month' : null,
      isFirstMessage: true,
      ...common(ctx),
      ...from(ctx),
      purpose: purpose as ConversationMessagePurpose,
    })
}

const ONBOARDING = (ctx: EmailSampleContext, nudge: boolean) => ({
  to: ctx.to,
  subject: nudge
    ? `Your first feedback is one link away`
    : `${ctx.workspaceName} is ready, ${ctx.recipientName ?? TEAMMATE}`,
  workspaceName: ctx.workspaceName,
  logoUrl: ctx.logoUrl,
  unsubscribeUrl: links(ctx).unsubscribe,
  lang: i18nOf(ctx).lang,
  dir: i18nOf(ctx).dir,
  preview: nudge ? 'Share your board to hear from customers.' : 'Your workspace is ready to use.',
  heading: nudge ? 'Share your board' : `${ctx.workspaceName} is ready`,
  paragraphs: nudge
    ? ['Nobody has left feedback yet. Share the link with a few customers to get started.']
    : ['Your feedback board, roadmap and changelog are ready for customers.'],
  cta: { label: nudge ? 'Copy the link' : 'Open your workspace', url: links(ctx).settings },
  footer: {
    reason: "You're receiving this because you created this workspace.",
    unsubscribeLabel: 'Unsubscribe',
  },
})

/** One sample per template, copy and audience, keyed as {@link sampleKey}. */
const SAMPLES: Record<string, Sample> = {
  StatusChangeEmail: (ctx) =>
    sendStatusChangeEmail({
      to: ctx.to,
      postTitle: POST_TITLE,
      postUrl: links(ctx).post,
      previousStatus: 'Planned',
      newStatus: 'In progress',
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      isPostAuthor: true,
      ...common(ctx),
      ...from(ctx),
    }),
  NewCommentEmail: (ctx) =>
    sendNewCommentEmail({
      to: ctx.to,
      postTitle: POST_TITLE,
      postUrl: links(ctx).post,
      commenterName: TEAMMATE,
      commentPreview:
        'Good news: CSV export is in testing now. You will be able to pick the columns and date range.',
      isTeamMember: true,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      isPostAuthor: true,
      ...common(ctx),
      ...from(ctx),
    }),
  PostMentionEmail: (ctx) =>
    sendPostMentionEmail({
      to: ctx.to,
      mentionerName: TEAMMATE,
      postTitle: POST_TITLE,
      excerpt: `@${ctx.recipientName ?? CUSTOMER} would a weekly export by email work for your team too?`,
      postUrl: links(ctx).post,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),
  ModerationDecisionEmail: (ctx) =>
    sendModerationDecisionEmail({
      to: ctx.to,
      item: 'post',
      decision: 'approved',
      postTitle: POST_TITLE,
      postUrl: links(ctx).post,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),

  'ConversationMessageEmail//team': conversationSample('visitor_message', 'messenger'),
  'ConversationMessageEmail//customers': conversationSample('agent_reply', 'messenger'),
  'ConversationMessageEmail/workflow/customers': conversationSample('agent_reply', 'messenger'),
  'ConversationReplyEmail/workflow': conversationSample('agent_reply', 'email'),
  ConversationReplyEmail: conversationSample('agent_reply', 'email'),
  WorkflowNotificationEmail: (ctx) =>
    sendWorkflowNotificationEmail({
      to: ctx.to,
      workflowName: 'Follow up',
      message: 'Due tomorrow',
      inboxUrl: links(ctx).inbox,
      preferencesUrl: ctx.baseUrl + '/admin/settings/notifications',
      ...common(ctx),
    }),
  NoteMentionEmail: (ctx) =>
    sendNoteMentionEmail({
      to: ctx.to,
      authorName: TEAMMATE,
      preview: `@${ctx.recipientName ?? 'Alex'} can you check the refund went through for this customer?`,
      conversationUrl: links(ctx).inbox,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
    }),
  ConversationAutoAckEmail: (ctx) =>
    sendConversationAutoAckEmail({
      to: ctx.to,
      conversationSubject: 'Charged twice this month',
      ...common(ctx),
      ...from(ctx),
    }),
  ConversationClosedEmail: (ctx) =>
    sendConversationClosedEmail({
      to: ctx.to,
      variant: 'closed',
      conversationSubject: 'Charged twice this month',
      viewUrl: links(ctx).post,
      csatPrompt: 'How did we do?',
      ratingUrls: [1, 2, 3, 4, 5].map((n) => fakeLink(ctx, `sample-rating-${n}`)) as unknown as [
        string,
        string,
        string,
        string,
        string,
      ],
      ...common(ctx),
      ...from(ctx),
    }),
  CsatRequestEmail: (ctx) =>
    sendCsatRequestEmail({
      to: ctx.to,
      promptText: 'How would you rate the help you got today?',
      ratingUrls: [1, 2, 3, 4, 5].map((n) => fakeLink(ctx, `sample-rating-${n}`)) as unknown as [
        string,
        string,
        string,
        string,
        string,
      ],
      conversationSubject: 'Charged twice this month',
      ...common(ctx),
      ...from(ctx),
    }),

  'TicketEventEmail/sla_warning': ticketSample('sla_warning'),
  'TicketEventEmail/sla_breach': ticketSample('sla_breach'),
  'TicketEventEmail/reply/customers': ticketSample('reply'),
  'TicketEventEmail/reply/team': ticketSample('reply'),
  'TicketEventEmail/created': ticketSample('created'),
  'TicketEventEmail/status_resolved/customers': ticketSample('status_resolved'),
  'TicketEventEmail/status_resolved/team': ticketSample('status_resolved'),
  'TicketEventEmail/assigned': ticketSample('assigned'),
  'TicketEventEmail/assigned_team': ticketSample('assigned_team'),

  ChangelogPublishedEmail: (ctx) =>
    sendChangelogPublishedEmail({
      to: ctx.to,
      changelogTitle: 'CSV export and faster search',
      changelogUrl: links(ctx).changelog,
      contentPreview:
        'You can now export any report as CSV, and search returns results twice as fast.',
      contentHtml:
        '<p>You can now export any report as <strong>CSV</strong>: pick the columns and the date range, and the file is ready in seconds.</p><p>Search is also twice as fast on large workspaces.</p>',
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),
  StatusIncidentPublishedEmail: (ctx) =>
    sendStatusIncidentPublishedEmail({
      to: ctx.to,
      incidentTitle: 'Slow page loads in Europe',
      impact: 'minor',
      statusLabel: 'Investigating',
      body: 'Some pages are loading slowly for visitors in Europe. We are looking into it and will post an update within 30 minutes.',
      affectedComponents: [
        { name: 'Website', status: 'Degraded performance' },
        { name: 'API', status: 'Operational' },
      ],
      incidentUrl: links(ctx).status,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),
  StatusIncidentUpdateEmail: (ctx) =>
    sendStatusIncidentUpdateEmail({
      to: ctx.to,
      kind: 'resolved',
      incidentTitle: 'Slow page loads in Europe',
      impact: 'minor',
      statusLabel: 'Resolved',
      body: 'Pages are loading at normal speed again for visitors in Europe. Thanks for your patience.',
      affectedComponents: [{ name: 'Website', status: 'Operational' }],
      incidentUrl: links(ctx).status,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),
  StatusMaintenanceScheduledEmail: (ctx) =>
    sendStatusMaintenanceScheduledEmail({
      to: ctx.to,
      maintenanceTitle: 'Database upgrade',
      body: 'We are upgrading our database. The app stays available, but saving may pause for up to a minute.',
      startLabel: sampleDate(ctx, '2026-12-05T02:00:00Z'),
      endLabel: sampleDate(ctx, '2026-12-05T03:00:00Z'),
      affectedComponents: ['Website', 'API'],
      incidentUrl: links(ctx).status,
      unsubscribeUrl: links(ctx).unsubscribe,
      preferencesUrl: links(ctx).preferences,
      ...common(ctx),
      ...from(ctx),
    }),

  MagicLinkEmail: (ctx) =>
    sendMagicLinkEmail({
      to: recipient(ctx),
      signInUrl: fakeLink(ctx, 'sample-link'),
      code: SAMPLE_CODE,
      ...common(ctx),
    }),
  SignupNotAllowedEmail: (ctx) =>
    sendSignupNotAllowedEmail({ to: ctx.to as ContactEmail, ...common(ctx) }),
  PasswordResetEmail: (ctx) =>
    sendPasswordResetEmail({
      to: recipient(ctx),
      resetLink: fakeLink(ctx, 'sample-link'),
      ...common(ctx),
    }),
  VerifyAddressEmail: (ctx) =>
    sendVerifyAddressEmail({ to: ctx.to, code: SAMPLE_CODE, ...common(ctx) }),
  NewSignInEmail: (ctx) =>
    sendNewSignInEmail({
      to: recipient(ctx),
      occurredAt: sampleDate(ctx),
      ipAddress: '203.0.113.24',
      userAgent: 'Firefox on macOS',
      location: 'Lisbon, Portugal',
      settingsUrl: links(ctx).preferences,
      ...common(ctx),
    }),
  RecoveryCodeUsedEmail: (ctx) =>
    sendRecoveryCodeUsedEmail({
      to: recipient(ctx),
      occurredAt: sampleDate(ctx),
      ipAddress: '203.0.113.24',
      userAgent: 'Firefox on macOS',
      ...common(ctx),
    }),
  InvitationEmail: (ctx) =>
    sendInvitationEmail({
      to: recipient(ctx),
      invitedByName: TEAMMATE,
      inviteeName: ctx.recipientName,
      workspaceName: ctx.workspaceName,
      inviteLink: fakeLink(ctx, 'sample-link'),
      logoUrl: ctx.logoUrl,
      copy: ctx.invitationCopy,
    }),
  PortalInviteEmail: (ctx) =>
    sendPortalInviteEmail({
      to: recipient(ctx),
      inviteLink: fakeLink(ctx, 'sample-link'),
      personalMessage: 'We would love your ideas for what we build next.',
      ...common(ctx),
    }),

  StatusSubscribeConfirmEmail: (ctx) =>
    sendStatusSubscribeConfirmEmail({
      to: ctx.to,
      scope: { kind: 'page' },
      // A link that must not work: it would confirm nothing anyway.
      confirmUrl: fakeLink(ctx, 'sample-status-confirm'),
      ...common(ctx),
      ...from(ctx),
    }),
  StatusDownAlertEmail: (ctx) =>
    sendStatusDownAlertEmail({
      to: recipient(ctx),
      name: 'Checkout API health',
      monitorName: 'Checkout API health',
      posted: false,
      hidden: false,
      neverUp: false,
      startedAt: '2026-11-30T09:41:00Z',
      postAt: '2026-11-30T09:51:00Z',
      now: '2026-11-30T09:46:00Z',
      postedAt: null,
      rootCause: 'HTTP 503 Service Unavailable',
      statusPageShows: 'operational',
      ifPosted: { status: 'major_outage', title: 'Checkout API is unavailable' },
      incidentUrl: `${ctx.baseUrl}/admin/status`,
      ...common(ctx),
    }),
  StatusCertExpiringEmail: (ctx) =>
    sendStatusCertExpiringEmail({
      to: recipient(ctx),
      name: 'Checkout API health',
      expiresAt: '2026-12-14T12:00:00Z',
      daysLeft: 14,
      monitorUrl: `${ctx.baseUrl}/admin/status/monitors`,
      ...common(ctx),
    }),
  SendingDomainAttentionEmail: (ctx) =>
    sendSendingDomainAttentionEmail({
      to: recipient(ctx),
      domain: 'mail.example.com',
      record: {
        purpose: 'dkim',
        type: 'CNAME',
        name: 'qb._domainkey.mail.example.com',
        state: 'missing',
      },
      settingsUrl: links(ctx).settings,
      ...common(ctx),
    }),
  DomainAttentionEmail: (ctx) =>
    sendDomainAttentionEmail({
      to: recipient(ctx),
      domain: 'example.com',
      record: { name: '_quackback.example.com', value: 'quackback-verify=sample' },
      deadline: sampleDate(ctx, '2026-12-07T00:00:00Z'),
      settingsUrl: links(ctx).settings,
      ...common(ctx),
    }),
  OnboardingWelcomeEmail: (ctx) => sendOnboardingWelcomeEmail(ONBOARDING(ctx, false)),
  OnboardingNudgeEmail: (ctx) => sendOnboardingNudgeEmail(ONBOARDING(ctx, true)),
  PlanLimitsEmail: (ctx) =>
    sendPlanLimitsEmail({
      to: recipient(ctx),
      kind: 'start',
      planName: 'Free',
      fromPlanName: 'Pro',
      deadline: 'Dec 7',
      deadlineHeading: 'Mon, Dec 7',
      rows: [{ key: 'maxBoards', used: 5, cap: 1 }],
      pausingFeatures: ['webhooks'],
      limitsUrl: links(ctx).settings,
      planUrl: links(ctx).settings,
      ...common(ctx),
    }),
  MessengerInstallEmail: (ctx) =>
    sendMessengerInstallEmail({
      to: ctx.to,
      senderName: TEAMMATE,
      snippet: `<script src="${ctx.baseUrl}/api/widget/sdk.js" async></script>`,
      ...common(ctx),
    }),
}

/** A template's key in {@link SAMPLES}: `emailType[/kind][/audience]`. */
function sampleKey(t: EmailPurposeTemplate): string {
  if (t.audience) return `${t.emailType}/${t.kind ?? ''}/${t.audience}`
  return t.kind ? `${t.emailType}/${t.kind}` : t.emailType
}

/** The templates a purpose is sent with, in registry order. */
export function emailSampleTemplates(id: EmailPurposeId): readonly EmailPurposeTemplate[] {
  return getEmailPurpose(id).templates
}

/**
 * The sample of one template of a purpose: a function that runs the email's
 * real sender with sample facts. Run it inside ./preview's previewEmail or
 * sendTestEmail. Throws for a template the purpose does not have.
 */
export function emailSample(
  id: EmailPurposeId,
  templateIndex = 0
): (ctx: EmailSampleContext) => Promise<unknown> {
  const template = emailSampleTemplates(id)[templateIndex]
  const sample = template ? SAMPLES[sampleKey(template)] : undefined
  if (!template || !sample) {
    throw new Error(`email sample: ${id} has no template ${templateIndex}`)
  }
  return (ctx) => sample(ctx, id)
}
