/**
 * Email sending module for Quackback
 *
 * Sends through the Amazon SES v2 API, Nodemailer for SMTP, or the Resend API,
 * with React Email components. No build step required - React components are
 * rendered at runtime.
 *
 * Exactly one provider: SES (EMAIL_SES_ACCESS_KEY_ID + EMAIL_SES_SECRET_ACCESS_KEY),
 * SMTP (EMAIL_SMTP_HOST) or Resend (EMAIL_RESEND_API_KEY / RESEND_API_KEY), and
 * console logging (dev mode) when none is set. More than one is refused rather
 * than ranked; see ./provider for the rule and its one inbound exception.
 */

import { render } from '@react-email/components'
import nodemailer from 'nodemailer'
import type { Transporter } from 'nodemailer'
import { Resend } from 'resend'
import { createLogger } from '@quackback/logger'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from './i18n'
import { isSyntheticAnonEmail } from './anon'
import { fitReferences } from './message-id'
import { namedAddress } from './named-address'
import {
  applyDisplayName,
  parseAddress,
  plainAddress,
  sendViaSes,
  SesTenantPausedError,
} from './ses'
import { reportSesTenantPaused, resolveSesTenant } from './tenant-hooks'
import { sendViaResend } from './resend'
import { listUnsubscribeHeaders } from './list-unsubscribe'
import { currentEmailIdempotencyKey } from './idempotency'
import { TEMPLATE_TEST_EMAIL_TYPE, currentEmailScope, type RenderedEmail } from './preview'
import { EmailConfigError, resendApiKey, resolveEmailProvider } from './provider'
import type { EmailProvider } from './provider'
export {
  EmailConfigError,
  EmailProviderConflictError,
  assertEmailProviderConfigured,
} from './provider'
export type { EmailProvider } from './provider'
export { ResendEmailError } from './resend'
export { withEmailIdempotencyKey } from './idempotency'
import type { EmailAttachment } from './attachment'
export type { EmailAttachment } from './attachment'
export { MAX_EMAIL_ATTACHMENT_BYTES } from './attachment'
// Capability-bearing senders declare `to: SecureRecipient` so a contact address
// cannot be passed to one. See ./recipient for why the classes are shaped this
// way, and why the guarantee belongs here rather than at the call sites.
import type { ContactEmail, SecureRecipient } from './recipient'
export type { AccountEmail, SealedEmail, ContactEmail, SecureRecipient } from './recipient'
// Senders that may leave the platform's own address declare `from: SendingIdentity`
// for the same reason: on a shared provider account the From is a claim about
// which workspace is speaking, and the compiler is what checks it was earned.
import type { SendingIdentity } from './sender'
export type { SendingIdentity } from './sender'
import { MagicLinkEmail, MAGIC_LINK_MESSAGES } from './templates/magic-link'
import { SignupNotAllowedEmail, SIGNUP_NOT_ALLOWED_MESSAGES } from './templates/signup-not-allowed'
import { InvitationEmail, type InvitationEmailCopy } from './templates/invitation'
import { PortalInviteEmail, PORTAL_INVITE_MESSAGES } from './templates/portal-invite'
import { MessengerInstallEmail, MESSENGER_INSTALL_MESSAGES } from './templates/messenger-install'
import { OnboardingEmail, type OnboardingEmailContent } from './templates/onboarding-email'
import {
  StatusChangeEmail,
  statusChangeHeadline,
  type StatusChangeComment,
} from './templates/status-change'
import { NewCommentEmail, NEW_COMMENT_MESSAGES } from './templates/new-comment'
import type { EmailFileLink } from './templates/file-links'
import { ConversationMessageEmail } from './templates/conversation-message'
import { ConversationReplyEmail } from './templates/conversation-reply'
import {
  CONVERSATION_MESSAGES,
  conversationMessageCopy,
  conversationReplySubject,
} from './conversation-copy'
import { singleLineSubject } from './subject'
import { ConversationClosedEmail } from './templates/conversation-closed'
import { isEmailBillable } from './mail-class'
import {
  emailPurposeFor,
  getEmailPurpose,
  isEmailPurposeId,
  onUnreadableEmailSwitch,
  type ConversationMessagePurpose,
  type EmailPurposeId,
  type TicketEmailKind,
  type TicketEmailPurpose,
} from './purposes'
export {
  EMAIL_PURPOSES,
  EmailSwitchUnreadableError,
  TICKET_EMAIL_KINDS,
  emailPurposeDefaultOn,
  emailPurposeFor,
  getEmailPurpose,
  onUnreadableEmailSwitch,
  isEmailPurposeId,
  ticketEmailPurpose,
} from './purposes'
export type {
  ConversationMessagePurpose,
  EmailPurpose,
  EmailPurposeAudience,
  EmailPurposeId,
  EmailPurposeMode,
  EmailPurposeModule,
  TicketEmailAudience,
  TicketEmailKind,
  TicketEmailPurpose,
} from './purposes'
import { PostMentionEmail } from './templates/post-mention'
import {
  ModerationDecisionEmail,
  moderationDecisionHeadline,
  type ModerationDecision,
  type ModeratedItem,
} from './templates/moderation-decision'
export type { ModerationDecision, ModeratedItem } from './templates/moderation-decision'
import { NoteMentionEmail, MENTION_MESSAGES } from './templates/note-mention'
import { TicketEventEmail } from './templates/ticket-event'
import {
  ChangelogPublishedEmail,
  CHANGELOG_PUBLISHED_MESSAGES,
} from './templates/changelog-published'
import { PasswordResetEmail, PASSWORD_RESET_MESSAGES } from './templates/password-reset'
import { RecoveryCodeUsedEmail, SECURITY_EMAIL_MESSAGES } from './templates/recovery-code-used'
import {
  PlanLimitsEmail,
  planLimitsSubject,
  type PlanLimitsEmailProps,
} from './templates/plan-limits'
import {
  SendingDomainAttentionEmail,
  sendingDomainAttentionTitle,
  type SendingDomainAttentionProblem,
} from './templates/sending-domain-attention'
import { DomainAttentionEmail, domainAttentionTitle } from './templates/domain-attention'
import {
  StatusDownAlertEmail,
  statusDownAlertSubject,
  type StatusDownAlert,
} from './templates/status-down-alert'
import {
  StatusCertExpiringEmail,
  statusCertExpiringSubject,
  type StatusCertExpiring,
} from './templates/status-cert-expiring'
import { NewSignInEmail } from './templates/new-sign-in'
import {
  StatusIncidentPublishedEmail,
  STATUS_EMAIL_MESSAGES,
} from './templates/status-incident-published'
import type { IncidentImpact } from './templates/status-incident-published'
import { StatusMaintenanceScheduledEmail } from './templates/status-maintenance-scheduled'
import {
  StatusIncidentUpdateEmail,
  statusUpdateEmailSubject,
  type StatusUpdateEmailKind,
  type StatusUpdateImpact,
} from './templates/status-incident-update'
import { CsatRequestEmail } from './templates/csat-request'
import { VerifyAddressEmail, VERIFY_ADDRESS_MESSAGES } from './templates/verify-address'
import {
  StatusSubscribeConfirmEmail,
  STATUS_SUBSCRIBE_CONFIRM_MESSAGES,
  type StatusSubscribeConfirmScope,
} from './templates/status-subscribe-confirm'
export type { StatusSubscribeConfirmScope }
export { setEmailPoweredByResolver } from './powered-by'
export { setEmailBrandingResolver, type EmailBranding, type EmailPalette } from './branding'
export { setSesTenantHooks } from './tenant-hooks'
export type { SesTenantHooks, SesTenantSendContext } from './tenant-hooks'
export { SesTenantPausedError } from './ses'
export {
  setDefaultFromResolver,
  setDefaultFromShared,
  resetDefaultFromResolver,
} from './default-from'
import { createElement } from 'react'
import { EmailPoweredByProvider, resolveEmailPoweredBy } from './powered-by'
import { EmailBrandingProvider, resolveEmailBranding } from './branding'
import { defaultFromIsShared, resolvedDefaultFrom } from './default-from'
import { platformDisplayName, QUACKBACK_DISPLAY_NAME } from './platform-name'
export { platformDisplayName, QUACKBACK_DISPLAY_NAME } from './platform-name'

/**
 * Get environment variable at runtime.
 * Reading process.env[key] in a function prevents Vite from inlining the value.
 */
function getEnv(key: string): string | undefined {
  return process.env[key]
}

export function getEmailFrom(): string {
  const from = resolvedDefaultFrom() ?? getEnv('EMAIL_FROM')
  if (!from) {
    throw new EmailConfigError('EMAIL_FROM environment variable is required for sending emails')
  }
  return from
}

/**
 * Whether a default From is this install's own `EMAIL_FROM` with a display name
 * the operator gave it. Never true of a platform's shared address, whose name
 * names the platform rather than anyone the mail is about.
 */
function isOperatorNamed(defaultFrom: string): boolean {
  return !defaultFromIsShared() && typeof parseAddress(defaultFrom) !== 'string'
}

/**
 * The From a workspace's own mail carries when it leaves from the platform
 * address, as an inbox shows it, or null when no address is configured. The
 * decision the send point makes, for a settings page that says where email
 * comes from.
 */
export function platformFromPreview(workspaceName: string | null | undefined): string | null {
  let from: string
  try {
    from = getEmailFrom()
  } catch {
    return null
  }
  const written = plainAddress(from)
  const address = typeof written === 'string' ? written : written.address
  const name =
    platformDisplayName('RawEmail', workspaceName, { operatorNamed: isOperatorNamed(from) }) ??
    (typeof written === 'string' ? '' : written.name)
  return namedAddress(name, address)
}

/**
 * The Resend key. It sends when Resend is the outbound provider, and it always
 * fetches inbound bodies for the metadata-only Resend webhook below.
 */
function getResendApiKey(): string | undefined {
  // Support both EMAIL_RESEND_API_KEY and RESEND_API_KEY
  return resendApiKey(process.env)
}

// Lazy-initialized transports
let smtpTransporter: Transporter | null = null
let resendClient: { key: string | undefined; client: Resend } | null = null

/**
 * Why a send did not happen. Present only when `sent` is false. Both cases are
 * the system declining on purpose, so neither is a failure a caller should
 * report as one; a send that was attempted and went wrong throws instead.
 */
export type EmailNotSentReason =
  /** No provider is configured at all. The message was logged as a dev preview,
   *  which is the normal development case and not a failure. */
  | 'no_provider'
  /** The recipient was the synthetic anonymous placeholder address, which is
   *  never deliverable. Refusing it is the guard doing its job. */
  | 'anon_recipient'
  /** The workspace turned this email off (its purpose's switch). */
  | 'workspace_off'
  /** Rendered for a preview (./preview), which never sends. */
  | 'preview'

export type EmailResult = {
  sent: boolean
  /** Why nothing was sent, when nothing was. See {@link EmailNotSentReason}. */
  reason?: EmailNotSentReason
  /**
   * Who owns the outbound `Message-ID` for this send, in three states.
   *
   * - **absent** — we set it, so the caller's own minted id is what went on the
   *   wire and is what a reply will quote. SMTP.
   * - **a string** — the transport generated the id and told us which one, in
   *   whatever form the transport reports it. Store THIS, not the minted one:
   *   the minted one was never sent. It is not necessarily the literal token a
   *   reply quotes back — SES reports its ids without the host its header
   *   carries — so a caller comparing a quoted id to a stored one goes through
   *   the store's resolver rather than comparing strings itself.
   * - **null** — the transport generated the id and did not tell us which one.
   *   There is nothing to store, and no reply can be matched back by
   *   `Message-ID`. Callers must not fall back to their minted id here; it would
   *   record an id that exists nowhere and can only ever produce a miss.
   *   Resend: its send response names only its own email id.
   */
  messageId?: string | null
}

export function isEmailConfigured(): boolean {
  return getProvider() !== 'console'
}

/** Which outbound provider is active — for read-only admin status surfaces. */
export function getEmailProvider(): EmailProvider {
  return getProvider()
}

