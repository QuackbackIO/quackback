/**
 * Billable vs exempt email classes for the workspace meter.
 *
 * The monthly cap covers broadcast mail: changelog and status-page
 * subscriber sends. Inbox, ticket, feedback status, comments, mentions,
 * and auth mail do not draw from it. Unclassified senders fail the
 * mail-class-coverage trip-wire.
 */
export const METERED_EMAIL_TYPES = [
  'ChangelogPublishedEmail',
  'StatusIncidentPublishedEmail',
  'StatusMaintenanceScheduledEmail',
  'StatusIncidentUpdateEmail',
] as const

export type MeteredEmailType = (typeof METERED_EMAIL_TYPES)[number]

export const EMAIL_BILLABLE: Record<string, boolean> = {
  ChangelogPublishedEmail: true,
  StatusIncidentPublishedEmail: true,
  StatusMaintenanceScheduledEmail: true,
  StatusIncidentUpdateEmail: true,

  ConversationMessageEmail: false,
  ConversationReplyEmail: false,
  ConversationClosedEmail: false,
  ConversationAutoAckEmail: false,
  CsatRequestEmail: false,
  TicketEventEmail: false,
  StatusChangeEmail: false,
  NewCommentEmail: false,
  PostMentionEmail: false,
  ModerationDecisionEmail: false,
  WorkflowNotificationEmail: false,
  NoteMentionEmail: false,
  OnboardingWelcomeEmail: false,
  OnboardingNudgeEmail: false,
  MessengerInstallEmail: false,

  MagicLinkEmail: false,
  PasswordResetEmail: false,
  RecoveryCodeUsedEmail: false,
  NewSignInEmail: false,
  SendingDomainAttentionEmail: false,
  StatusDownAlertEmail: false,
  StatusCertExpiringEmail: false,
  StatusSubscribeConfirmEmail: false,
  DomainAttentionEmail: false,
  PlanLimitsEmail: false,
  InvitationEmail: false,
  PortalInviteEmail: false,
  VerifyAddressEmail: false,
  SignupNotAllowedEmail: false,
  RawEmail: false,
}

export function isEmailBillable(emailType: string | undefined): boolean {
  if (!emailType) return false
  return EMAIL_BILLABLE[emailType] === true
}

/**
 * Mail that is never sent under a workspace's provider tenant.
 *
 * Reputation is isolated per workspace by sending its mail under a tenant of
 * its own, and the provider pauses a tenant whose bounces or complaints run
 * high. Everything a person needs to get into their account, or to be told
 * about its security, stays outside that: a paused workspace must still be able
 * to sign in and fix what got it paused. So sign-in links and codes, the
 * refusal sent in place of one, password reset, address verification,
 * invitations to join, and sign-in and recovery alerts send untenanted, as they
 * would with tenants off. Every other type sends under the tenant.
 *
 * Every type is listed in one place or the other: a new type is classified in
 * {@link EMAIL_BILLABLE} and here, and a test holds the two key sets equal. An
 * unknown type sends untenanted, which is how every send behaved before
 * tenants existed.
 */
export const EMAIL_TENANTED: Record<string, boolean> = {
  ChangelogPublishedEmail: true,
  StatusIncidentPublishedEmail: true,
  StatusMaintenanceScheduledEmail: true,
  StatusIncidentUpdateEmail: true,
  ConversationMessageEmail: true,
  ConversationReplyEmail: true,
  ConversationClosedEmail: true,
  ConversationAutoAckEmail: true,
  CsatRequestEmail: true,
  TicketEventEmail: true,
  StatusChangeEmail: true,
  NewCommentEmail: true,
  PostMentionEmail: true,
  ModerationDecisionEmail: true,
  WorkflowNotificationEmail: true,
  NoteMentionEmail: true,
  OnboardingWelcomeEmail: true,
  OnboardingNudgeEmail: true,
  MessengerInstallEmail: true,
  SendingDomainAttentionEmail: true,
  StatusDownAlertEmail: true,
  StatusCertExpiringEmail: true,
  StatusSubscribeConfirmEmail: true,
  DomainAttentionEmail: true,
  PlanLimitsEmail: true,
  RawEmail: true,

  MagicLinkEmail: false,
  SignupNotAllowedEmail: false,
  PasswordResetEmail: false,
  VerifyAddressEmail: false,
  InvitationEmail: false,
  PortalInviteEmail: false,
  RecoveryCodeUsedEmail: false,
  NewSignInEmail: false,
}

/** Whether mail of this type may be sent under the workspace's provider tenant. */
export function isTenantedEmailType(emailType: string | undefined): boolean {
  return EMAIL_TENANTED[emailType ?? 'RawEmail'] === true
}

/**
 * Whose name an email goes under when it leaves from the platform address.
 *
 * - `workspace`: the workspace's name. Mail a workspace's own customers and
 *   staff receive is about that workspace, whatever address carries it.
 * - `product`: the product's own name, on mail about the product itself
 *   (setting a workspace up, a sending domain that needs fixing).
 * - `person`: a teammate's name, passed by the caller, on a message they wrote.
 *
 * Every type is listed, and a test holds this key set equal to
 * {@link EMAIL_BILLABLE}'s, so a new type is given a voice on purpose. An
 * unknown type speaks for the workspace.
 */
export type EmailVoice = 'workspace' | 'product' | 'person'

export const EMAIL_VOICE: Record<string, EmailVoice> = {
  ConversationMessageEmail: 'person',
  ConversationReplyEmail: 'person',

  OnboardingWelcomeEmail: 'product',
  OnboardingNudgeEmail: 'product',
  SendingDomainAttentionEmail: 'product',
  DomainAttentionEmail: 'product',
  PlanLimitsEmail: 'product',

  ChangelogPublishedEmail: 'workspace',
  StatusIncidentPublishedEmail: 'workspace',
  StatusMaintenanceScheduledEmail: 'workspace',
  StatusIncidentUpdateEmail: 'workspace',
  StatusDownAlertEmail: 'workspace',
  StatusCertExpiringEmail: 'workspace',
  StatusSubscribeConfirmEmail: 'workspace',
  ConversationClosedEmail: 'workspace',
  ConversationAutoAckEmail: 'workspace',
  CsatRequestEmail: 'workspace',
  TicketEventEmail: 'workspace',
  StatusChangeEmail: 'workspace',
  NewCommentEmail: 'workspace',
  PostMentionEmail: 'workspace',
  ModerationDecisionEmail: 'workspace',
  WorkflowNotificationEmail: 'workspace',
  NoteMentionEmail: 'workspace',
  MessengerInstallEmail: 'workspace',
  MagicLinkEmail: 'workspace',
  PasswordResetEmail: 'workspace',
  RecoveryCodeUsedEmail: 'workspace',
  NewSignInEmail: 'workspace',
  InvitationEmail: 'workspace',
  PortalInviteEmail: 'workspace',
  VerifyAddressEmail: 'workspace',
  SignupNotAllowedEmail: 'workspace',
  RawEmail: 'workspace',
}

export function emailVoice(emailType: string | undefined): EmailVoice {
  return EMAIL_VOICE[emailType ?? 'RawEmail'] ?? 'workspace'
}
