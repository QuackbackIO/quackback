import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as email from '../index'
import type { EmailLogSinkEntry, EmailResult } from '../index'
import type { ContactEmail } from '../recipient'
import { sealedTo } from './brands'

/**
 * Every send records why it was sent on the outbound log. Each exported sender
 * is driven once on the console rung and the purpose is read off the entry the
 * log sink receives. The table is checked against the module's exports, so a
 * new sender without a case fails here.
 */

const ENV_KEYS = [
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SES_SECRET_ACCESS_KEY',
  'EMAIL_SMTP_HOST',
  'EMAIL_SMTP_PORT',
  'EMAIL_SMTP_USER',
  'EMAIL_SMTP_PASS',
  'EMAIL_RESEND_API_KEY',
  'RESEND_API_KEY',
  'EMAIL_FROM',
] as const

let entries: EmailLogSinkEntry[]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  entries = []
  email.setEmailLogSink((entry) => {
    entries.push(entry)
  })
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  email.setEmailLogSink(null)
  for (const key of ENV_KEYS) {
    if (saved[key] !== undefined) process.env[key] = saved[key]
    else delete process.env[key]
  }
})

const to = sealedTo('person@example.test')
const w = 'Acme'
const onboardingContent = {
  subject: 'Your workspace is ready',
  unsubscribeUrl: 'https://acme.test/unsubscribe?token=t',
  lang: 'en',
  dir: 'ltr' as const,
  preview: 'Ready',
  heading: 'Ready',
  paragraphs: ['Hello'],
  cta: { label: 'Open', url: 'https://acme.test/admin' },
  footer: { reason: 'You made a workspace', unsubscribeLabel: 'Unsubscribe' },
}
const ratingUrls = ['1', '2', '3', '4', '5'].map((n) => `https://acme.test/r/${n}`) as [
  string,
  string,
  string,
  string,
  string,
]

type Case = [purpose: string, send: () => Promise<EmailResult>]