/**
 * The provider, per process.
 *
 * Whole-process and nothing else: SES verifies a sending identity from a DNS
 * record its owner publishes rather than from a zone we host, so a workspace
 * sending as its own branded domain uses the same provider as everything else
 * and there is no identity this has to route around. Throws
 * `EmailProviderConflictError` when more than one provider is configured; boot
 * refuses that environment, so a send only meets it when nothing booted.
 */
function getProvider(): EmailProvider {
  return resolveEmailProvider(process.env)
}

// Recipient addresses (PII) are never logged here — log provider + ids only.
const log = createLogger({ base: { service_name: 'quackback-email' } }).child({
  component: 'email',
})

function getSmtpTransporter(): Transporter {
  if (!smtpTransporter) {
    const host = getEnv('EMAIL_SMTP_HOST')
    const port = parseInt(getEnv('EMAIL_SMTP_PORT') || '587', 10)
    const secure = getEnv('EMAIL_SMTP_SECURE') === 'true'
    log.info({ host, port, secure }, 'initializing smtp transporter')
    // Concurrent inbox alerts share one bounded set of connections. The pool
    // keeps its own requeue: it only moves a message to another connection
    // when a reused one closed before a byte of the message was sent, so it
    // cannot send twice, and no caller retries that failure.
    smtpTransporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 5,
      idleTimeout: 5_000,
      host,
      port,
      secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      // The relay may already have delivered the message while we wait for
      // its final 250 reply. A short timeout here makes the job send it again.
      // Allow a minute of inactivity while keeping connection setup bounded.
      socketTimeout: 60_000,
      auth:
        getEnv('EMAIL_SMTP_USER') || getEnv('EMAIL_SMTP_PASS')
          ? {
              user: getEnv('EMAIL_SMTP_USER') || '',
              pass: getEnv('EMAIL_SMTP_PASS') || '',
            }
          : undefined,
    })
  }
  return smtpTransporter
}

/** The Resend client, for sending and for the inbound body fetch below. */
function getResendClient(): Resend {
  const key = getResendApiKey()
  if (!resendClient || resendClient.key !== key) {
    log.info('initializing resend client')
    resendClient = { key, client: new Resend(key) }
  }
  return resendClient.client
}

/** Wrap a bare Message-ID in angle brackets for a header value (idempotent). */
function angleId(id: string): string {
  const bare = id.trim().replace(/^<|>$/g, '')
  return `<${bare}>`
}

/** RFC 5322 threading headers (Message-ID / In-Reply-To / References). */
interface ThreadingOptions {
  messageId?: string
  inReplyTo?: string
  references?: string[]
  extraHeaders?: Record<string, string>
}

export interface EmailLogSinkEntry {
  direction: 'outbound'
  emailType: string
  provider: string
  to: string
  subject: string
  status: 'sent' | 'failed' | 'skipped'
  messageId?: string | null
  providerMessageId?: string | null
  error?: string
  billable: boolean
  conversationId?: string | null
  ticketId?: string | null
  postId?: string | null
  /** Why it was sent (./purposes). Null for a raw email, which has no template. */
  purpose?: EmailPurposeId | null
}

export type EmailLogSink = (entry: EmailLogSinkEntry) => void | Promise<void>

let emailLogSink: EmailLogSink | null = null

/** Registered by apps/web. The sink must never throw; dispatch swallows sink errors. */
export function setEmailLogSink(sink: EmailLogSink | null): void {
  emailLogSink = sink
}

/**
 * Whether the workspace sends email for a purpose: its switch, read again at
 * delivery so a send queued before the workspace turned it off does not go
 * out. Registered by apps/web; with none installed everything is on.
 */
export type EmailPurposeGate = (purpose: EmailPurposeId) => Promise<boolean>

let emailPurposeGate: EmailPurposeGate | null = null

/** Registered by apps/web. */
export function setEmailPurposeGate(gate: EmailPurposeGate | null): void {
  emailPurposeGate = gate
}

/**
 * Whether a send for this purpose is off. Only a switchable purpose asks the
 * gate: a locked one (sign-in, a reply a person wrote), a raw email and an id
 * this version does not know (a job queued by another) never do. When the gate
 * fails, the purpose's default decides, and a subscriber broadcast throws a
 * retryable error so its job waits for the switch instead of guessing.
 */
async function purposeSwitchedOff(purpose: EmailPurposeId | null | undefined): Promise<boolean> {
  if (!purpose || !emailPurposeGate) return false
  if (!isEmailPurposeId(purpose) || getEmailPurpose(purpose).mode !== 'switch') return false
  try {
    return !(await emailPurposeGate(purpose))
  } catch (err) {
    log.warn({ err, purpose }, 'email switch check failed; using its default')
    return !onUnreadableEmailSwitch(purpose, err)
  }
}

/** What every ledger row of one send carries, whatever became of it. */
function ledgerFields(options: {
  conversationId?: string | null
  ticketId?: string | null
  postId?: string | null
  purpose?: EmailPurposeId | null
}): Pick<EmailLogSinkEntry, 'conversationId' | 'ticketId' | 'postId' | 'purpose'> {
  return {
    conversationId: options.conversationId,
    ticketId: options.ticketId,
    postId: options.postId,
    purpose: options.purpose ?? null,
  }
}

function recordOutboundLog(entry: EmailLogSinkEntry): void {
  if (!emailLogSink) return
  // A test send is logged as a test, never billable and with no purpose, so it
  // never counts as the email it tests. A preview never reaches here.
  if (currentEmailScope()?.mode === 'test') {
    entry = { ...entry, emailType: TEMPLATE_TEST_EMAIL_TYPE, billable: false, purpose: null }
  }
  try {
    void Promise.resolve(emailLogSink(entry)).catch(() => undefined)
  } catch {
    // A ledger failure must never block a send.
  }
}

function buildThreadingHeaders(options: ThreadingOptions): Record<string, string> {
  const headers: Record<string, string> = { ...(options.extraHeaders ?? {}) }
  if (options.messageId) headers['Message-ID'] = angleId(options.messageId)
  if (options.inReplyTo) headers['In-Reply-To'] = angleId(options.inReplyTo)
  if (options.references && options.references.length > 0) {
    const references = fitReferences(options.references.map(angleId).join(' '))
    if (references) headers['References'] = references
  }
  return headers
}

/**
 * Fetch a received (inbound) email's content by its provider email id.
 * The `email.received` webhook is metadata-only (no text/html body) —
 * callers use this to pull the body before parsing (#320). Returns null when
 * no inbound API key is configured or the email cannot be found; throws on
 * other errors so the webhook route can 500 and let the provider redeliver.
 *
 * Reads the Resend key whichever provider sends, so an install that sends
 * through SES or SMTP can still receive through Resend.
 */
export async function getReceivedEmail(
  emailId: string
): Promise<{ text: string | null; html: string | null } | null> {
  if (!getResendApiKey()) return null
  const { data, error } = await getResendClient().emails.receiving.get(emailId)
  if (error) {
    log.warn({ emailId, error: error.name }, 'received-email fetch failed')
    if (error.name === 'not_found') return null
    throw new Error(`received-email fetch failed: ${error.name}`)
  }
  return { text: data?.text ?? null, html: data?.html ?? null }
}

/**
 * The single low-level send: provider selection (SES, SMTP, Resend or console), the
 * anon-address guard, and RFC 5322 threading. Takes EITHER a
 * prerendered `html` body or a `react` element (the branded senders pass
 * `react`; the raw sender passes `html`). Falls back to console when
 * unconfigured.
 *
 * Every send goes through here, including the console preview, so no caller has
 * to know which provider is active.
 */
