/**
 * One sample of each template whose buttons, links or accent bars carry the
 * workspace brand, for render tests that sweep them all.
 */
import type { ReactElement } from 'react'
import { ChangelogPublishedEmail } from '../templates/changelog-published'
import { ConversationClosedEmail } from '../templates/conversation-closed'
import { ConversationMessageEmail } from '../templates/conversation-message'
import { ConversationReplyEmail } from '../templates/conversation-reply'
import { DomainAttentionEmail } from '../templates/domain-attention'
import { InvitationEmail } from '../templates/invitation'
import { MagicLinkEmail } from '../templates/magic-link'
import { ModerationDecisionEmail } from '../templates/moderation-decision'
import { NewCommentEmail } from '../templates/new-comment'
import { NewSignInEmail } from '../templates/new-sign-in'
import { NoteMentionEmail } from '../templates/note-mention'
import { OnboardingEmail } from '../templates/onboarding-email'
import { PasswordResetEmail } from '../templates/password-reset'
import { PlanLimitsEmail } from '../templates/plan-limits'
import { PortalInviteEmail } from '../templates/portal-invite'
import { PostMentionEmail } from '../templates/post-mention'
import { SendingDomainAttentionEmail } from '../templates/sending-domain-attention'
import { StatusChangeEmail } from '../templates/status-change'
import { StatusIncidentPublishedEmail } from '../templates/status-incident-published'
import { StatusMaintenanceScheduledEmail } from '../templates/status-maintenance-scheduled'
import { StatusIncidentUpdateEmail } from '../templates/status-incident-update'
import { TicketEventEmail } from '../templates/ticket-event'

const URL = 'https://acme.example.com/p/1'
const UNSUB = 'https://acme.example.com/unsubscribe?token=t'
const PREFS = 'https://acme.example.com/settings/notifications'
const SETTINGS = 'https://acme.example.com/admin/settings'
const RATINGS = ['1', '2', '3', '4', '5'].map((n) => `${URL}/rate/${n}`) as unknown as readonly [
  string,
  string,
  string,
  string,
  string,
]

/** What each sample shows: a filled button, a text link, an accent bar. */
export interface TemplateSample {
  name: string
  element: () => ReactElement
  button: boolean
  link: boolean
  accent: boolean
  /** Plain templates: only the link colour follows the brand. */
  plain?: boolean
}