/** One case per sender whose purpose follows from what it sends. */
const singlePurpose: Record<string, Case> = {
  sendInvitationEmail: [
    'security.invitation',
    () =>
      email.sendInvitationEmail({
        to,
        invitedByName: 'Sam',
        workspaceName: w,
        inviteLink: 'https://acme.test/invite',
      }),
  ],
  sendPortalInviteEmail: [
    'security.portal_invite',
    () => email.sendPortalInviteEmail({ to, workspaceName: w, inviteLink: 'https://acme.test/i' }),
  ],
  sendMessengerInstallEmail: [
    'notices.messenger_install',
    () =>
      email.sendMessengerInstallEmail({
        to,
        senderName: 'Sam',
        workspaceName: w,
        snippet: '<script></script>',
      }),
  ],
  sendOnboardingWelcomeEmail: [
    'notices.onboarding_welcome',
    () => email.sendOnboardingWelcomeEmail({ to, workspaceName: w, ...onboardingContent }),
  ],
  sendOnboardingNudgeEmail: [
    'notices.onboarding_nudge',
    () => email.sendOnboardingNudgeEmail({ to, workspaceName: w, ...onboardingContent }),
  ],
  sendMagicLinkEmail: [
    'security.magic_link',
    () =>
      email.sendMagicLinkEmail({
        to,
        signInUrl: 'https://acme.test/s',
        code: '123456',
        workspaceName: w,
      }),
  ],
  sendSignupNotAllowedEmail: [
    'security.signup_not_allowed',
    () =>
      email.sendSignupNotAllowedEmail({
        to: 'person@example.test' as ContactEmail,
        workspaceName: w,
      }),
  ],
  sendPasswordResetEmail: [
    'security.password_reset',
    () =>
      email.sendPasswordResetEmail({ to, resetLink: 'https://acme.test/reset', workspaceName: w }),
  ],
  sendRecoveryCodeUsedEmail: [
    'security.recovery_code_used',
    () => email.sendRecoveryCodeUsedEmail({ to, workspaceName: w, occurredAt: 'now' }),
  ],
  sendNewSignInEmail: [
    'security.new_sign_in',
    () => email.sendNewSignInEmail({ to, workspaceName: w, occurredAt: 'now' }),
  ],
  sendVerifyAddressEmail: [
    'security.verify_address',
    () => email.sendVerifyAddressEmail({ to, code: '123456', workspaceName: w }),
  ],
  sendStatusSubscribeConfirmEmail: [
    'status.subscribe_confirm',
    () =>
      email.sendStatusSubscribeConfirmEmail({
        to,
        workspaceName: w,
        scope: { kind: 'page' },
        confirmUrl: 'https://acme.test/status/confirm?token=t',
      }),
  ],
  sendStatusDownAlertEmail: [
    'status.down_alert',
    () =>
      email.sendStatusDownAlertEmail({
        to,
        name: 'Checkout API health',
        monitorName: 'Checkout API health',
        posted: false,
        hidden: false,
        neverUp: false,
        startedAt: null,
        postAt: null,
        postedAt: null,
        rootCause: null,
        statusPageShows: 'operational',
        ifPosted: null,
        incidentUrl: null,
        workspaceName: w,
      }),
  ],
  sendStatusCertExpiringEmail: [
    'status.down_alert',
    () =>
      email.sendStatusCertExpiringEmail({
        to,
        name: 'Checkout API health',
        expiresAt: '2026-12-15T12:00:00Z',
        daysLeft: 14,
        monitorUrl: null,
        workspaceName: w,
      }),
  ],
  sendSendingDomainAttentionEmail: [
    'notices.sending_domain_attention',
    () => email.sendSendingDomainAttentionEmail({ to, domain: 'acme.test', workspaceName: w }),
  ],
  sendPlanLimitsEmail: [
    'notices.plan_limits',
    () =>
      email.sendPlanLimitsEmail({
        to,
        kind: 'start',
        workspaceName: w,
        deadline: 'Nov 25',
        deadlineHeading: 'Wed, Nov 25',
        rows: [],
        pausingFeatures: [],
        limitsUrl: null,
        planUrl: null,
      }),
  ],
  sendDomainAttentionEmail: [
    'notices.domain_attention',
    () =>
      email.sendDomainAttentionEmail({
        to,
        domain: 'acme.test',
        record: { name: '_quackback.acme.test', value: 'quackback-domain-verification=abc' },
        workspaceName: w,
      }),
  ],
  sendStatusChangeEmail: [
    'feedback.status_update',
    () =>
      email.sendStatusChangeEmail({
        to,
        postTitle: 'Dark mode',
        postUrl: 'https://acme.test/p/1',
        previousStatus: 'open',
        newStatus: 'planned',
        workspaceName: w,
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendNewCommentEmail: [
    'feedback.new_comment',
    () =>
      email.sendNewCommentEmail({
        to,
        postTitle: 'Dark mode',
        postUrl: 'https://acme.test/p/1',
        commenterName: 'Sam',
        commentPreview: 'Looks good',
        isTeamMember: false,
        workspaceName: w,
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendConversationClosedEmail: [
    'support.closing_message',
    () => email.sendConversationClosedEmail({ to, workspaceName: w, variant: 'closed' }),
  ],
  sendConversationAutoAckEmail: [
    'support.automatic_reply',
    () => email.sendConversationAutoAckEmail({ to, workspaceName: w }),
  ],
  sendPostMentionEmail: [
    'feedback.mention',
    () =>
      email.sendPostMentionEmail({
        to,
        mentionerName: 'Sam',
        postTitle: 'Dark mode',
        excerpt: '',
        postUrl: 'https://acme.test/p/1',
        workspaceName: w,
      }),
  ],
  sendModerationDecisionEmail: [
    'feedback.moderation_decision',
    () =>
      email.sendModerationDecisionEmail({
        to,
        item: 'post',
        decision: 'approved',
        postTitle: 'Dark mode',
        postUrl: 'https://acme.test/p/1',
        workspaceName: w,
      }),
  ],
  sendWorkflowNotificationEmail: [
    'support.workflow_notification',
    () =>
      email.sendWorkflowNotificationEmail({
        to,
        preferencesUrl: 'https://example.test/admin/settings/notifications',
        workflowName: 'Sam',
        message: 'See this',
        inboxUrl: 'https://acme.test/admin/inbox',
        workspaceName: w,
      }),
  ],
  sendNoteMentionEmail: [
    'support.note_mention',
    () =>
      email.sendNoteMentionEmail({
        to,
        authorName: 'Sam',
        preview: 'See this',
        conversationUrl: 'https://acme.test/admin/inbox',
        workspaceName: w,
      }),
  ],
  sendChangelogPublishedEmail: [
    'changelog.new_entry',
    () =>
      email.sendChangelogPublishedEmail({
        to,
        changelogTitle: 'May release',
        changelogUrl: 'https://acme.test/changelog',
        contentPreview: 'New things',
        workspaceName: w,
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendStatusIncidentPublishedEmail: [
    'status.incident_or_maintenance',
    () =>
      email.sendStatusIncidentPublishedEmail({
        to,
        workspaceName: w,
        incidentTitle: 'API errors',
        impact: 'minor',
        statusLabel: 'Investigating',
        body: 'Looking into it',
        affectedComponents: [],
        incidentUrl: 'https://acme.test/status/1',
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendStatusIncidentUpdateEmail: [
    'status.incident_or_maintenance',
    () =>
      email.sendStatusIncidentUpdateEmail({
        to,
        kind: 'resolved',
        workspaceName: w,
        incidentTitle: 'API errors',
        impact: 'minor',
        statusLabel: 'Resolved',
        body: 'Fixed',
        affectedComponents: [],
        incidentUrl: 'https://acme.test/status/1',
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendStatusMaintenanceScheduledEmail: [
    'status.incident_or_maintenance',
    () =>
      email.sendStatusMaintenanceScheduledEmail({
        to,
        workspaceName: w,
        maintenanceTitle: 'Database upgrade',
        body: 'Short window',
        startLabel: 'start',
        endLabel: 'end',
        affectedComponents: [],
        incidentUrl: 'https://acme.test/status/2',
        unsubscribeUrl: 'https://acme.test/u',
      }),
  ],
  sendCsatRequestEmail: [
    'support.rating_request',
    () =>
      email.sendCsatRequestEmail({
        to,
        promptText: 'How did we do?',
        ratingUrls,
        workspaceName: w,
      }),
  ],
}

/** Senders that serve more than one purpose: the caller names it. */
const callerNamed = new Set(['sendConversationMessageEmail', 'sendTicketEventEmail'])

describe('every send records its purpose', () => {
  it('has a case for each send*Email export', () => {
    const exported = Object.keys(email)
      .filter((k) => /^send\w*Email$/.test(k))
      .sort()
    const covered = [...Object.keys(singlePurpose), ...callerNamed, 'sendRawEmail'].sort()
    expect(covered).toEqual(exported)
  })

  for (const [name, [purpose, send]] of Object.entries(singlePurpose)) {
    it(`${name} records ${purpose}`, async () => {
      await send()
      expect(entries).toHaveLength(1)
      expect(entries[0].purpose).not.toBeNull()
      expect(entries[0].purpose).toBe(purpose)
    })
  }

  it('records the purpose the caller names on a conversation message', async () => {
    const base = {
      to,
      senderName: 'Priya',
      messagePreview: 'Hello',
      ctaUrl: 'https://acme.test/admin/inbox',
      workspaceName: w,
    }
    await email.sendConversationMessageEmail({
      ...base,
      direction: 'visitor_message',
      purpose: 'support.new_message',
    })
    // A messenger reply mailed to a visitor who is not on the page.
    await email.sendConversationMessageEmail({
      ...base,
      direction: 'agent_reply',
      channel: 'messenger',
      purpose: 'support.offline_reply',
    })
    // The human reply template, on a channel the customer writes from.
    await email.sendConversationMessageEmail({
      ...base,
      direction: 'agent_reply',
      channel: 'email',
      correspondence: true,
      purpose: 'support.team_reply',
    })
    expect(entries.map((e) => [e.emailType, e.purpose])).toEqual([
      ['ConversationMessageEmail', 'support.new_message'],
      ['ConversationMessageEmail', 'support.offline_reply'],
      ['ConversationReplyEmail', 'support.team_reply'],
    ])
  })

  it('records the purpose the caller names on a ticket email', async () => {
    const base = {
      to,
      ticketLabel: '#1',
      title: 'Broken',
      workspaceName: w,
      ctaUrl: 'https://acme.test/t/1',
    }
    await email.sendTicketEventEmail({ ...base, kind: 'created', purpose: 'tickets.received' })
    await email.sendTicketEventEmail({ ...base, kind: 'reply', purpose: 'support.team_reply' })
    await email.sendTicketEventEmail({ ...base, kind: 'reply', purpose: 'tickets.reply' })
    expect(entries.map((e) => e.purpose)).toEqual([
      'tickets.received',
      'support.team_reply',
      'tickets.reply',
    ])
  })

  it('records the purpose on a send refused for an anonymous address', async () => {
    await email.sendConversationClosedEmail({
      to: 'temp-abc@anon.quackback.io',
      workspaceName: w,
      variant: 'closed',
    })
    expect(entries).toEqual([
      expect.objectContaining({ status: 'skipped', purpose: 'support.closing_message' }),
    ])
  })

  it('records no purpose on a raw email', async () => {
    await email.sendRawEmail({
      from: { address: 'help@acme.test' } as never,
      to: 'person@example.test',
      subject: 'Hi',
      html: '<p>Hi</p>',
    })
    expect(entries).toHaveLength(1)
    expect(entries[0].purpose ?? null).toBeNull()
  })
})