async function dispatch(
  options: {
    /** Omit to use the workspace EMAIL_FROM; the raw sender passes its own. */
    from?: SendingIdentity
    to: string
    subject: string
    html?: string
    react?: React.ReactElement
    text?: string
    replyTo?: string
    /** Template name, for the dev preview line. */
    emailType?: string
    /** Extra identifying fields for the dev preview line (links, codes). */
    preview?: Record<string, unknown>
    /** Display name wrapped around `from` (or EMAIL_FROM) as RFC 5322. */
    fromDisplayName?: string
    /** The workspace the mail is about. Names a platform-address send that has
     *  no `fromDisplayName` of its own; see ./platform-name. */
    workspaceName?: string
    conversationId?: string | null
    ticketId?: string | null
    postId?: string | null
    /** Why it was sent, for the ledger. Absent on a raw email. */
    purpose?: EmailPurposeId | null
    /** Real files to carry as MIME attachments, on every rung. */
    attachments?: EmailAttachment[]
  } & ThreadingOptions
): Promise<EmailResult> {
  // One line, whatever the template built: a provider may reject a subject with
  // a line break outright. Rebound so every rung and ledger row sees the same.
  options = { ...options, subject: singleLineSubject(options.subject) }

  // A preview stops here, rendered, before the guards, the switch and any
  // provider: nothing is sent and nothing is logged. A test send goes to the
  // scope's address instead of the one the sender was given.
  const emailScope = currentEmailScope()
  if (emailScope?.mode === 'preview') {
    emailScope.rendered = await renderForScope(options)
    return { sent: false, reason: 'preview' }
  }
  if (emailScope?.mode === 'test') options = { ...options, to: emailScope.to }

  const threadingHeaders = buildThreadingHeaders(options)

  // Defense in depth: the synthetic anonymous placeholder domain
  // (temp-<id>@anon.quackback.io) is never deliverable. Callers sanitize via
  // realEmail(), but if one slips through, drop it here rather than bounce.
  if (isSyntheticAnonEmail(options.to)) {
    log.warn('refusing to send to synthetic anonymous address')
    recordOutboundLog({
      direction: 'outbound',
      emailType: options.emailType ?? 'RawEmail',
      provider: getProvider(),
      to: options.to,
      subject: options.subject,
      status: 'skipped',
      billable: false,
      ...ledgerFields(options),
    })
    return { sent: false, reason: 'anon_recipient' }
  }

  // The workspace's switch for this email, read again at delivery. A test of
  // an email that is off still goes: the person asked to see it.
  if (!emailScope && (await purposeSwitchedOff(options.purpose))) {
    log.info({ purpose: options.purpose }, 'email off for this workspace; not sent')
    recordOutboundLog({
      direction: 'outbound',
      emailType: options.emailType ?? 'RawEmail',
      provider: getProvider(),
      to: options.to,
      subject: options.subject,
      status: 'skipped',
      error: 'workspace_off',
      billable: false,
      ...ledgerFields(options),
    })
    return { sent: false, reason: 'workspace_off' }
  }

  const provider = getProvider()

  // Console provider never sends. Handled before `from` is resolved because
  // getEmailFrom() throws when EMAIL_FROM is unset, which is the normal dev
  // case and must not stop a preview from being logged.
  const emailType = options.emailType ?? 'RawEmail'
  const billable = isEmailBillable(emailType)

  if (provider === 'console') {
    // Said out loud, once per dropped message. The other rungs announce
    // themselves when they initialize; this one delivers nothing and its
    // preview sits at `debug`, so a production deploy that dropped every
    // notification used to emit no line at all while callers read `sent: false`
    // as routine. Kept apart from the preview line because that one carries the
    // recipient, and an address does not belong at a level anyone ships.
    log.warn(
      { provider: 'console', email_type: emailType },
      'no email provider configured: message logged as a preview and not delivered'
    )
    log.debug(
      {
        email_type: emailType,
        to: options.to,
        ...options.preview,
        // Filenames only — never the bytes, and this is the one rung where
        // nothing is ever actually carried anywhere.
        ...(options.attachments && options.attachments.length > 0
          ? { attachments: options.attachments.map((a) => a.filename) }
          : {}),
      },
      '[dev] email preview (console provider)'
    )
    recordOutboundLog({
      direction: 'outbound',
      emailType,
      provider: 'console',
      to: options.to,
      subject: options.subject,
      status: 'skipped',
      billable: false,
      ...ledgerFields(options),
    })
    return { sent: false, reason: 'no_provider' }
  }

  const from = fromHeader(options, emailType)
  const html = options.html ?? (options.react ? await render(options.react) : undefined)
  const text =
    options.text ?? (options.react ? await render(options.react, { plainText: true }) : undefined)
  if (emailScope?.mode === 'test') {
    emailScope.rendered = {
      subject: options.subject,
      html: html ?? '',
      text: text ?? '',
      from,
      emailType,
      purpose: options.purpose ?? null,
    }
  }

  if (provider === 'ses') {
    // Message-ID is platform-controlled: the transport drops ours on the way
    // out and reports back the one SES assigned. In-Reply-To and References are
    // allowed and pass through, which is what keeps the recipient's mail client
    // threading. What is lost is our ability to CHOOSE the id; the Message-ID
    // route home survives because the caller records the assigned one instead
    // of the minted one.
    //
    // The tenant is asked for here and nowhere else: only this provider has
    // them, and auth mail never reaches the app's resolver (see tenant-hooks).
    const tenantName = await resolveSesTenant({ emailType, from })
    const result = await sendViaSes({
      from,
      ...(tenantName ? { tenantName } : {}),
      to: options.to,
      subject: options.subject,
      ...(html !== undefined ? { html } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      ...(Object.keys(threadingHeaders).length > 0 ? { headers: threadingHeaders } : {}),
      ...(options.attachments && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
    }).catch(async (error: unknown) => {
      if (error instanceof SesTenantPausedError) {
        await reportSesTenantPaused(error.tenantName, error.detail)
      }
      throw error
    })
    // The id as the provider reported it, which is what its delivery events and
    // the threading map both name the message by. A raw inbound header quotes
    // the same id at a host, so a search across the two has to expect the pair.
    log.info({ provider: 'ses', message_id: result.messageId }, 'email sent')
    recordOutboundLog({
      direction: 'outbound',
      emailType,
      provider: 'ses',
      to: options.to,
      subject: options.subject,
      status: 'sent',
      messageId: result.messageId,
      providerMessageId: result.messageId,
      billable,
      ...ledgerFields(options),
    })
    return { sent: true, messageId: result.messageId }
  }

  if (provider === 'resend') {
    // Resend assigns the wire Message-ID and the send response names only its
    // own email id, so the result reports the id as the transport's and
    // undisclosed (null): nothing records the minted id as one a reply could
    // quote. The plus-addressed Reply-To carries the reply home, and
    // In-Reply-To and References keep the recipient's client threading.
    const idempotencyKey = currentEmailIdempotencyKey()
    try {
      const result = await sendViaResend(
        {
          from,
          to: options.to,
          subject: options.subject,
          ...(html !== undefined ? { html } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
          ...(Object.keys(threadingHeaders).length > 0 ? { headers: threadingHeaders } : {}),
          ...(options.attachments && options.attachments.length > 0
            ? { attachments: options.attachments }
            : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        getResendClient()
      )
      log.info({ provider: 'resend', provider_message_id: result.id }, 'email sent')
      recordOutboundLog({
        direction: 'outbound',
        emailType,
        provider: 'resend',
        to: options.to,
        subject: options.subject,
        status: 'sent',
        messageId: null,
        providerMessageId: result.id,
        billable,
        ...ledgerFields(options),
      })
    } catch (error) {
      log.error({ err: error, provider: 'resend' }, 'email send failed')
      recordOutboundLog({
        direction: 'outbound',
        emailType,
        provider: 'resend',
        to: options.to,
        subject: options.subject,
        status: 'failed',
        error: error instanceof Error ? error.message : 'send failed',
        billable,
        ...ledgerFields(options),
      })
      throw error
    }
    return { sent: true, messageId: null }
  }

  // SMTP is the last rung: console, SES and Resend all returned above.
  try {
    const result = await getSmtpTransporter().sendMail({
      // The name unencoded: the mail library encodes it itself, and an encoded
      // word handed to it inside a string ends up quoted and shown raw.
      from: plainAddress(from),
      to: options.to,
      subject: options.subject,
      html,
      text,
      replyTo: options.replyTo,
      messageId: threadingHeaders['Message-ID'],
      inReplyTo: threadingHeaders['In-Reply-To'],
      references: threadingHeaders['References'],
      headers: options.extraHeaders,
      attachments: options.attachments?.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content: Buffer.from(attachment.content),
      })),
    })
    log.info({ provider: 'smtp', message_id: result.messageId }, 'email sent')
    recordOutboundLog({
      direction: 'outbound',
      emailType,
      provider: 'smtp',
      to: options.to,
      subject: options.subject,
      status: 'sent',
      messageId: result.messageId,
      providerMessageId: result.messageId,
      billable,
      ...ledgerFields(options),
    })
  } catch (error) {
    // The pool discards a failed connection. Replacing the whole pool on
    // timeout would bypass the limit while existing sends are still queued.
    log.error({ err: error, provider: 'smtp' }, 'email send failed')
    recordOutboundLog({
      direction: 'outbound',
      emailType,
      provider: 'smtp',
      to: options.to,
      subject: options.subject,
      status: 'failed',
      error: error instanceof Error ? error.message : 'send failed',
      billable,
      ...ledgerFields(options),
    })
    throw error
  }
  return { sent: true }
}

/** The From header a send goes out with: its address under the right name. */
function fromHeader(
  options: { from?: SendingIdentity; fromDisplayName?: string; workspaceName?: string },
  emailType: string
): string {
  const resolvedFrom = options.from ?? getEmailFrom()
  // On the platform address the registry's display name names the platform, so
  // the name is decided here for every sender rather than trusted to each one.
  // An install's own EMAIL_FROM (no registry From) keeps a name it already has.
  const operatorNamed = !options.from && isOperatorNamed(resolvedFrom)
  const displayName = options.from
    ? options.fromDisplayName
    : platformDisplayName(emailType, options.workspaceName, {
        operatorNamed,
        callerName: options.fromDisplayName,
      })
  return displayName ? applyDisplayName(resolvedFrom, displayName) : resolvedFrom
}

/** A send as a preview shows it: rendered, with the From a real send would use. */
async function renderForScope(options: {
  subject: string
  html?: string
  react?: React.ReactElement
  text?: string
  emailType?: string
  purpose?: EmailPurposeId | null
  from?: SendingIdentity
  fromDisplayName?: string
  workspaceName?: string
}): Promise<RenderedEmail> {
  const emailType = options.emailType ?? 'RawEmail'
  let from: string | null
  try {
    from = fromHeader(options, emailType)
  } catch {
    // No From configured (the normal development case): the preview still shows.
    from = null
  }
  const html = options.html ?? (options.react ? await render(options.react) : '')
  const text =
    options.text ?? (options.react ? await render(options.react, { plainText: true }) : '')
  return { subject: options.subject, html, text, from, emailType, purpose: options.purpose ?? null }
}

/**
 * Send a branded email (rendered React template) from the workspace identity
 * (`EMAIL_FROM`). The transactional notifier — invites, notifications, alerts.
 */
async function sendEmail(
  options: {
    to: string
    subject: string
    react: React.ReactElement
    /** Conversation-specific reply address (e.g. plus-addressed inbound). */
    replyTo?: string
    /** Override the workspace EMAIL_FROM (a sending address the guard permitted). */
    from?: SendingIdentity
    /** Template name, for the dev preview line. */
    emailType?: string
    /** Extra identifying fields for the dev preview line (links, codes). */
    preview?: Record<string, unknown>
    fromDisplayName?: string
    /** Names a platform-address send; see ./platform-name. */
    workspaceName?: string
    conversationId?: string | null
    ticketId?: string | null
    postId?: string | null
    attachments?: EmailAttachment[]
    /** Why it was sent. Required where one template serves several purposes;
     *  otherwise it follows from `emailType`. */
    purpose?: EmailPurposeId
  } & ThreadingOptions
): Promise<EmailResult> {
  const [showPoweredBy, branding] = await Promise.all([
    resolveEmailPoweredBy(),
    resolveEmailBranding(),
  ])
  return dispatch({
    ...options,
    purpose: options.purpose ?? purposeOfTemplate(options.emailType),
    react: createElement(EmailBrandingProvider, {
      value: branding,
      children: createElement(EmailPoweredByProvider, {
        value: showPoweredBy,
        children: options.react,
      }),
    }),
  })
}

/**
 * The purpose a single-purpose template is sent for. A template the registry
 * cannot place on its own logs and records none: the coverage test keeps that
 * from shipping, and a ledger column is never a reason to drop a send.
 */
function purposeOfTemplate(emailType: string | undefined): EmailPurposeId | null {
  try {
    return emailPurposeFor({ emailType: emailType ?? 'RawEmail' })
  } catch (err) {
    // Loud under test, so a template nobody placed fails its suite; quiet in
    // production, where the email still goes out.
    if (process.env.NODE_ENV === 'test') throw err
    log.error({ err, email_type: emailType }, 'email sent without a purpose')
    return null
  }
}

/** A prerendered, custom-From email (no template). */
export interface RawEmailOptions extends ThreadingOptions {
  /** Sender identity — e.g. a verified support sending address, not EMAIL_FROM. */
  from: SendingIdentity
  to: string
  subject: string
  html: string
  text?: string
  replyTo?: string
  attachments?: EmailAttachment[]
}

/**
 * Send a plain, prerendered email from an explicit sender address — the seam the
 * conversation email channel uses to reply as the inbox identity
 * (`channel_accounts.address`), rather than the branded `EMAIL_FROM` notifier.
 * Same provider selection, anon guard, and threading as the branded path.
 */
export async function sendRawEmail(options: RawEmailOptions): Promise<EmailResult> {
  return dispatch(options)
}

// ============================================================================
// Invitation Email
// ============================================================================

export type { InvitationEmailCopy }

interface SendInvitationParams {
  to: SecureRecipient
  invitedByName: string
  inviteeName?: string
  workspaceName: string
  inviteLink: string
  logoUrl?: string
  /** The invitation in the team's language, subject included. English without it. */
  copy?: InvitationEmailCopy & { subject: string }
}

export async function sendInvitationEmail(params: SendInvitationParams): Promise<EmailResult> {
  const { to, invitedByName, inviteeName, workspaceName, inviteLink, logoUrl, copy } = params

  return sendEmail({
    to,
    subject: copy?.subject ?? `${invitedByName} invited you to ${workspaceName}`,
    react: InvitationEmail({
      invitedByName,
      inviteeName,
      organizationName: workspaceName,
      inviteLink,
      logoUrl,
      copy,
    }),
    emailType: 'InvitationEmail',
    workspaceName,
    preview: { inviteLink },
  })
}

// ============================================================================
// Portal Invite Email
// ============================================================================

interface SendPortalInviteParams {
  to: SecureRecipient
  workspaceName: string
  inviteLink: string
  logoUrl?: string
  personalMessage?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendPortalInviteEmail(params: SendPortalInviteParams): Promise<EmailResult> {
  const { to, workspaceName, inviteLink, logoUrl, personalMessage, i18n = ENGLISH_EMAIL } = params

  return sendEmail({
    to,
    subject: i18n.t(PORTAL_INVITE_MESSAGES.subject, { workspace: workspaceName }),
    react: PortalInviteEmail({ workspaceName, inviteLink, logoUrl, personalMessage, i18n }),
    emailType: 'PortalInviteEmail',
    workspaceName,
    preview: { inviteLink },
  })
}

// ============================================================================
// Going live: install instructions and the onboarding welcome / nudge
// ============================================================================

export async function sendMessengerInstallEmail(params: {
  to: string
  senderName: string
  workspaceName: string
  snippet: string
  logoUrl?: string
  i18n?: EmailLocale
}): Promise<EmailResult> {
  const { to, senderName, workspaceName, snippet, logoUrl, i18n = ENGLISH_EMAIL } = params
  return sendEmail({
    to,
    subject: i18n.t(MESSENGER_INSTALL_MESSAGES.subject, { workspace: workspaceName }),
    react: MessengerInstallEmail({ senderName, workspaceName, snippet, logoUrl, i18n }),
    emailType: 'MessengerInstallEmail',
    workspaceName,
    preview: { workspaceName },
  })
}

export type { OnboardingEmailContent }

interface SendOnboardingEmailParams extends OnboardingEmailContent {
  to: string
  subject: string
  workspaceName: string
  unsubscribeUrl: string
  logoUrl?: string
}

function sendOnboardingEmail(
  params: SendOnboardingEmailParams,
  emailType: 'OnboardingWelcomeEmail' | 'OnboardingNudgeEmail'
): Promise<EmailResult> {
  const { to, subject, ...content } = params
  return sendEmail({
    to,
    subject,
    react: OnboardingEmail(content),
    extraHeaders: listUnsubscribeHeaders(params.unsubscribeUrl),
    emailType,
    preview: { cta: params.cta.url, lang: params.lang },
  })
}

/** The one "workspace is ready" email, sent when a new workspace's owner first lands. */
export async function sendOnboardingWelcomeEmail(
  params: SendOnboardingEmailParams
): Promise<EmailResult> {
  return sendOnboardingEmail(params, 'OnboardingWelcomeEmail')
}

/** The day-two nudge, sent at most once while no customer has acted yet. */
export async function sendOnboardingNudgeEmail(
  params: SendOnboardingEmailParams
): Promise<EmailResult> {
  return sendOnboardingEmail(params, 'OnboardingNudgeEmail')
}

// ============================================================================
// Sign-in Email (magic link + 6-digit code combined)
// ============================================================================

interface SendMagicLinkParams {
  to: SecureRecipient
  signInUrl: string
  code: string
  logoUrl?: string
  /** The workspace being signed in to, named in the subject beside the code. */
  workspaceName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** The code first, so the inbox list alone is enough to sign in. */
export function magicLinkSubject(
  code: string,
  workspaceName?: string,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  const name = workspaceName?.trim()
  return name
    ? i18n.t(MAGIC_LINK_MESSAGES.subjectNamed, { code, workspace: name })
    : i18n.t(MAGIC_LINK_MESSAGES.subject, { code })
}

export async function sendMagicLinkEmail(params: SendMagicLinkParams): Promise<EmailResult> {
  const { to, signInUrl, code, logoUrl, workspaceName, i18n = ENGLISH_EMAIL } = params

  log.debug('sending sign-in email')
  return sendEmail({
    to,
    subject: magicLinkSubject(code, workspaceName, i18n),
    react: MagicLinkEmail({ signInUrl, code, logoUrl, workspaceName, i18n }),
    emailType: 'MagicLinkEmail',
    workspaceName,
    preview: { signInUrl, code },
  })
}

// ============================================================================
// Sign-in refused (no account, and the workspace is not accepting new ones)
// ============================================================================

interface SendSignupNotAllowedParams {
  /**
   * `ContactEmail`, not a `SecureRecipient`. The address was typed by whoever
   * filled in the form, so nobody has proven they own it — and this message is
   * deliberately the one kind that may go to such an address, because it grants
   * nothing. No link, no code, no account.
   */
  to: ContactEmail
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * Sent instead of a sign-in link when the workspace refuses to open an account
 * for the address. The HTTP response is identical either way, so this is the
 * only place the reason is stated, and it reaches only the address it is about.
 */
export async function sendSignupNotAllowedEmail(
  params: SendSignupNotAllowedParams
): Promise<EmailResult> {
  const { to, workspaceName, logoUrl, i18n = ENGLISH_EMAIL } = params

  log.debug('sending sign-in refusal email')
  return sendEmail({
    to,
    subject: i18n.t(SIGNUP_NOT_ALLOWED_MESSAGES.subject, {
      workspace: workspaceName?.trim() || QUACKBACK_DISPLAY_NAME,
    }),
    react: SignupNotAllowedEmail({ workspaceName, logoUrl, i18n }),
    emailType: 'SignupNotAllowedEmail',
    workspaceName,
  })
}

// ============================================================================
// Password Reset Email
// ============================================================================

interface SendPasswordResetParams {
  to: SecureRecipient
  resetLink: string
  logoUrl?: string
  /** The workspace the account belongs to; names the platform From. */
  workspaceName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendPasswordResetEmail(
  params: SendPasswordResetParams
): Promise<EmailResult> {
  const { to, resetLink, logoUrl, workspaceName, i18n = ENGLISH_EMAIL } = params

  log.debug('sending password reset email')
  return sendEmail({
    to,
    subject: i18n.t(PASSWORD_RESET_MESSAGES.subjectNamed, {
      workspace: workspaceName?.trim() || QUACKBACK_DISPLAY_NAME,
    }),
    react: PasswordResetEmail({ resetLink, logoUrl, workspaceName, i18n }),
    emailType: 'PasswordResetEmail',
    workspaceName,
    preview: { resetLink },
  })
}

// ============================================================================
// Recovery code used (security alert)
// ============================================================================

interface SendRecoveryCodeUsedParams {
  to: SecureRecipient
  workspaceName?: string
  ipAddress?: string | null
  userAgent?: string | null
  occurredAt: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * Security alert sent after a recovery code is consumed. The recipient
 * is the user whose code was used — this is their canary against an
 * attacker who managed to obtain a code.
 */
export async function sendRecoveryCodeUsedEmail(
  params: SendRecoveryCodeUsedParams
): Promise<EmailResult> {
  const {
    to,
    workspaceName,
    ipAddress,
    userAgent,
    occurredAt,
    logoUrl,
    i18n = ENGLISH_EMAIL,
  } = params

  log.debug('sending recovery-code-used alert')
  return sendEmail({
    to,
    subject: i18n.t(SECURITY_EMAIL_MESSAGES.recoveryEmailSubject),
    react: RecoveryCodeUsedEmail({
      workspaceName,
      ipAddress,
      userAgent,
      occurredAt,
      logoUrl,
      i18n,
    }),
    emailType: 'RecoveryCodeUsedEmail',
    workspaceName,
    preview: { occurredAt },
  })
}

// ============================================================================
// New-device sign-in notification
// ============================================================================

interface SendNewSignInParams {
  to: SecureRecipient
  workspaceName?: string
  occurredAt: string
  ipAddress?: string | null
  userAgent?: string | null
  location?: string | null
  settingsUrl?: string | null
  ssoEnforced?: boolean
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Additional-device sign-in alert. Triggered by
 * `handleNewDeviceNotification` after a successful sign-in lands on
 * an unseen signed device cookie for that account. IP and browser/OS
 * are shown, not used as the claim key. */
export async function sendNewSignInEmail(params: SendNewSignInParams): Promise<EmailResult> {
  const {
    to,
    workspaceName,
    occurredAt,
    ipAddress,
    userAgent,
    location,
    settingsUrl,
    ssoEnforced,
    logoUrl,
    i18n = ENGLISH_EMAIL,
  } = params

  log.debug('sending new-sign-in alert')
  return sendEmail({
    to,
    subject: i18n.t(SECURITY_EMAIL_MESSAGES.signInSubject),
    react: NewSignInEmail({
      i18n,
      workspaceName,
      occurredAt,
      ipAddress,
      userAgent,
      location,
      settingsUrl: ssoEnforced ? undefined : settingsUrl,
      ssoEnforced,
      logoUrl,
    }),
    emailType: 'NewSignInEmail',
    workspaceName,
    preview: { occurredAt },
  })
}

// ============================================================================
// Sending domain needs attention
// ============================================================================

interface SendSendingDomainAttentionParams {
  to: SecureRecipient
  domain: string
  record?: SendingDomainAttentionProblem | null
  /** Set for a warning: the formatted date sending from the domain stops. */
  deadline?: string | null
  settingsUrl?: string | null
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * To a person who manages email channels, when a verified sending domain stops
 * verifying and replies fall back to the default address, or, with a deadline,
 * when its ownership record goes missing and it stops on that date.
 */
export async function sendSendingDomainAttentionEmail(
  params: SendSendingDomainAttentionParams
): Promise<EmailResult> {
  const {
    to,
    domain,
    record,
    deadline,
    settingsUrl,
    workspaceName,
    logoUrl,
    i18n = ENGLISH_EMAIL,
  } = params
  log.debug('sending sending-domain attention alert')
  return sendEmail({
    to,
    subject: sendingDomainAttentionTitle(domain, i18n),
    react: SendingDomainAttentionEmail({
      domain,
      record,
      deadline,
      settingsUrl,
      workspaceName,
      logoUrl,
      i18n,
    }),
    emailType: 'SendingDomainAttentionEmail',
    preview: { domain },
  })
}

// ============================================================================
// Monitor Down alert
// ============================================================================

interface SendStatusDownAlertParams extends StatusDownAlert {
  /** Carries no capability: its link opens a page that asks for sign-in. */
  to: string
  /** The incident page in the admin. */
  incidentUrl: string | null
  /** The moment "posts in N min" counts from, ISO; now without one. */
  now?: string
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * To a monitor's Down alert recipients when it is confirmed Down: the
 * subject carries the story, and the one action opens the incident page.
 */
export async function sendStatusDownAlertEmail(
  params: SendStatusDownAlertParams
): Promise<EmailResult> {
  const { to, incidentUrl, now, workspaceName, logoUrl, i18n = ENGLISH_EMAIL, ...alert } = params
  log.debug('sending monitor down alert')
  return sendEmail({
    to,
    workspaceName,
    subject: statusDownAlertSubject(alert, i18n, now ? new Date(now) : new Date()),
    react: StatusDownAlertEmail({ ...alert, incidentUrl, now, workspaceName, logoUrl, i18n }),
    emailType: 'StatusDownAlertEmail',
    preview: { monitor: alert.monitorName },
  })
}

// ============================================================================
// Monitor certificate expiry warning
// ============================================================================

interface SendStatusCertExpiringParams extends StatusCertExpiring {
  /** Carries no capability: its link opens a page that asks for sign-in. */
  to: string
  /** The monitor page in the admin. */
  monitorUrl: string | null
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * To a monitor's Down alert recipients when its certificate crosses a
 * warning threshold.
 */
export async function sendStatusCertExpiringEmail(
  params: SendStatusCertExpiringParams
): Promise<EmailResult> {
  const { to, monitorUrl, workspaceName, logoUrl, i18n = ENGLISH_EMAIL, ...alert } = params
  log.debug('sending monitor certificate expiry warning')
  return sendEmail({
    to,
    workspaceName,
    subject: statusCertExpiringSubject(alert, i18n),
    react: StatusCertExpiringEmail({ ...alert, monitorUrl, workspaceName, logoUrl, i18n }),
    emailType: 'StatusCertExpiringEmail',
    preview: { monitor: alert.name },
  })
}

// ============================================================================
// Plan limits
// ============================================================================

interface SendPlanLimitsParams extends Omit<PlanLimitsEmailProps, 'logoUrl'> {
  to: SecureRecipient
  logoUrl?: string
}

/**
 * To a person who manages billing, when the workspace is over its plan's
 * limits: at the start of the grace, two days before it ends, and once the
 * extras are paused. It is account mail, so it is not counted on the monthly
 * email meter.
 */
export async function sendPlanLimitsEmail(params: SendPlanLimitsParams): Promise<EmailResult> {
  const { to, ...props } = params
  log.debug({ kind: props.kind }, 'sending plan limits email')
  return sendEmail({
    to,
    subject: planLimitsSubject(
      props.kind,
      props.workspaceName,
      props.planName,
      props.rows.length === 0 ? props.deadline : undefined,
      props.i18n
    ),
    react: PlanLimitsEmail(props),
    emailType: 'PlanLimitsEmail',
    preview: { kind: props.kind },
  })
}

export { PlanLimitsEmail, planLimitsSubject, featureList } from './templates/plan-limits'
export type {
  PlanLimitsEmailKind,
  PlanLimitsEmailProps,
  PlanLimitsEmailRow,
  PlanLimitsEmailIssueKey,
  PlanLimitsEmailFeatureKey,
} from './templates/plan-limits'

// ============================================================================
// Domain needs attention
// ============================================================================

interface SendDomainAttentionParams {
  to: SecureRecipient
  domain: string
  /** The ownership record to publish: its full name and exact value. */
  record: { name: string; value: string }
  /** Set for a warning: the formatted date the domain stops being verified. */
  deadline?: string | null
  /** Set once it stopped: the sign-in domains that stopped with it. */
  signInDomains?: readonly string[] | null
  settingsUrl?: string | null
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * To a person who manages the workspace's domains, when a domain added by name
 * loses its ownership record: a warning with a deadline, or, once it stopped
 * being verified, the sign-in domains that stopped with it.
 */
export async function sendDomainAttentionEmail(
  params: SendDomainAttentionParams
): Promise<EmailResult> {
  const {
    to,
    domain,
    record,
    deadline,
    signInDomains,
    settingsUrl,
    workspaceName,
    logoUrl,
    i18n = ENGLISH_EMAIL,
  } = params
  log.debug('sending domain attention alert')
  return sendEmail({
    to,
    subject: domainAttentionTitle(domain, !!signInDomains, i18n),
    react: DomainAttentionEmail({
      domain,
      record,
      deadline,
      signInDomains,
      settingsUrl,
      workspaceName,
      logoUrl,
      i18n,
    }),
    emailType: 'DomainAttentionEmail',
    preview: { domain },
  })
}

// ============================================================================
// Status Change Email
// ============================================================================

interface SendStatusChangeParams {
  to: string
  postTitle: string
  postUrl: string
  previousStatus: string
  newStatus: string
  workspaceName: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** The reader wrote the post. Absent or false: they follow it, and are not told "your feedback". */
  isPostAuthor?: boolean
  /** The comment the teammate posted with the change, as plain text. */
  comment?: StatusChangeComment
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendStatusChangeEmail(params: SendStatusChangeParams): Promise<EmailResult> {
  const {
    to,
    postTitle,
    postUrl,
    previousStatus,
    newStatus,
    workspaceName,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    isPostAuthor = false,
    comment,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = params

  const formattedNewStatus = newStatus.replace(/_/g, ' ')

  return sendEmail({
    to,
    subject: statusChangeHeadline(formattedNewStatus, isPostAuthor, i18n),
    react: StatusChangeEmail({
      i18n,
      postTitle,
      postUrl,
      previousStatus,
      newStatus,
      organizationName: workspaceName,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
      isPostAuthor,
      comment,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'StatusChangeEmail',
    workspaceName,
    preview: { postUrl },
  })
}

// ============================================================================
// New Comment Email
// ============================================================================

interface SendNewCommentParams {
  to: string
  postTitle: string
  postUrl: string
  commenterName: string
  commentPreview: string
  isTeamMember: boolean
  workspaceName: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** The reader wrote the post. Absent or false: they follow it, and are not told "your feedback". */
  isPostAuthor?: boolean
  /** The comment's files, by their stable links (never a storage link). */
  attachments?: readonly EmailFileLink[]
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendNewCommentEmail(params: SendNewCommentParams): Promise<EmailResult> {
  const {
    to,
    postTitle,
    postUrl,
    commenterName,
    commentPreview,
    isTeamMember,
    workspaceName,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    isPostAuthor = false,
    attachments,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = params

  return sendEmail({
    to,
    subject: i18n.t(NEW_COMMENT_MESSAGES.subject, { post: postTitle }),
    react: NewCommentEmail({
      i18n,
      postTitle,
      postUrl,
      commenterName,
      commentPreview,
      isTeamMember,
      organizationName: workspaceName,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
      isPostAuthor,
      attachments,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'NewCommentEmail',
    workspaceName,
    preview: { postUrl },
  })
}

// ============================================================================
// Conversation Email
// ============================================================================

interface SendConversationMessageEmailParams {
  to: string
  /** Phrasing differs per case: an agent reply to the visitor, a new visitor
   *  message to the team, or an agent-started outreach message to the visitor. */
  direction: 'agent_reply' | 'visitor_message' | 'agent_started'
  senderName: string
  /** `senderName` is the support team's, not a person's (a message an API key
   *  wrote under its own name): the copy speaks as the team. */
  senderIsTeam?: boolean
  messagePreview: string
  /** The full message body as pre-rendered, sanitized HTML. When present it is
   *  shown inline in place of the truncated `messagePreview` quote. */
  bodyHtml?: string
  /** Link to the conversation (admin inbox for agents; portal/widget for visitors). */
  ctaUrl: string
  workspaceName: string
  logoUrl?: string
  /** Conversation-specific reply address so a visitor's reply routes back to
   *  the right thread (inbound email channel). */
  replyTo?: string
  /** RFC 5322 threading: our deterministic Message-ID for this mail (bare or
   *  bracketed). Stored by the caller so a plus-address-stripped reply still
   *  routes back via In-Reply-To/References. */
  messageId?: string
  /** RFC 5322 threading: the parent Message-ID this mail replies to. */
  inReplyTo?: string
  /** RFC 5322 threading: the full References chain (oldest first). */
  references?: string[]
  /** Send from a per-team sending address (§4.8) instead of the branded
   *  EMAIL_FROM. Absent = the workspace default. */
  from?: SendingIdentity
  /**
   * Active conversation channel. `email` selects the human reply template for
   * agent correspondence; messenger keeps the notification card.
   */
  channel?: string
  /**
   * Stored `conversations.subject`; when set, replies to a visitor use `Re:` and the
   * first message of an agent-started conversation uses it as is.
   */
  conversationSubject?: string | null
  /** Team-alert copy: first visitor message vs a follow-up. */
  isFirstMessage?: boolean
  /** Their-surface correspondence (email today). Overrides the channel string gate. */
  correspondence?: boolean
  /** Immediately previous message, quoted one level on the human template. */
  quotedPrevious?: { date: Date | string; name: string; text: string }
  /** Display name for the From header (`Alex from Acme`). */
  fromDisplayName?: string
  conversationId?: string | null
  /** Real files to carry as MIME attachments. */
  attachments?: EmailAttachment[]
  /** The reader's language; English without one. */
  i18n?: EmailLocale
  /** Why it is sent: a teammate told of a customer's message, a teammate's
   *  reply to a customer who writes by email, or a chat reply mailed to a
   *  customer who is not on the page. */
  purpose: ConversationMessagePurpose
}

/**
 * Notify someone of a conversation message when they're offline: an agent of a new
 * visitor message, or a visitor of an agent reply.
 */
export async function sendConversationMessageEmail(
  params: SendConversationMessageEmailParams
): Promise<EmailResult> {
  const {
    to,
    direction,
    senderName,
    senderIsTeam,
    messagePreview,
    bodyHtml,
    ctaUrl,
    workspaceName,
    logoUrl,
    replyTo,
    messageId,
    inReplyTo,
    references,
    from,
    channel,
    conversationSubject,
    isFirstMessage,
    correspondence,
    quotedPrevious,
    fromDisplayName,
    conversationId,
    attachments,
    i18n,
    purpose,
  } = params

  const copy = conversationMessageCopy({
    i18n,
    direction,
    senderName,
    senderIsTeam,
    workspaceName,
    conversationSubject,
    preview: messagePreview,
    channel,
    isFirstMessage,
    correspondence,
  })

  const react = copy.useHumanTemplate
    ? ConversationReplyEmail({
        bodyHtml,
        messagePreview,
        agentName: senderName,
        // The template says the workspace name once when the signature already is it.
        teamName: workspaceName,
        viewUrl: ctaUrl,
        quotedPrevious,
        logoUrl,
        i18n,
      })
    : ConversationMessageEmail({
        i18n,
        heading: copy.heading,
        intro: copy.intro,
        senderName,
        messagePreview,
        bodyHtml,
        ctaUrl,
        ctaLabel: copy.ctaLabel,
        organizationName: workspaceName,
        reason: copy.reason,
        logoUrl,
      })

  return sendEmail({
    to,
    subject: copy.subject,
    react,
    replyTo,
    messageId,
    inReplyTo,
    references,
    from,
    fromDisplayName,
    conversationId,
    attachments,
    emailType: copy.useHumanTemplate ? 'ConversationReplyEmail' : 'ConversationMessageEmail',
    purpose,
    workspaceName,
    preview: { ctaUrl },
  })
}

export async function sendConversationClosedEmail(params: {
  to: string
  workspaceName: string
  variant: 'closed' | 'auto_closed'
  conversationSubject?: string | null
  viewUrl?: string
  csatPrompt?: string
  ratingUrls?: readonly [string, string, string, string, string]
  replyTo?: string
  from?: SendingIdentity
  fromDisplayName?: string
  messageId?: string
  inReplyTo?: string
  references?: string[]
  conversationId?: string | null
  i18n?: EmailLocale
}): Promise<EmailResult> {
  const i18n = params.i18n ?? ENGLISH_EMAIL
  const subject =
    conversationReplySubject(params.conversationSubject) ??
    i18n.t(CONVERSATION_MESSAGES.closedSubject, { workspace: params.workspaceName })
  return sendEmail({
    to: params.to,
    subject,
    react: ConversationClosedEmail({
      i18n,
      workspaceName: params.workspaceName,
      variant: params.variant,
      viewUrl: params.viewUrl,
      csatPrompt: params.csatPrompt,
      ratingUrls: params.ratingUrls,
    }),
    replyTo: params.replyTo,
    from: params.from,
    fromDisplayName: params.fromDisplayName,
    messageId: params.messageId,
    inReplyTo: params.inReplyTo,
    references: params.references,
    conversationId: params.conversationId,
    emailType: 'ConversationClosedEmail',
    workspaceName: params.workspaceName,
  })
}

export async function sendConversationAutoAckEmail(params: {
  to: string
  workspaceName: string
  conversationSubject?: string | null
  replyTo?: string
  messageId?: string
  inReplyTo?: string
  references?: string[]
  /** The thread's sending address; absent = the workspace default. */
  from?: SendingIdentity
  /** Display name for the From header (the workspace's name). */
  fromDisplayName?: string
  conversationId?: string | null
  i18n?: EmailLocale
}): Promise<EmailResult> {
  const i18n = params.i18n ?? ENGLISH_EMAIL
  const subject =
    conversationReplySubject(params.conversationSubject) ??
    i18n.t(CONVERSATION_MESSAGES.ackSubject, { workspace: params.workspaceName })
  const ack = i18n.t(CONVERSATION_MESSAGES.ackBody)
  return sendEmail({
    to: params.to,
    subject,
    react: ConversationReplyEmail({
      i18n,
      bodyHtml: `<p>${escapeHtml(ack)}</p>`,
      messagePreview: ack,
      agentName: params.workspaceName,
    }),
    replyTo: params.replyTo,
    from: params.from,
    fromDisplayName: params.fromDisplayName,
    messageId: params.messageId,
    inReplyTo: params.inReplyTo,
    references: params.references,
    conversationId: params.conversationId,
    extraHeaders: {
      'Auto-Submitted': 'auto-replied',
      Precedence: 'auto_reply',
    },
    emailType: 'ConversationAutoAckEmail',
    workspaceName: params.workspaceName,
  })
}

// ============================================================================
// Ticket Event Email (support platform: watcher/lifecycle notifications)
// ============================================================================

export interface SendTicketEventEmailParams {
  to: string
  kind: TicketEmailKind
  /** Why it is sent. A reply is a reply from the team to the customer and a
   *  ticket reply to a watching teammate, so the caller says which. */
  purpose: TicketEmailPurpose
  /** Formatted ticket reference, e.g. "#142". */
  ticketLabel: string
  /** Ticket title (or, for SLA kinds, the counterpart identifier). */
  title: string
  workspaceName: string
  ctaUrl: string
  /** Reply body (kind 'reply'): full markdown rendered to plain text. */
  messageBody?: string
  /** Reply author display name (kind 'reply'); who shared it (kind 'shared'). */
  authorName?: string
  /** Who the customer-facing kinds address: the person who opened the ticket
   *  (the default), or a customer it was shared with, whom the copy must not
   *  call its owner. */
  audience?: 'requester' | 'participant'
  /** Stage labels (kind 'status_resolved'). */
  /** `newLabel` null is a close that has no public stage; the email words it. */
  statusChange?: { previousLabel: string | null; newLabel: string | null }
  /** B22: kind 'status_resolved' — a null-publicStage close ("Won't do",
   *  "Duplicate") renders generic "was closed" copy instead of "was resolved",
   *  so the internal status name never reaches the customer. */
  closedGeneric?: boolean
  /** SLA kinds: which clock and when it is/was due. */
  clockLabel?: string
  /** SLA and due-date kinds: when it is/was due, e.g. "Jul 17, 02:00 UTC". */
  dueLabel?: string
  preferencesUrl?: string
  logoUrl?: string
  /** Per-team sending address override; absent = branded EMAIL_FROM. */
  from?: SendingIdentity
  /** Display name for the From header, applied to `from` or to EMAIL_FROM. */
  fromDisplayName?: string
  /** Per-ticket inbound reply address (reply-by-email); absent = no Reply-To. */
  replyTo?: string
  messageId?: string
  inReplyTo?: string
  references?: string[]
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

interface TicketEmailCopy {
  subject: string
  heading: string
  intro: string
  ctaLabel: string
  reason: string
  note?: string
  factLine?: string
}

const TICKET_MESSAGES = defineEmailMessages({
  requesterReason: {
    id: 'email.ticket.requesterReason',
    defaultMessage: "You're receiving this because you opened ticket {ticket} at {workspace}.",
  },
  viewTicket: { id: 'email.ticket.viewTicket', defaultMessage: 'View your ticket' },
  openInbox: { id: 'email.conversation.openInbox', defaultMessage: 'Open inbox' },
  createdSubject: {
    id: 'email.ticket.createdSubject',
    defaultMessage: 'We received your ticket {ticket}: {title}',
  },
  createdHeading: { id: 'email.ticket.createdHeading', defaultMessage: "We've got your ticket" },
  createdIntro: {
    id: 'email.ticket.createdIntro',
    defaultMessage:
      'Your ticket {ticket} "{title}" is with the {workspace} team. We\'ll email you as soon as there\'s a reply.',
  },
  replySubject: {
    id: 'email.ticket.replySubject',
    defaultMessage: 'New reply on {ticket}: {title}',
  },
  replyHeading: { id: 'email.ticket.replyHeading', defaultMessage: 'New reply on your ticket' },
  replyIntro: {
    id: 'email.ticket.replyIntro',
    defaultMessage: '{name} replied to {ticket} "{title}":',
  },
  theTeam: { id: 'email.ticket.theTeam', defaultMessage: 'The team' },
  closedLabel: { id: 'portal.tickets.stage.closed', defaultMessage: 'Closed' },
  closedSubject: {
    id: 'email.ticket.closedSubject',
    defaultMessage: 'Your ticket {ticket} was closed',
  },
  closedHeading: { id: 'email.ticket.closedHeading', defaultMessage: 'Your ticket was closed' },
  closedIntro: {
    id: 'email.ticket.closedIntro',
    defaultMessage: '{ticket} "{title}" has been closed by the {workspace} team.',
  },
  closedNote: {
    id: 'email.ticket.closedNote',
    defaultMessage: 'If you have a follow-up, reply on the ticket thread. Replying reopens it.',
  },
  resolvedSubject: {
    id: 'email.ticket.resolvedSubject',
    defaultMessage: 'Your ticket {ticket} was resolved',
  },
  resolvedHeading: {
    id: 'email.ticket.resolvedHeading',
    defaultMessage: 'Your ticket was resolved',
  },
  resolvedIntro: {
    id: 'email.ticket.resolvedIntro',
    defaultMessage: '{ticket} "{title}" has been marked resolved by the {workspace} team.',
  },
  resolvedNote: {
    id: 'email.ticket.resolvedNote',
    defaultMessage: "Reply on the ticket thread if this isn't fixed for you; replying reopens it.",
  },
  assignedSubject: {
    id: 'email.ticket.assignedSubject',
    defaultMessage: 'Ticket {ticket} assigned to you',
  },
  assignedHeading: {
    id: 'email.ticket.assignedHeading',
    defaultMessage: 'You were assigned a ticket',
  },
  assignedIntro: {
    id: 'email.ticket.assignedIntro',
    defaultMessage: '{ticket} "{title}" was assigned to you.',
  },
  assignedReason: {
    id: 'email.ticket.assignedReason',
    defaultMessage: "You're receiving this because the ticket was assigned to you.",
  },
  teamSubject: {
    id: 'email.ticket.teamSubject',
    defaultMessage: 'Ticket {ticket} assigned to your team',
  },
  teamHeading: {
    id: 'email.ticket.teamHeading',
    defaultMessage: 'A ticket was assigned to your team',
  },
  teamIntro: {
    id: 'email.ticket.teamIntro',
    defaultMessage: '{ticket} "{title}" was assigned to your team.',
  },
  teamReason: {
    id: 'email.ticket.teamReason',
    defaultMessage: "You're receiving this because the ticket was assigned to your team.",
  },
  slaReason: {
    id: 'email.ticket.slaReason',
    defaultMessage: "You're receiving this because you're responsible for this conversation.",
  },
  clockResponse: { id: 'email.ticket.clockResponse', defaultMessage: 'response' },
  clockFirstResponse: { id: 'email.ticket.clockFirstResponse', defaultMessage: 'first response' },
  clockNextResponse: { id: 'email.ticket.clockNextResponse', defaultMessage: 'next response' },
  clockTimeToResolve: { id: 'email.ticket.clockTimeToResolve', defaultMessage: 'time to resolve' },
  clockResolution: { id: 'email.ticket.clockResolution', defaultMessage: 'resolution' },
  dueSoon: { id: 'email.ticket.dueSoon', defaultMessage: 'soon' },
  dueEarlier: { id: 'email.ticket.dueEarlier', defaultMessage: 'earlier' },
  warningSubject: {
    id: 'email.ticket.warningSubject',
    defaultMessage: 'SLA at risk: {clock} due {due}',
  },
  warningHeading: {
    id: 'email.ticket.warningHeading',
    defaultMessage: '{Clock} SLA approaching breach',
  },
  warningIntro: {
    id: 'email.ticket.warningIntro',
    defaultMessage: 'The conversation with {title} needs a {clock} soon.',
  },
  warningFact: { id: 'email.ticket.warningFact', defaultMessage: '{Clock} due {due}' },
  breachSubject: {
    id: 'email.ticket.breachSubject',
    defaultMessage: 'SLA breached: {clock} for {title}',
  },
  breachHeading: { id: 'email.ticket.breachHeading', defaultMessage: '{Clock} SLA breached' },
  breachIntro: {
    id: 'email.ticket.breachIntro',
    defaultMessage: 'The conversation with {title} has passed its {clock} target.',
  },
  breachFact: { id: 'email.ticket.breachFact', defaultMessage: '{Clock} was due {due}' },
  dueSoonSubject: {
    id: 'email.ticket.dueSoonSubject',
    defaultMessage: 'Ticket {ticket} is due {due}',
  },
  dueSoonHeading: { id: 'email.ticket.dueSoonHeading', defaultMessage: 'A ticket is due soon' },
  dueSoonIntro: {
    id: 'email.ticket.dueSoonIntro',
    defaultMessage: '{ticket} "{title}" is due within the next 24 hours.',
  },
  dueSoonFact: { id: 'email.ticket.dueSoonFact', defaultMessage: 'Due {due}' },
  overdueSubject: {
    id: 'email.ticket.overdueSubject',
    defaultMessage: 'Ticket {ticket} is overdue',
  },
  overdueHeading: { id: 'email.ticket.overdueHeading', defaultMessage: 'A ticket is overdue' },
  overdueIntro: {
    id: 'email.ticket.overdueIntro',
    defaultMessage: '{ticket} "{title}" is past its due date and still open.',
  },
  overdueFact: { id: 'email.ticket.overdueFact', defaultMessage: 'Was due {due}' },
  dueReason: {
    id: 'email.ticket.dueReason',
    defaultMessage: "You're receiving this because you're responsible for this ticket.",
  },
  participantReason: {
    id: 'email.ticket.participantReason',
    defaultMessage:
      "You're receiving this because ticket {ticket} at {workspace} was shared with you.",
  },
  participantViewTicket: {
    id: 'email.ticket.participantViewTicket',
    defaultMessage: 'View the ticket',
  },
  participantReplyHeading: {
    id: 'email.ticket.participantReplyHeading',
    defaultMessage: 'New reply on the ticket',
  },
  participantClosedSubject: {
    id: 'email.ticket.participantClosedSubject',
    defaultMessage: 'The ticket {ticket} was closed',
  },
  participantClosedHeading: {
    id: 'email.ticket.participantClosedHeading',
    defaultMessage: 'The ticket was closed',
  },
  participantResolvedSubject: {
    id: 'email.ticket.participantResolvedSubject',
    defaultMessage: 'The ticket {ticket} was resolved',
  },
  participantResolvedHeading: {
    id: 'email.ticket.participantResolvedHeading',
    defaultMessage: 'The ticket was resolved',
  },
  sharedByTeam: { id: 'email.ticket.sharedByTeam', defaultMessage: 'The {workspace} team' },
  sharedSubject: {
    id: 'email.ticket.sharedSubject',
    defaultMessage: '{name} shared ticket {ticket} with you',
  },
  sharedHeading: {
    id: 'email.ticket.sharedHeading',
    defaultMessage: 'A ticket was shared with you',
  },
  sharedIntro: {
    id: 'email.ticket.sharedIntro',
    defaultMessage:
      '{name} added you to {ticket} "{title}" at {workspace}. You can read the thread, reply on it, and follow its progress.',
  },
  watcherReason: {
    id: 'email.ticket.watcherReason',
    defaultMessage: "You're receiving this because you're watching ticket {ticket}.",
  },
  watchedReplyHeading: {
    id: 'email.ticket.watchedReplyHeading',
    defaultMessage: "New reply on a ticket you're watching",
  },
  watchedResolvedSubject: {
    id: 'email.ticket.watchedResolvedSubject',
    defaultMessage: 'Ticket {ticket} was resolved',
  },
  watchedResolvedHeading: {
    id: 'email.ticket.watchedResolvedHeading',
    defaultMessage: "A ticket you're watching was resolved",
  },
  watchedResolvedIntro: {
    id: 'email.ticket.watchedResolvedIntro',
    defaultMessage: '{ticket} "{title}" was marked resolved.',
  },
  watchedClosedSubject: {
    id: 'email.ticket.watchedClosedSubject',
    defaultMessage: 'Ticket {ticket} was closed',
  },
  watchedClosedHeading: {
    id: 'email.ticket.watchedClosedHeading',
    defaultMessage: "A ticket you're watching was closed",
  },
  watchedClosedIntro: {
    id: 'email.ticket.watchedClosedIntro',
    defaultMessage: '{ticket} "{title}" was closed.',
  },
})

/**
 * Per-kind copy, derived from structured facts — the sendConversationMessageEmail
 * `direction` pattern generalized to the ten ticket kinds. The app passes
 * facts (labels, names, times), never prose; `clockLabel` and `dueLabel`
 * arrive already in the reader's language.
 */
function ticketEventCopy(p: SendTicketEventEmailParams): TicketEmailCopy {
  const M = TICKET_MESSAGES
  const { t } = p.i18n ?? ENGLISH_EMAIL
  const words = { ticket: p.ticketLabel, title: p.title, workspace: p.workspaceName }
  // A 'shared' email only ever goes to someone the ticket was shared with,
  // and the copy never calls the ticket theirs.
  const participant = p.audience === 'participant' || p.kind === 'shared'
  const requesterReason = t(participant ? M.participantReason : M.requesterReason, words)
  const viewTicket = t(participant ? M.participantViewTicket : M.viewTicket)
  const clock = p.clockLabel ?? t(M.clockResponse)
  const sla = { ...words, clock, Clock: capitalize(clock) }
  // A reply or a close also goes to the teammates who watch the ticket. They
  // did not open it, so they get their own words and the inbox.
  // A purpose this version does not know (a job queued by a newer one) keeps the
  // customer words it always had.
  if (isEmailPurposeId(p.purpose) && getEmailPurpose(p.purpose).audience === 'team') {
    const watcher = { ctaLabel: t(M.openInbox), reason: t(M.watcherReason, words) }
    if (p.kind === 'reply') {
      return {
        subject: t(M.replySubject, words),
        heading: t(M.watchedReplyHeading),
        intro: t(M.replyIntro, { ...words, name: p.authorName ?? t(M.theTeam) }),
        ...watcher,
      }
    }
    if (p.kind === 'status_resolved') {
      return p.closedGeneric
        ? {
            subject: t(M.watchedClosedSubject, words),
            heading: t(M.watchedClosedHeading),
            intro: t(M.watchedClosedIntro, words),
            ...watcher,
          }
        : {
            subject: t(M.watchedResolvedSubject, words),
            heading: t(M.watchedResolvedHeading),
            intro: t(M.watchedResolvedIntro, words),
            ...watcher,
          }
    }
  }
  switch (p.kind) {
    case 'shared': {
      const sharer = { ...words, name: p.authorName ?? t(M.sharedByTeam, words) }
      return {
        subject: t(M.sharedSubject, sharer),
        heading: t(M.sharedHeading),
        intro: t(M.sharedIntro, sharer),
        ctaLabel: viewTicket,
        reason: requesterReason,
      }
    }
    case 'created':
      return {
        subject: t(M.createdSubject, words),
        heading: t(M.createdHeading),
        intro: t(M.createdIntro, words),
        ctaLabel: viewTicket,
        reason: requesterReason,
      }
    case 'reply':
      return {
        subject: t(M.replySubject, words),
        heading: t(participant ? M.participantReplyHeading : M.replyHeading),
        intro: t(M.replyIntro, { ...words, name: p.authorName ?? t(M.theTeam) }),
        ctaLabel: viewTicket,
        reason: requesterReason,
      }
    case 'status_resolved':
      // B22: a null-publicStage close ("Won't do", "Duplicate") says "closed",
      // never "resolved" — the internal status name must not leak, and the
      // customer story for a won't-do close is a plain close.
      if (p.closedGeneric) {
        return {
          subject: t(participant ? M.participantClosedSubject : M.closedSubject, words),
          heading: t(participant ? M.participantClosedHeading : M.closedHeading),
          intro: t(M.closedIntro, words),
          note: t(M.closedNote),
          ctaLabel: viewTicket,
          reason: requesterReason,
        }
      }
      return {
        subject: t(participant ? M.participantResolvedSubject : M.resolvedSubject, words),
        heading: t(participant ? M.participantResolvedHeading : M.resolvedHeading),
        intro: t(M.resolvedIntro, words),
        note: t(M.resolvedNote),
        ctaLabel: viewTicket,
        reason: requesterReason,
      }
    case 'assigned':
      return {
        subject: t(M.assignedSubject, words),
        heading: t(M.assignedHeading),
        intro: t(M.assignedIntro, words),
        ctaLabel: t(M.openInbox),
        reason: t(M.assignedReason),
      }
    case 'assigned_team':
      return {
        subject: t(M.teamSubject, words),
        heading: t(M.teamHeading),
        intro: t(M.teamIntro, words),
        ctaLabel: t(M.openInbox),
        reason: t(M.teamReason),
      }
    case 'sla_warning': {
      const due = p.dueLabel ?? t(M.dueSoon)
      return {
        subject: t(M.warningSubject, { ...sla, due }),
        heading: t(M.warningHeading, sla),
        intro: t(M.warningIntro, sla),
        factLine: t(M.warningFact, { ...sla, due }),
        ctaLabel: t(M.openInbox),
        reason: t(M.slaReason),
      }
    }
    case 'sla_breach': {
      const due = p.dueLabel ?? t(M.dueEarlier)
      return {
        subject: t(M.breachSubject, sla),
        heading: t(M.breachHeading, sla),
        intro: t(M.breachIntro, sla),
        factLine: t(M.breachFact, { ...sla, due }),
        ctaLabel: t(M.openInbox),
        reason: t(M.slaReason),
      }
    }
    case 'due_soon': {
      const due = p.dueLabel ?? t(M.dueSoon)
      return {
        subject: t(M.dueSoonSubject, { ...words, due }),
        heading: t(M.dueSoonHeading),
        intro: t(M.dueSoonIntro, words),
        factLine: t(M.dueSoonFact, { due }),
        ctaLabel: t(M.openInbox),
        reason: t(M.dueReason),
      }
    }
    case 'overdue':
      return {
        subject: t(M.overdueSubject, words),
        heading: t(M.overdueHeading),
        intro: t(M.overdueIntro, words),
        factLine: t(M.overdueFact, { due: p.dueLabel ?? t(M.dueEarlier) }),
        ctaLabel: t(M.openInbox),
        reason: t(M.dueReason),
      }
  }
}

/** An SLA clock named in the reader's language, for `clockLabel`. */
export function slaClockLabel(clock: string, i18n: EmailLocale = ENGLISH_EMAIL): string {
  const M = TICKET_MESSAGES
  const message =
    clock === 'first_response'
      ? M.clockFirstResponse
      : clock === 'next_response'
        ? M.clockNextResponse
        : clock === 'time_to_resolve'
          ? M.clockTimeToResolve
          : M.clockResolution
  return i18n.t(message)
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1)
}

/** Send one of the ten ticket lifecycle emails (single template + copy map). */
export async function sendTicketEventEmail(
  params: SendTicketEventEmailParams
): Promise<EmailResult> {
  const copy = ticketEventCopy(params)

  return sendEmail({
    to: params.to,
    subject: copy.subject,
    react: TicketEventEmail({
      i18n: params.i18n,
      heading: copy.heading,
      intro: copy.intro,
      messageBody: params.messageBody,
      authorName: params.authorName,
      statusChange: params.statusChange && {
        previousLabel: params.statusChange.previousLabel,
        newLabel:
          params.statusChange.newLabel ??
          (params.i18n ?? ENGLISH_EMAIL).t(TICKET_MESSAGES.closedLabel),
      },
      factLine: copy.factLine,
      note: copy.note,
      ctaUrl: params.ctaUrl,
      ctaLabel: copy.ctaLabel,
      organizationName: params.workspaceName,
      reason: copy.reason,
      preferencesUrl: params.preferencesUrl,
      logoUrl: params.logoUrl,
    }),
    from: params.from,
    fromDisplayName: params.fromDisplayName,
    replyTo: params.replyTo,
    messageId: params.messageId,
    inReplyTo: params.inReplyTo,
    references: params.references,
    emailType: 'TicketEventEmail',
    purpose: params.purpose,
    workspaceName: params.workspaceName,
    preview: {
      kind: params.kind,
      ctaUrl: params.ctaUrl,
    },
  })
}

// ============================================================================
// Post Mention Email
// ============================================================================

export interface SendPostMentionEmailArgs {
  to: string
  mentionerName: string
  postTitle: string
  /** Paragraph context for the mention. Empty string suppresses the quote block. */
  excerpt: string
  postUrl: string
  workspaceName: string
  unsubscribeUrl?: string
  preferencesUrl?: string
  logoUrl?: string
  /** The files of the post or comment, by their stable links (never a storage link). */
  attachments?: readonly EmailFileLink[]
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendPostMentionEmail(args: SendPostMentionEmailArgs): Promise<EmailResult> {
  const {
    to,
    mentionerName,
    postTitle,
    excerpt,
    postUrl,
    workspaceName,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    attachments,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = args

  const displayName = mentionerName || i18n.t(MENTION_MESSAGES.anonymous)
  const subject = i18n.t(MENTION_MESSAGES.postSubject, { name: displayName, post: postTitle })

  return sendEmail({
    to,
    subject,
    react: PostMentionEmail({
      i18n,
      mentionerName,
      postTitle,
      excerpt,
      postUrl,
      workspaceName,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
      attachments,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'PostMentionEmail',
    workspaceName,
    preview: { postUrl },
  })
}

// ============================================================================
// Moderation Decision Email
// ============================================================================

export interface SendModerationDecisionEmailArgs {
  to: string
  item: ModeratedItem
  decision: ModerationDecision
  postTitle: string
  /** Where the approved item now shows; absent for a rejection. */
  postUrl?: string
  workspaceName: string
  unsubscribeUrl?: string
  preferencesUrl?: string
  logoUrl?: string
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Tell the author of a held post or comment what the team decided. */
export async function sendModerationDecisionEmail(
  args: SendModerationDecisionEmailArgs
): Promise<EmailResult> {
  const { to, item, decision, postTitle, postUrl, workspaceName, unsubscribeUrl } = args
  const i18n = args.i18n ?? ENGLISH_EMAIL
  return sendEmail({
    to,
    subject: moderationDecisionHeadline(item, decision, i18n),
    react: ModerationDecisionEmail({
      i18n,
      item,
      decision,
      postTitle,
      postUrl,
      workspaceName,
      unsubscribeUrl,
      preferencesUrl: args.preferencesUrl,
      logoUrl: args.logoUrl,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from: args.from,
    fromDisplayName: args.fromDisplayName,
    emailType: 'ModerationDecisionEmail',
    workspaceName,
    preview: { item, decision, postUrl },
  })
}

// ============================================================================
// Note Mention Email
// ============================================================================

export interface SendNoteMentionEmailArgs {
  to: string
  /** Teammate who wrote the note. */
  authorName: string
  /** Plain-text note preview. Empty string suppresses the quote block. */
  preview: string
  /** Admin inbox deep link. */
  conversationUrl: string
  /** The note is on a ticket's own thread. */
  onTicket?: boolean
  workspaceName: string
  preferencesUrl?: string
  logoUrl?: string
  /** RFC 5322 threading: this mail's own Message-ID (bare or bracketed). */
  messageId?: string
  /** RFC 5322 threading: the note-thread root this alert replies to. */
  inReplyTo?: string
  /** RFC 5322 threading: the full References chain (oldest first). */
  references?: string[]
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Alert a teammate @-mentioned in an internal note on a conversation or a ticket. */
export async function sendNoteMentionEmail(args: SendNoteMentionEmailArgs): Promise<EmailResult> {
  const {
    to,
    authorName,
    preview,
    conversationUrl,
    onTicket,
    workspaceName,
    preferencesUrl,
    logoUrl,
    messageId,
    inReplyTo,
    references,
    i18n = ENGLISH_EMAIL,
  } = args

  const displayName = authorName || i18n.t(MENTION_MESSAGES.someone)

  return sendEmail({
    to,
    subject: i18n.t(MENTION_MESSAGES.preview, { name: displayName }),
    react: NoteMentionEmail({
      i18n,
      authorName,
      preview,
      conversationUrl,
      onTicket,
      workspaceName,
      preferencesUrl,
      logoUrl,
    }),
    messageId,
    inReplyTo,
    references,
    emailType: 'NoteMentionEmail',
    workspaceName,
    preview: { conversationUrl },
  })
}

// ============================================================================
// Changelog Published Email
// ============================================================================

interface SendChangelogPublishedParams {
  to: string
  changelogTitle: string
  changelogUrl: string
  contentPreview: string
  /** The entry's full body as pre-rendered, sanitized HTML. When present it
   *  replaces the truncated `contentPreview` so the reader gets the whole
   *  update — formatting and images — inline. */
  contentHtml?: string
  /**
   * The language the entry's title and body are written in, as an HTML lang
   * tag, when it is not the email's own language (no version in the reader's
   * language, so the entry's own text is sent).
   */
  contentLang?: string
  workspaceName: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** Send from the changelog's sending address instead of the branded
   *  EMAIL_FROM. Absent = the platform default. */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

export async function sendChangelogPublishedEmail(
  params: SendChangelogPublishedParams
): Promise<EmailResult> {
  const {
    to,
    changelogTitle,
    changelogUrl,
    contentPreview,
    contentHtml,
    contentLang,
    workspaceName,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = params

  return sendEmail({
    to,
    subject: i18n.t(CHANGELOG_PUBLISHED_MESSAGES.subject, { title: changelogTitle }),
    react: ChangelogPublishedEmail({
      i18n,
      changelogTitle,
      changelogUrl,
      contentPreview,
      bodyHtml: contentHtml,
      contentLang,
      organizationName: workspaceName,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
    }),
    from,
    fromDisplayName,
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    emailType: 'ChangelogPublishedEmail',
    workspaceName,
    preview: { changelogUrl },
  })
}

// ============================================================================
// Status Incident Published Email
// ============================================================================

interface SendStatusIncidentPublishedParams {
  to: string
  workspaceName: string
  incidentTitle: string
  impact: IncidentImpact
  statusLabel: string
  body: string
  affectedComponents: Array<{ name: string; status: string }>
  incidentUrl: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Sent once when a new incident is published on the workspace's status page. */
export async function sendStatusIncidentPublishedEmail(
  params: SendStatusIncidentPublishedParams
): Promise<EmailResult> {
  const {
    to,
    workspaceName,
    incidentTitle,
    impact,
    statusLabel,
    body,
    affectedComponents,
    incidentUrl,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = params

  return sendEmail({
    to,
    subject: i18n.t(STATUS_EMAIL_MESSAGES.incidentSubject, { title: incidentTitle }),
    react: StatusIncidentPublishedEmail({
      i18n,
      workspaceName,
      incidentTitle,
      impact,
      statusLabel,
      body,
      affectedComponents,
      incidentUrl,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'StatusIncidentPublishedEmail',
    workspaceName,
    preview: { incidentUrl },
  })
}

// ============================================================================
// Status Maintenance Scheduled Email
// ============================================================================

interface SendStatusMaintenanceScheduledParams {
  to: string
  workspaceName: string
  maintenanceTitle: string
  body: string
  /** Pre-formatted display string for the start of the maintenance window. */
  startLabel: string
  /** Pre-formatted display string for the end of the maintenance window. */
  endLabel: string
  affectedComponents: string[]
  incidentUrl: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Sent once when maintenance is scheduled on the workspace's status page. */
export async function sendStatusMaintenanceScheduledEmail(
  params: SendStatusMaintenanceScheduledParams
): Promise<EmailResult> {
  const {
    to,
    workspaceName,
    maintenanceTitle,
    body,
    startLabel,
    endLabel,
    affectedComponents,
    incidentUrl,
    unsubscribeUrl,
    preferencesUrl,
    logoUrl,
    from,
    fromDisplayName,
    i18n = ENGLISH_EMAIL,
  } = params

  return sendEmail({
    to,
    subject: i18n.t(STATUS_EMAIL_MESSAGES.maintenanceSubject, { title: maintenanceTitle }),
    react: StatusMaintenanceScheduledEmail({
      i18n,
      workspaceName,
      maintenanceTitle,
      body,
      startLabel,
      endLabel,
      affectedComponents,
      incidentUrl,
      unsubscribeUrl,
      preferencesUrl,
      logoUrl,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'StatusMaintenanceScheduledEmail',
    workspaceName,
    preview: { incidentUrl },
  })
}

// ============================================================================
// Status Incident Update Email
// ============================================================================

interface SendStatusIncidentUpdateParams {
  to: string
  /** `resolved` for the update that resolves an incident, `update` for any other. */
  kind: StatusUpdateEmailKind
  workspaceName: string
  incidentTitle: string
  impact: StatusUpdateImpact
  statusLabel: string
  body: string
  affectedComponents: Array<{ name: string; status: string }>
  /** The incident's page; null when the status page no longer shows it. */
  incidentUrl: string | null
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** Send from the workspace's address for this kind of email, once verified.
   *  Absent = the platform default (EMAIL_FROM). */
  from?: SendingIdentity
  /** Display name for the From header, on `from` or on the platform default. */
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Sent for an incident update posted with "Notify subscribers". */
export async function sendStatusIncidentUpdateEmail(
  params: SendStatusIncidentUpdateParams
): Promise<EmailResult> {
  const { to, kind, incidentUrl, unsubscribeUrl, from, fromDisplayName, workspaceName } = params
  const i18n = params.i18n ?? ENGLISH_EMAIL

  return sendEmail({
    to,
    subject: statusUpdateEmailSubject(kind, params.incidentTitle, i18n),
    react: StatusIncidentUpdateEmail({
      i18n,
      kind,
      workspaceName,
      incidentTitle: params.incidentTitle,
      impact: params.impact,
      statusLabel: params.statusLabel,
      body: params.body,
      affectedComponents: params.affectedComponents,
      incidentUrl,
      unsubscribeUrl,
      preferencesUrl: params.preferencesUrl,
      logoUrl: params.logoUrl,
    }),
    extraHeaders: listUnsubscribeHeaders(unsubscribeUrl),
    from,
    fromDisplayName,
    emailType: 'StatusIncidentUpdateEmail',
    workspaceName,
    preview: { incidentUrl },
  })
}

// ============================================================================
// CSAT-over-email request (support platform's CSAT-over-email extension)
// ============================================================================

interface SendCsatRequestEmailParams {
  to: string
  /** The workflow block's own prompt text (plain), or '' when the block body
   *  resolved to nothing. */
  promptText: string
  /** One rating link per face (rating 1 through 5, in order) — all 5 share
   *  one signed token; only the `rating` query param differs per link. */
  ratingUrls: readonly [string, string, string, string, string]
  workspaceName: string
  logoUrl?: string
  /**
   * The same From the conversation's replies go out as; absent = the workspace
   * default.
   *
   * Carried rather than defaulted because this arrives in the middle of a
   * thread. A conversation answered from the customer's own support address
   * whose rating prompt came from the platform address is a thread that changes
   * identity halfway through, which reads as a different sender to the person
   * being asked and to their mail client's threading.
   */
  from?: SendingIdentity
  /** Display name for the From header (the workspace's name). */
  fromDisplayName?: string
  /** The conversation's own reply address, so a reply lands back on the thread. */
  replyTo?: string
  /** Stored `conversations.subject`; the subject is the thread's `Re:` line. */
  conversationSubject?: string | null
  messageId?: string
  inReplyTo?: string
  references?: string[]
  conversationId?: string | null
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/** Sent by the workflow engine's send_block csat path (action.executor.ts)
 *  when the block posts on an email-channel conversation — the customer's
 *  only view of the block is their inbox, where the in-app emoji row is
 *  inert, so this carries real one-click rating links instead. */
export async function sendCsatRequestEmail(
  params: SendCsatRequestEmailParams
): Promise<EmailResult> {
  const { to, promptText, ratingUrls, workspaceName, logoUrl, i18n = ENGLISH_EMAIL } = params
  // A reply on the thread rather than a fresh subject, so the request lands in
  // the conversation the customer is rating instead of starting a new one.
  const subject =
    conversationReplySubject(params.conversationSubject) ??
    i18n.t(CONVERSATION_MESSAGES.closedSubject, { workspace: workspaceName })

  return sendEmail({
    to,
    subject,
    react: CsatRequestEmail({ promptText, ratingUrls, workspaceName, logoUrl, i18n }),
    from: params.from,
    fromDisplayName: params.fromDisplayName,
    replyTo: params.replyTo,
    messageId: params.messageId,
    inReplyTo: params.inReplyTo,
    references: params.references,
    conversationId: params.conversationId,
    emailType: 'CsatRequestEmail',
    workspaceName,
  })
}

// ============================================================================
// Re-export templates for preview/testing
// ============================================================================

export { InvitationEmail } from './templates/invitation'
export { PortalInviteEmail } from './templates/portal-invite'
export { MessengerInstallEmail } from './templates/messenger-install'
export { OnboardingEmail } from './templates/onboarding-email'
export { MagicLinkEmail } from './templates/magic-link'
export { SignupNotAllowedEmail } from './templates/signup-not-allowed'
export { StatusChangeEmail } from './templates/status-change'
export { NewCommentEmail } from './templates/new-comment'
export { PostMentionEmail } from './templates/post-mention'
export { FileLinks, MAX_EMAIL_FILE_LINKS, type EmailFileLink } from './templates/file-links'
export { ChangelogPublishedEmail } from './templates/changelog-published'
export { PasswordResetEmail } from './templates/password-reset'
export { RecoveryCodeUsedEmail } from './templates/recovery-code-used'
export {
  SendingDomainAttentionEmail,
  sendingDomainAttentionTitle,
  sendingDomainDeadline,
  sendingDomainProblem,
} from './templates/sending-domain-attention'
export type {
  SendingDomainAttentionRecord,
  SendingDomainAttentionProblem,
} from './templates/sending-domain-attention'
export {
  DomainAttentionEmail,
  domainAttentionMessage,
  domainAttentionTitle,
} from './templates/domain-attention'
export { NewSignInEmail } from './templates/new-sign-in'
export {
  StatusDownAlertEmail,
  statusDownAlertState,
  statusDownAlertSubject,
} from './templates/status-down-alert'
export type { StatusDownAlert, StatusDownAlertComponentStatus } from './templates/status-down-alert'
export {
  StatusCertExpiringEmail,
  statusCertExpiringSubject,
} from './templates/status-cert-expiring'
export type { StatusCertExpiring } from './templates/status-cert-expiring'
export { StatusIncidentPublishedEmail } from './templates/status-incident-published'
export type { IncidentImpact } from './templates/status-incident-published'
export { StatusMaintenanceScheduledEmail } from './templates/status-maintenance-scheduled'
export { StatusIncidentUpdateEmail } from './templates/status-incident-update'
export type { StatusUpdateEmailKind, StatusUpdateImpact } from './templates/status-incident-update'
export { CsatRequestEmail, CSAT_FACES as CSAT_REQUEST_EMAIL_FACES } from './templates/csat-request'
export { ConversationReplyEmail } from './templates/conversation-reply'
export { ConversationMessageEmail } from './templates/conversation-message'
export {
  ENGLISH_EMAIL,
  emailMessages,
  formatEnglish,
  type EmailLocale,
  type EmailMessage,
  type EmailValues,
} from './i18n'
export {
  conversationReplySubject,
  conversationMessageCopy,
  assembleOutboundThreading,
  isHumanReplyTemplate,
  agentReplyDisplayName,
  teamAlertSubject,
} from './conversation-copy'
export { ConversationClosedEmail } from './templates/conversation-closed'
export { EMAIL_BILLABLE, METERED_EMAIL_TYPES, isEmailBillable } from './mail-class'

// ============================================================================
// Address verification (add or change)
// ============================================================================

// ============================================================================
// Status Subscribe Confirm Email
// ============================================================================

interface SendStatusSubscribeConfirmParams {
  to: string
  workspaceName: string
  scope: StatusSubscribeConfirmScope
  confirmUrl: string
  logoUrl?: string
  from?: SendingIdentity
  fromDisplayName?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * The double opt-in email for a status subscription made with just an
 * address: the link confirms it. Sent only when someone asks for it, and
 * never counted toward the workspace's broadcast cap.
 */
export async function sendStatusSubscribeConfirmEmail(
  params: SendStatusSubscribeConfirmParams
): Promise<EmailResult> {
  const { to, workspaceName, scope, confirmUrl, logoUrl, from, fromDisplayName } = params
  const i18n = params.i18n ?? ENGLISH_EMAIL
  return sendEmail({
    to,
    subject: i18n.t(STATUS_SUBSCRIBE_CONFIRM_MESSAGES.subject, { workspace: workspaceName }),
    react: StatusSubscribeConfirmEmail({ workspaceName, scope, confirmUrl, logoUrl, i18n }),
    from,
    fromDisplayName,
    emailType: 'StatusSubscribeConfirmEmail',
    workspaceName,
    preview: { confirmUrl },
  })
}

export interface SendVerifyAddressEmailParams {
  to: string
  code: string
  workspaceName?: string
  logoUrl?: string
  /** The reader's language; English without one. */
  i18n?: EmailLocale
}

/**
 * Proof of control for an address someone is adding to, or moving, their
 * account. Contact class: the code proves the address, it does not grant
 * anything on its own.
 */
export async function sendVerifyAddressEmail(
  params: SendVerifyAddressEmailParams
): Promise<EmailResult> {
  const { to, code, workspaceName, logoUrl, i18n = ENGLISH_EMAIL } = params
  log.debug('sending address verification code')
  return sendEmail({
    to,
    subject: i18n.t(VERIFY_ADDRESS_MESSAGES.subject),
    react: VerifyAddressEmail({ code, workspaceName, logoUrl, i18n }),
    emailType: 'VerifyAddressEmail',
    workspaceName,
  })
}