export const TEMPLATE_SAMPLES: TemplateSample[] = [
  {
    name: 'changelog-published',
    button: true,
    link: true,
    accent: false,
    element: () =>
      ChangelogPublishedEmail({
        changelogTitle: 'Release',
        changelogUrl: URL,
        contentPreview: 'Preview',
        organizationName: 'Acme',
        unsubscribeUrl: UNSUB,
        preferencesUrl: PREFS,
      }),
  },
  {
    name: 'conversation-closed',
    button: false,
    link: true,
    accent: false,
    plain: true,
    element: () =>
      ConversationClosedEmail({
        workspaceName: 'Acme',
        variant: 'closed',
        viewUrl: URL,
        ratingUrls: RATINGS,
      }),
  },
  {
    name: 'conversation-message',
    button: false,
    link: true,
    accent: true,
    element: () =>
      ConversationMessageEmail({
        heading: 'New reply',
        intro: 'An agent replied.',
        senderName: 'Agent',
        messagePreview: 'Hello there',
        ctaUrl: URL,
        ctaLabel: 'View conversation',
        organizationName: 'Acme',
        reason: 'You have an open conversation.',
      }),
  },
  {
    name: 'conversation-reply',
    button: false,
    link: true,
    accent: false,
    plain: true,
    element: () =>
      ConversationReplyEmail({ messagePreview: 'Hello', agentName: 'Agent', viewUrl: URL }),
  },
  {
    name: 'domain-attention',
    button: false,
    link: true,
    accent: false,
    element: () =>
      DomainAttentionEmail({
        domain: 'acme.com',
        record: { name: '_quackback.acme.com', value: 'abc' },
        settingsUrl: SETTINGS,
        workspaceName: 'Acme',
      }),
  },
  {
    name: 'invitation',
    button: true,
    link: true,
    accent: false,
    element: () =>
      InvitationEmail({ invitedByName: 'Bob', organizationName: 'Acme', inviteLink: URL }),
  },
  {
    name: 'magic-link',
    button: true,
    link: false,
    accent: false,
    element: () => MagicLinkEmail({ signInUrl: URL, code: '123456', workspaceName: 'Acme' }),
  },
  {
    name: 'moderation-decision',
    button: true,
    link: true,
    accent: false,
    element: () =>
      ModerationDecisionEmail({
        item: 'post',
        decision: 'approved',
        postTitle: 'Dark mode',
        postUrl: URL,
        workspaceName: 'Acme',
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'new-comment',
    button: true,
    link: true,
    accent: true,
    element: () =>
      NewCommentEmail({
        postTitle: 'Dark mode',
        postUrl: URL,
        commenterName: 'Ann',
        commentPreview: 'Yes please',
        isTeamMember: false,
        organizationName: 'Acme',
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'new-sign-in',
    button: false,
    link: true,
    accent: false,
    element: () =>
      NewSignInEmail({
        workspaceName: 'Acme',
        occurredAt: '29 Nov 2026, 10:00 UTC',
        ipAddress: '203.0.113.1',
        settingsUrl: SETTINGS,
      }),
  },
  {
    name: 'note-mention',
    button: true,
    link: true,
    accent: true,
    element: () =>
      NoteMentionEmail({
        authorName: 'Ann',
        preview: 'Can you look?',
        conversationUrl: URL,
        workspaceName: 'Acme',
        preferencesUrl: PREFS,
      }),
  },
  {
    name: 'onboarding-email',
    button: true,
    link: true,
    accent: false,
    element: () =>
      OnboardingEmail({
        lang: 'en',
        dir: 'ltr',
        preview: 'Ready',
        heading: 'Your portal is ready',
        paragraphs: ['Share it.'],
        share: { label: 'Your link', url: URL, text: URL },
        cta: { label: 'Open', url: URL },
        secondary: { lead: 'Or', label: 'invite your team', url: URL },
        footer: { reason: 'You signed up.', unsubscribeLabel: 'Unsubscribe' },
        workspaceName: 'Acme',
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'password-reset',
    button: true,
    link: true,
    accent: false,
    element: () => PasswordResetEmail({ resetLink: URL, workspaceName: 'Acme' }),
  },
  {
    name: 'plan-limits',
    button: true,
    link: true,
    accent: false,
    element: () =>
      PlanLimitsEmail({
        kind: 'start',
        workspaceName: 'Acme',
        planName: 'Free',
        deadline: '6 Dec 2026',
        deadlineHeading: 'By 6 Dec',
        rows: [{ key: 'maxBoards', used: 5, cap: 3 }],
        pausingFeatures: [],
        limitsUrl: SETTINGS,
        planUrl: SETTINGS,
      }),
  },
  {
    name: 'portal-invite',
    button: true,
    link: true,
    accent: false,
    element: () => PortalInviteEmail({ workspaceName: 'Acme', inviteLink: URL }),
  },
  {
    name: 'post-mention',
    button: true,
    link: true,
    accent: false,
    element: () =>
      PostMentionEmail({
        mentionerName: 'Ann',
        postTitle: 'Dark mode',
        excerpt: 'cc you',
        postUrl: URL,
        workspaceName: 'Acme',
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'sending-domain-attention',
    button: false,
    link: true,
    accent: false,
    element: () =>
      SendingDomainAttentionEmail({
        domain: 'mail.acme.com',
        settingsUrl: SETTINGS,
        workspaceName: 'Acme',
      }),
  },
  {
    name: 'status-change',
    button: true,
    link: true,
    accent: false,
    element: () =>
      StatusChangeEmail({
        postTitle: 'Dark mode',
        postUrl: URL,
        previousStatus: 'Open',
        newStatus: 'Planned',
        organizationName: 'Acme',
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'status-incident-published',
    button: true,
    link: true,
    accent: false,
    element: () =>
      StatusIncidentPublishedEmail({
        workspaceName: 'Acme',
        incidentTitle: 'API errors',
        impact: 'major',
        statusLabel: 'Investigating',
        body: 'We are looking.',
        affectedComponents: [{ name: 'API', status: 'Degraded performance' }],
        incidentUrl: URL,
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'status-incident-update',
    button: true,
    link: true,
    accent: false,
    element: () =>
      StatusIncidentUpdateEmail({
        kind: 'resolved',
        workspaceName: 'Acme',
        incidentTitle: 'API errors',
        impact: 'major',
        statusLabel: 'Resolved',
        body: 'All fixed.',
        affectedComponents: [{ name: 'API', status: 'Operational' }],
        incidentUrl: URL,
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'status-maintenance-scheduled',
    button: true,
    link: true,
    accent: false,
    element: () =>
      StatusMaintenanceScheduledEmail({
        workspaceName: 'Acme',
        maintenanceTitle: 'Upgrade',
        body: 'Short downtime.',
        startLabel: '1 Dec 10:00',
        endLabel: '1 Dec 11:00',
        affectedComponents: ['API'],
        incidentUrl: URL,
        unsubscribeUrl: UNSUB,
      }),
  },
  {
    name: 'ticket-event',
    button: true,
    link: true,
    accent: true,
    element: () =>
      TicketEventEmail({
        heading: 'Ticket updated',
        intro: 'Your ticket changed.',
        messageBody: 'We fixed it.',
        authorName: 'Agent',
        ctaUrl: URL,
        ctaLabel: 'View ticket',
        organizationName: 'Acme',
        reason: 'You opened this ticket.',
        preferencesUrl: PREFS,
      }),
  },
]
