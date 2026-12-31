/**
 * Offline notifications for support-inbox conversations. Fire-and-forget from the service after a
 * write commits — a delivery failure must never break sending a message.
 *
 * Because it is fire-and-forget, a failed send has no caller to roll back: the
 * message row is already committed. Thread-addressed channels (GitHub) mark
 * that row pending at insert and move it to sent/failed once the provider
 * answers, so the inbox can show ticks instead of a silent drop. Visitor-facing
 * email still goes through a small bounded retry (see sendWithRetry) to convert
 * the common transient provider failure into a success rather than a log line
 * nobody reads. A send that exhausts the retries is still only logged.
 *
 *  - Visitor message  -> email the team only when no agent currently has a
 *    live stream (offline coverage). The in-app team bell for the same
 *    event rides the message.created event/hook pipeline instead (WO-3
 *    slice 5) — see notifyVisitorMessage's own doc.
 *  - Agent reply      -> email the visitor when they're reachable AND either
 *    offline OR on an EMAIL conversation. Presence gates the messenger surface
 *    only: on an email thread the mailbox IS the thread, so a live stream
 *    elsewhere is no evidence the reply was seen (see notifyAgentReply). An
 *    anonymous visitor with no captured address stays unreachable either way.
 */
import {
  db,
  eq,
  inArray,
  sql,
  or,
  gt,
  desc,
  and,
  isNull,
  ne,
  principal,
  user,
  conversations,
  conversationMessages,
  INTERACTIVE_BLOCK_KINDS,
} from '@/lib/server/db'
import {
  senderFrom,
  resolveConversationSender,
} from '@/lib/server/domains/channel-accounts/sender-resolver'
import { extractEmailAddress } from '@/lib/shared/email-recipients'
import { RateLimitError } from '@/lib/shared/errors'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import { SesEmailError } from '@quackback/email/ses'
import { incrementRateBucket, kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { createHash, randomUUID } from 'node:crypto'
import {
  agentReplyDisplayName,
  assembleOutboundThreading,
  EmailConfigError,
  ResendEmailError,
} from '@quackback/email'
import { recipientEmailLocale } from '@/lib/server/email/email-locale'
import { withEmailIdempotencyKey } from '@quackback/email/idempotency'
import type { EmailAttachment } from '@quackback/email'
import { getChannelDescriptor } from '@/lib/shared/channels'
import { requireChannelAdapter } from '@/lib/server/domains/channels'
import type { Conversation, ConversationAttachment } from '@/lib/server/db'
import type { ConversationId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import type { JSONContent } from '@tiptap/core'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'
import {
  hasTextLeaf,
  mentionDirectivesToText,
  mentionNodesToText,
  tiptapJsonToText,
} from '@/lib/server/markdown-tiptap'
import type { TiptapContent } from '@/lib/shared/db-types'
import { withEmailProxyHint } from '@/lib/server/content/email-image-proxy'
import { isPrincipalOnline, readAvailableAgentIds } from '@/lib/server/realtime/presence'
import { buildHookContext, type HookContext } from '@/lib/server/events/hook-context'
import { hookOrigins } from '@/lib/server/events/hook-origins'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'
import { truncate } from '@/lib/shared/utils/string'
import { resolveReplyRecipient } from './conversation.recipient'
import { deliverInboundNotification } from './conversation.inbound-notifications'
import {
  inboundReplyToAddress,
  isEmailInboundConfigured,
  mintOutboundMessageId,
  ownEmailDomains,
} from './conversation.email-channel'
import { currentMailSlug } from './conversation.mail-slug'
import {
  threadIdsForOutbound,
  recordOutboundEmail,
  recordEmailIdentity,
} from './conversation.email-store'
import {
  appendLinkedAttachmentsHtml,
  resolveEmailAttachments,
  type ResolveEmailAttachmentsOptions,
} from './conversation.email-attachments'
import { logger } from '@/lib/server/logger'
import { testOwnerOf } from '@/lib/server/test-data'
import { inScopeRecipients } from '@/lib/server/domains/notifications/recipient-scope'
import { conversationTestDelivery } from './conversation.test-delivery'

const log = logger.child({ component: 'conversation-notify' })

/**
 * A message's plain words, for the parts of an email that show text only (the
 * preview line, a quoted earlier message). A message written in the rich
 * composer stores markdown beside its doc, so the words come from the doc; a
 * message with no doc, or a doc with no text in it, is read as it was stored.
 * A teammate mention reads as `@Label` either way.
 */
function plainWordsOf(content: string, contentJson?: JSONContent | null): string {
  const doc = contentJson as TiptapContent | null | undefined
  return mentionDirectivesToText(doc && hasTextLeaf(doc) ? tiptapJsonToText(doc) : content)
}

const previewOf = (content: string, contentJson?: JSONContent | null) =>
  truncate(plainWordsOf(content, contentJson), 140)

/** Escape a plain-text string for safe interpolation into HTML text content. */
function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Wrap plain-text message content in escaped <p> paragraphs — blank lines split
 * paragraphs, single newlines become <br>. This is the body for a message with
 * no rich contentJson, and it carries the FULL text (not the truncated subject
 * preview) so the email recipient reads the whole message inline.
 */
function plaintextBodyHtml(content: string): string {
  const paragraphs = content
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  if (paragraphs.length === 0) return ''
  return paragraphs.map((p) => `<p>${escapeHtmlText(p).replace(/\r?\n/g, '<br>')}</p>`).join('')
}

/**
 * The full message body as sanitized HTML for the conversation email: the rich
 * `contentJson` rendered through the shared JSON→HTML serializer when present
 * (text nodes are HTML-escaped by the serializer), else the plain-text content
 * wrapped in escaped paragraphs. Empty when there's nothing to render, in which
 * case the template falls back to its truncated preview quote. A teammate
 * mention reads as `@Label` either way: an email has no use for the mention's
 * principal id.
 */
function messageBodyHtml(content: string, contentJson?: JSONContent | null): string {
  if (contentJson)
    return generateEmailContentHTML(withEmailProxyHint(mentionNodesToText(contentJson)))
  return plaintextBodyHtml(mentionDirectivesToText(content))
}

/**
 * The message body, plus whatever its attachments resolve to: real MIME parts
 * for the files that are safe to send inline and fit the per-email budget,
 * and the rest appended to the body as a plain "Attachments" links list (see
 * conversation.email-attachments). Attachment-free messages (the overwhelming
 * majority) pay only the cost of an early-return check.
 */
async function resolvedMessageBody(
  content: string,
  contentJson: JSONContent | null | undefined,
  attachments: ConversationAttachment[] | null | undefined,
  options?: ResolveEmailAttachmentsOptions
): Promise<{ bodyHtml: string; attachments: EmailAttachment[] }> {
  const base = messageBodyHtml(content, contentJson)
  const resolved = await resolveEmailAttachments(attachments, options)
  return {
    bodyHtml: appendLinkedAttachmentsHtml(base, resolved.linked),
    attachments: resolved.attachments,
  }
}

/**
 * Whether the visitor behind THIS conversation's current message is one the
 * team alert can vouch for: an identified session on our own surface
 * (messenger covers both the widget and the portal). False for an anonymous
 * visitor and for any correspondence channel (email, GitHub) — arrival there
 * says nothing about what the attached bytes actually are, so those files
 * reach the team alert as links only, never as real MIME (the `trustedSender`
 * resolveEmailAttachments takes — see conversation.email-attachments).
 */
async function isVerifiedVisitorSender(conversation: Conversation): Promise<boolean> {
  if (getChannelDescriptor(conversation.channel)?.surface === 'theirs') return false
  const [visitor] = await db
    .select({ type: principal.type })
    .from(principal)
    .where(eq(principal.id, conversation.visitorPrincipalId))
    .limit(1)
  return visitor?.type === 'user'
}

/**
 * Threading headers for a visitor-facing conversation email: a fresh
 * deterministic Message-ID plus the References chain of prior outbound ids
 * AND the customer's inbound Message-IDs (so the reply joins the thread they
 * started). In-Reply-To is the latest inbound id when one exists, else the
 * latest outbound. Absent when no sending domain is configured.
 */
async function outboundThreading(conversationId: ConversationId): Promise<{
  messageId?: string
  inReplyTo?: string
  references?: string[]
}> {
  const messageId = mintOutboundMessageId(conversationId)
  if (!messageId) return {}
  const thread = await threadIdsForOutbound(conversationId)
  return assembleOutboundThreading({
    messageId,
    outboundIds: thread.outbound,
    inboundIds: thread.inbound,
    mergedIds: thread.merged,
  })
}

async function loadQuotedPreviousMessage(
  conversationId: ConversationId
): Promise<{ date: Date; name: string; text: string } | null> {
  const rows = await db
    .select({
      content: conversationMessages.content,
      contentJson: conversationMessages.contentJson,
      createdAt: conversationMessages.createdAt,
      senderType: conversationMessages.senderType,
      name: user.name,
    })
    .from(conversationMessages)
    .leftJoin(principal, eq(conversationMessages.principalId, principal.id))
    .leftJoin(user, eq(principal.userId, user.id))
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        isNull(conversationMessages.deletedAt),
        eq(conversationMessages.isInternal, false),
        // System events are thread notices, not correspondence: never quote one.
        ne(conversationMessages.senderType, 'system')
      )
    )
    .orderBy(desc(conversationMessages.createdAt))
    .limit(2)

  const previous = rows[1]
  if (!previous?.content) return null
  const name = previous.name?.trim() || (previous.senderType === 'agent' ? 'Support' : 'Customer')
  return {
    date: previous.createdAt,
    name,
    text: plainWordsOf(previous.content, previous.contentJson),
  }
}

async function loadConversationMailContext(conversationId: ConversationId): Promise<{
  subject: string | null
  channel: Conversation['channel'] | undefined
}> {
  const [conv] = await db
    .select({
      subject: conversations.subject,
      channel: conversations.channel,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  return { subject: conv?.subject ?? null, channel: conv?.channel }
}

/**
 * Where a conversation email deep-links to for the VISITOR: the portal Support
 * thread when that surface is enabled, else the widget's `?c=` deep link. Pure
 * so the selection is unit-tested directly.
 */
export function visitorConversationLink(
  origins: SectionOrigins,
  conversationId: ConversationId,
  portalSupportEnabled: boolean
): string {
  const id = encodeURIComponent(conversationId)
  return portalSupportEnabled
    ? sectionUrl('support', `/support/${id}`, origins)
    : `${origins.primary}/widget/?c=${id}`
}

/** Resolve the visitor-facing conversation link with the current gate state. */
async function resolveVisitorConversationLink(
  ctx: HookContext,
  conversationId: ConversationId
): Promise<string> {
  const { isPortalSupportEnabled } = await import('@/lib/server/domains/settings/settings.support')
  return visitorConversationLink(hookOrigins(ctx), conversationId, await isPortalSupportEnabled())
}

/**
 * Email the team of a new visitor message when no agent is online to see it
 * live. The in-app team bell for the same event moved to the
 * `message.created` event/hook pipeline (WO-3 slice 5, notificationHook in
 * events/handlers/notification.ts) — this function is now email-only.
 */
export async function notifyVisitorMessage(opts: {
  conversation: Conversation
  content: string
  /** Rich message body (TipTap doc) rendered inline in the email, when present. */
  contentJson?: JSONContent | null
  authorName: string
  isFirstMessage: boolean
  /** The visitor's own attachments, carried on the team alert too. */
  attachments?: ConversationAttachment[]
}): Promise<void> {
  try {
    // The workspace turned the team's new message email off: nothing to work
    // out. The send checks the switch again, for a change made meanwhile.
    const { isEmailPurposeOn } =
      await import('@/lib/server/domains/settings/settings.email-switches')
    if (!(await isEmailPurposeOn('support.new_message'))) return

    // A test thread alerts only the teammate who owns its test customer.
    const testOwner = await testOwnerOf(opts.conversation.visitorPrincipalId)

    // Avoid email spam: email only when nobody who can see the conversation
    // is around to see it live. Presence is read once, counting only
    // teammates with a live inbox who are not set to Away: Away with a tab
    // open is not watching. Nobody around skips the check; otherwise only
    // those teammates are judged, so an agent who cannot see the
    // conversation never silences the teammates who can. An
    // unreadable presence store counts as someone online (no alert), so an
    // outage cannot turn every message into an email.
    //
    // Deliberate small skew: presence is checked at TWO different moments —
    // here, at request time, for the email; and again inside the notification
    // hook, at worker time, for the bell (its own anti-spam gate, over the
    // same in-scope recipients). Never try to unify them — the bell's check
    // intentionally runs later, off the request path.
    const online = await readAvailableAgentIds()
    if (online === null) return
    if (online.length > 0) {
      const watching = await inScopeRecipients(
        { kind: 'conversation', id: opts.conversation.id },
        online
      )
      if (watching.length > 0) return
    }

    const teammates = await db
      .select({
        principalId: principal.id,
        type: principal.type,
        role: principal.role,
        email: user.email,
        contactEmail: principal.contactEmail,
        name: user.name,
      })
      .from(principal)
      .leftJoin(user, eq(principal.userId, user.id))
      .where(
        and(
          eq(principal.type, 'user'),
          inArray(principal.role, ['admin', 'member']),
          testOwner ? eq(principal.id, testOwner) : undefined
        )
      )
    // Only the teammates whose scope holds the conversation, read by id:
    // `opts.conversation` is the row from before routing ran, so a first
    // message would otherwise miss the teammate routing just chose.
    const inScope = new Set(
      await inScopeRecipients(
        { kind: 'conversation', id: opts.conversation.id },
        teammates.map((t) => ({ id: t.principalId, type: t.type, role: t.role }))
      )
    )
    // Each teammate's own email settings: "Pause all email" and the New
    // message email switch (the same matrix key the bell for this message
    // rides). No stored preferences means the defaults, which allow it.
    const { batchGetNotificationPreferences } =
      await import('@/lib/server/domains/subscriptions/subscription.service')
    const { shouldNotify } = await import('@/lib/server/domains/subscriptions/notification-matrix')
    const visible = teammates.filter((t) => inScope.has(t.principalId))
    const prefs = await batchGetNotificationPreferences(visible.map((t) => t.principalId))
    const team = visible.filter((t) => {
      const own = prefs.get(t.principalId)
      return own ? shouldNotify(own, 'chat_message', 'email') : true
    })

    if (team.length === 0) return

    const body = previewOf(opts.content, opts.contentJson)

    // Email the team: no teammate who can see it is online to handle it live.
    const ctx = await buildHookContext()
    if (!ctx) return
    const ctaUrl = `${ctx.portalBaseUrl.replace(/\/$/, '')}/admin/inbox?i=${opts.conversation.id}`
    const { getEmailProvider, sendConversationMessageEmail } = await import('@quackback/email')
    const provider = getEmailProvider()
    const { teamThreadRootMessageId, mintTeamOutboundMessageId } =
      await import('@/lib/server/domains/conversation/conversation.email-channel')
    const teamRoot = teamThreadRootMessageId(opts.conversation.id)
    // Contact class: the only link is an /admin/inbox URL, which carries no
    // capability — the session does. So a teammate reachable only via their
    // contact address is correctly included, which the old truthiness filter
    // on the account address would have dropped.
    // Both address fields came back with the team query, so the recipient is
    // decided from rows already in hand rather than by a second round trip.
    const { contactRecipientFrom, mailContact } = await import('@/lib/server/email/recipient')
    const resolvedBody = await resolvedMessageBody(
      opts.content,
      opts.contentJson,
      opts.attachments,
      { trustedSender: await isVerifiedVisitorSender(opts.conversation) }
    )
    await Promise.allSettled(
      team
        .flatMap((t) => {
          const to = contactRecipientFrom({ accountEmail: t.email, contactEmail: t.contactEmail })
          return to ? [{ ...t, to }] : []
        })
        .map((t) => {
          // Prepare each message inside its slot. A pre-send retry keeps the
          // same Message-ID and language without querying the recipient again.
          let message: Omit<Parameters<typeof sendConversationMessageEmail>[0], 'to'> | undefined
          return deliverInboundNotification(provider, async () => {
            message ??= {
              i18n: await recipientEmailLocale({ principalId: t.principalId }),
              direction: 'visitor_message',
              purpose: 'support.new_message',
              senderName: opts.authorName,
              messagePreview: body,
              bodyHtml: resolvedBody.bodyHtml,
              attachments: resolvedBody.attachments,
              ctaUrl,
              workspaceName: ctx.workspaceName,
              logoUrl: ctx.logoUrl ?? undefined,
              isFirstMessage: opts.isFirstMessage,
              conversationSubject: opts.conversation.subject,
              messageId: mintTeamOutboundMessageId(opts.conversation.id) ?? undefined,
              inReplyTo: teamRoot ?? undefined,
              references: teamRoot ? [teamRoot] : undefined,
              conversationId: opts.conversation.id,
            }
            return mailContact(sendConversationMessageEmail, t.to, message)
          })
        })
    )
  } catch (err) {
    log.warn({ err }, 'notify visitor message failed')
  }
}

/**
 * Backoff before each RETRY of a conversation-email send, in milliseconds — so a
 * two-entry list means up to three attempts. Exported so tests can shrink it;
 * nothing else should read it.
 */
export const EMAIL_SEND_RETRY_DELAYS_MS = [2000, 4000]

/**
 * Has this error positively declared that re-sending reproduces it?
 *
 * Opt-in, and absence means "retry". Only a transport knows which of its own
 * failures are about the moment and which are about the message — a From on a
 * domain the provider is not authorized to send as is the same rejection every
 * time — so the transport says so and this honours it, without anything here
 * having to hold a per-provider error taxonomy.
 */
function declaresPermanentFailure(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'retryable' in err &&
    (err as { retryable: unknown }).retryable === false
  )
}

/**
 * Send with a small bounded retry. The email dispatch layer THROWS on any
 * provider error, and this whole path is fire-and-forget behind a `void` call
 * whose catch only logs — so without a retry a thirty-second provider blip
 * silently loses an agent's reply, while the message row is committed and the
 * thread renders it as sent.
 *
 * Retries by default rather than classifying which errors are transient. A
 * per-provider error taxonomy has to be hand-maintained and fails CLOSED: the
 * day the provider adds an error name, an allow-list quietly stops retrying it.
 * Two wasted calls on a genuinely terminal failure is by far the cheaper
 * mistake. The one exception is an error that declares its own permanence — a
 * transport saying "this message is wrong" rather than "not right now" — which
 * costs nothing to honour because the default stays retry for everything that
 * says nothing.
 *
 * The caller mints the threading headers ONCE, above this, so a Message-ID
 * minted per attempt cannot make a provider that errors after accepting deliver
 * two mails that neither dedupe in the client nor thread together. That holds
 * only on the transports where WE own the Message-ID. On one that generates its
 * own and rejects a caller-supplied header, every attempt necessarily carries a
 * different id, so the transport reopens that window whatever this loop does:
 * only the id of the attempt that RETURNS is recorded, and a mail delivered by
 * an earlier attempt is unroutable by Message-ID. Not retrying an error that
 * declares itself permanent is what narrows the window here, and what keeps a
 * duplicate merely a duplicate rather than a second conversation is the
 * plus-addressed Reply-To: it is per conversation, so it is identical on every
 * attempt and routes a reply to either copy into the same thread.
 */
async function sendWithRetry<T>(
  conversationId: ConversationId,
  send: () => Promise<T>
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send()
    } catch (err) {
      const delay = EMAIL_SEND_RETRY_DELAYS_MS[attempt]
      // Out of budget, or an error that has already told us a second attempt
      // reproduces it: rethrow so the caller's own catch logs it as a failed
      // notification, exactly as it did before retries existed.
      if (delay === undefined || declaresPermanentFailure(err)) throw err
      log.warn(
        { err, conversation_id: conversationId, attempt: attempt + 1 },
        'conversation email send failed; retrying'
      )
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

async function authenticatedInThread(
  conversationId: ConversationId,
  principalId: PrincipalId,
  address: string
) {
  const [message] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.principalId, principalId),
        eq(conversationMessages.senderType, 'visitor'),
        isNull(conversationMessages.deletedAt),
        sql`${conversationMessages.metadata}->>'authenticatedSender' = ${address}`
      )
    )
    .limit(1)
  return !!message
}

async function claimWorkflowEmail(batch: string, address: string, proven: boolean) {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const claim = batch + ':' + digest(address)
  const bucket = proven
    ? 'workflow-email:proven:' + digest(address)
    : 'workflow-email:unproven:' + digest(address.replace(/\+[^@]*(?=@)/, ''))

  // The claim and allowance commit together. A denied send spends neither.
  try {
    return await db.transaction(async (executor) => {
      if (!(await kvSetNx(claim, true, 86_400, { executor }))) return
      const { count, retryAfterSeconds } = await incrementRateBucket(
        { key: bucket, windowSeconds: 3600 },
        { executor }
      )
      if (count > (proven ? 20 : 3)) throw new RateLimitError(retryAfterSeconds)
      return { claim, bucket }
    })
  } catch (err) {
    if (!(err instanceof RateLimitError)) throw err
    log.info('workflow email rate capped')
  }
}

async function releaseWorkflowEmail({ claim, bucket }: { claim: string; bucket: string }) {
  // Only refund the window that admitted this claim, never a later hour.
  const workspace = currentWorkspaceNamespace()
  await db.execute(sql`
    WITH released AS (
      DELETE FROM kv_store WHERE workspace_key = ${workspace} AND key = ${claim}
      RETURNING expires_at - interval '24 hours' AS claimed_at
    )
    UPDATE rate_bucket SET count = count - 1 FROM released
    WHERE workspace_key = ${workspace} AND key = ${bucket}
      AND window_expires_at - interval '1 hour' <= released.claimed_at
  `)
}

/**
 * Send one visitor-facing conversation email (an agent reply or an agent-started
 * thread) and record its threading id + the recipient's channel identity, so a
 * future email reply routes back and cold inbound resolves the address to the
 * visitor. The two callers differ only in `direction`.
 */
export async function sendVisitorConversationEmail(opts: {
  conversationId: ConversationId
  visitorPrincipalId: PrincipalId
  recipient: string
  direction: 'agent_reply' | 'agent_started'
  /** See AgentMessageDeliveryCtx.offlineCopy. */
  offlineCopy?: boolean
  workflowBatch?: string
  senderName: string
  /** `senderName` is the support team's, not a person's: the From and the
   *  copy speak as the team, with no "X from" in front. */
  senderIsTeam?: boolean
  content: string
  /** Rich message body (TipTap doc) rendered inline in the email, when present. */
  contentJson?: JSONContent | null
  ctaUrl: string
  ctx: { workspaceName: string; logoUrl: string | null }
  channel?: Conversation['channel']
  attachments?: ConversationAttachment[]
}): Promise<void> {
  const delivery = await conversationTestDelivery(opts.conversationId)
  if (
    delivery.test &&
    (!delivery.recipient ||
      opts.recipient.toLowerCase() !== delivery.recipient.toLowerCase() ||
      (opts.channel && opts.channel !== 'email' && opts.channel !== 'messenger'))
  )
    return
  let useConversationSubject = true
  let recipient = opts.recipient
  if (opts.workflowBatch) {
    const address = extractEmailAddress(recipient)
    if (!address || address !== recipient.trim().toLowerCase()) return
    recipient = address
    const { getsAutomatedEmail } = await import('../principals/blocking')
    const { hasPausedAllEmail } = await import('../subscriptions/subscription.service')
    if (
      !(await getsAutomatedEmail(opts.visitorPrincipalId)) ||
      (await hasPausedAllEmail(opts.visitorPrincipalId))
    )
      return
    const { confirmedAccountEmail } = await import('./conversation.service')
    useConversationSubject =
      (await confirmedAccountEmail(opts.visitorPrincipalId)) === address ||
      (await authenticatedInThread(opts.conversationId, opts.visitorPrincipalId, address))
  }
  // Only advertise a reply address we can actually receive on, so a visitor's
  // email reply threads back into this conversation (inbound email channel).
  // The mail slug is what makes an address routable on a shared inbound domain;
  // when there is none to mint under, no address is emitted at all and the mail
  // goes out with the portal footer as its only route back.
  const replyTo = isEmailInboundConfigured()
    ? (inboundReplyToAddress(opts.conversationId, currentMailSlug()) ?? undefined)
    : undefined
  const threading = await outboundThreading(opts.conversationId)
  const mailCtx = await loadConversationMailContext(opts.conversationId)
  const channel = opts.channel ?? mailCtx.channel
  const descriptor = channel ? getChannelDescriptor(channel) : undefined
  const correspondence = descriptor?.surface === 'theirs'
  // The previous row can be part of this same batch.
  const quotedPrevious =
    correspondence && !opts.workflowBatch
      ? ((await loadQuotedPreviousMessage(opts.conversationId)) ?? undefined)
      : undefined
  // Reply from the thread's sender, else the address chosen for support in
  // settings (resolveSender has the order), else the platform default. A
  // thread keeps one sender, so it does not change identity on the way back.
  // Named after the agent and the address's sender name (else the workspace) on
  // every channel: a widget or messenger reply that reaches the customer's inbox
  // is still a person answering them, and an unnamed address reads as a robot.
  const resolved = await resolveConversationSender(opts.conversationId)
  // The visitor's language; the reply itself stays as the agent wrote it.
  const i18n = await recipientEmailLocale({ principalId: opts.visitorPrincipalId })
  const asAgent = (sendsAs: string) =>
    opts.senderIsTeam ? sendsAs : agentReplyDisplayName(opts.senderName, sendsAs, i18n)
  const from = senderFrom(resolved, opts.ctx.workspaceName, asAgent)
  const { sendConversationMessageEmail } = await import('@quackback/email')
  const resolvedBody = await resolvedMessageBody(opts.content, opts.contentJson, opts.attachments)
  // One key for every attempt of this send, opened outside the retry loop for
  // the same reason the threading is minted there: a provider that accepted an
  // attempt we saw fail then delivers the retry as the same message, not a
  // second one.
  const send = () =>
    sendConversationMessageEmail({
      to: recipient,
      i18n,
      direction: opts.direction,
      // The message itself, unless the caller marks it a cover for a customer
      // who left the chat. On a channel they write from (email) it never is.
      purpose: opts.workflowBatch
        ? 'support.workflow_message'
        : opts.offlineCopy && !correspondence
          ? 'support.offline_reply'
          : 'support.team_reply',
      senderName: opts.senderName,
      senderIsTeam: opts.senderIsTeam,
      // The truncated preview backs the subject/preheader; the full body is
      // carried by bodyHtml so the recipient reads the whole reply inline.
      messagePreview: previewOf(opts.content, opts.contentJson),
      bodyHtml: resolvedBody.bodyHtml,
      attachments: resolvedBody.attachments,
      ctaUrl: opts.ctaUrl,
      workspaceName: opts.ctx.workspaceName,
      logoUrl: opts.ctx.logoUrl ?? undefined,
      replyTo,
      from,
      // No resolved sender: the platform default, under the agent and workspace.
      fromDisplayName: from ? undefined : asAgent(opts.ctx.workspaceName),
      channel,
      conversationSubject: useConversationSubject ? mailCtx.subject : null,
      correspondence,
      quotedPrevious,
      conversationId: opts.conversationId,
      ...threading,
    })
  const sendWorkflow = async (batch: string) => {
    const claimed = await claimWorkflowEmail(batch, recipient, useConversationSubject)
    if (!claimed) return
    try {
      const result = await withEmailIdempotencyKey(batch + ':' + recipient, send)
      if (!result.sent) await releaseWorkflowEmail(claimed)
      return result
    } catch (err) {
      // A timeout or lost response can still mean the provider accepted it.
      if (
        err instanceof EmailConfigError ||
        ((err instanceof SesEmailError || err instanceof ResendEmailError) &&
          (err.status === 400 || err.status === 429))
      )
        await releaseWorkflowEmail(claimed)
      throw err
    }
  }
  const result = opts.workflowBatch
    ? await sendWorkflow(opts.workflowBatch)
    : await withEmailIdempotencyKey(`conversation-email:${randomUUID()}`, () =>
        sendWithRetry(opts.conversationId, send)
      )
  if (opts.workflowBatch && !result) return
  if (result?.reason === 'workspace_off') {
    // The workspace turned this email off: nothing went out, so there is no
    // id to record. The reply stays in the conversation.
    log.info(
      { conversation_id: opts.conversationId, direction: opts.direction },
      'conversation email off for this workspace'
    )
    return
  }
  if (result && result.sent === false) {
    log.warn(
      { conversation_id: opts.conversationId, direction: opts.direction, reason: result.reason },
      'conversation email not sent'
    )
    if (opts.workflowBatch) return
  }
  // Which Message-ID actually went out, which is not always the one we minted.
  // A transport that owns the header generates its own and reports it back, and
  // that reported id is the one a reply resolves against — not necessarily the
  // literal token it quotes, which the store reconciles. An explicit null means
  // it generated one it did not disclose, in which case there is nothing to
  // record and the plus-addressed Reply-To is the only route a reply has home.
  // Recording the minted id there would store an id that exists nowhere and
  // guarantee a miss.
  const outboundMessageId =
    result?.messageId === undefined ? threading.messageId : (result.messageId ?? undefined)
  await Promise.all([
    outboundMessageId
      ? recordOutboundEmail(outboundMessageId, opts.conversationId)
      : Promise.resolve(),
    delivery.test ? Promise.resolve() : recordEmailIdentity(recipient, opts.visitorPrincipalId),
  ])
}

/** Email exactly the blocks committed by this execution, in plan order. */
export async function notifyWorkflowMessages(
  conversationId: ConversationId,
  ids: ConversationMessageId[],
  workflowBatch: string,
  waiting: boolean
) {
  if (await kvGet('inbound-spam-check:' + conversationId)) return 3_000
  const [chat] = await db
    .select({
      channel: conversations.channel,
      status: conversations.status,
      closed: conversations.resolvedAt,
      read: conversations.visitorLastReadAt,
      held: conversations.inboundRoutingHeld,
      endReason: conversations.endReason,
      spam: conversations.spamReason,
      visitorPrincipalId: conversations.visitorPrincipalId,
      capturedEmail: conversations.visitorEmail,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
  if (!chat?.visitorPrincipalId || (chat.channel !== 'email' && chat.channel !== 'messenger'))
    return
  if (chat.held || chat.endReason === 'spam' || chat.spam) return
  const domain = chat.capturedEmail?.split('@')[1]?.toLowerCase()
  if (chat.channel === 'email' && domain && ownEmailDomains().has(domain)) return
  const { resolveEmailSwitches } = await import('../settings/settings.email-switches')
  const { readSettingsRow } = await import('../settings/settings.helpers')
  if (!resolveEmailSwitches(await readSettingsRow('fresh'))['support.workflow_message']) return
  const rows = await db
    .select({
      id: conversationMessages.id,
      createdAt: conversationMessages.createdAt,
      content: conversationMessages.content,
      contentJson: conversationMessages.contentJson,
      metadata: conversationMessages.metadata,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        inArray(conversationMessages.id, ids),
        isNull(conversationMessages.deletedAt),
        eq(conversationMessages.isInternal, false)
      )
    )
  const byId = new Map(rows.map((row) => [row.id, row]))
  const first = byId.get(ids[0]!)
  const last = byId.get(ids.at(-1)!)
  if (!first || !last || rows.length !== ids.length) return
  if (chat.status === 'closed' && (!chat.closed || chat.closed >= first.createdAt)) return
  const block = last.metadata?.block
  if (block && INTERACTIVE_BLOCK_KINDS.has(block.kind) && (!waiting || !block.waiting)) return
  const { humanReply } = await import('@/lib/server/messages/reply-rule')
  const [superseded] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        gt(conversationMessages.createdAt, first.createdAt),
        or(humanReply, eq(conversationMessages.senderType, 'visitor'))
      )
    )
    .limit(1)
  if (superseded) return
  const [trigger] = await db
    .select({
      automatic: sql<boolean>`${conversationMessages.metadata}->>'automaticMail' = 'true'`,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'visitor'),
        eq(conversationMessages.isInternal, false),
        sql`${conversationMessages.createdAt} <= ${first.createdAt.toISOString()}`
      )
    )
    .orderBy(desc(conversationMessages.createdAt), desc(conversationMessages.id))
    .limit(1)
  if (trigger?.automatic) return

  const parts: JSONContent[] = []
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
  for (const id of ids) {
    const row = byId.get(id)
    const block = row?.metadata?.block
    if (!row || !block || block.kind === 'csat') return
    const rich = row.contentJson?.content
    if (rich?.length) parts.push(...rich)
    else if (row.content) parts.push(paragraph(row.content))
    if (
      (block.kind === 'buttons' && rich?.length) ||
      (block.kind === 'collect' && block.fieldType === 'select')
    ) {
      for (const option of block.options ?? []) parts.push(paragraph('• ' + option.label))
    }
  }
  if (!parts.length) return
  // A hidden Messenger can keep its stream open. Only the primary
  // customer can read the thread there.
  const read = !!chat.read && chat.read >= last.createdAt
  const remaining = last.createdAt.getTime() + 300_000 - Date.now()
  const defer =
    chat.channel === 'messenger' &&
    !read &&
    remaining > 0 &&
    (await isPrincipalOnline(chat.visitorPrincipalId))
  const contentJson = { type: 'doc', content: parts }
  await notifyAgentReply({
    skipPrimary: read || defer,
    conversationId,
    ...chat,
    visitorPrincipalId: chat.visitorPrincipalId,
    content: plainWordsOf('', contentJson),
    contentJson,
    agentName: '',
    agentIsTeam: true,
    workflowBatch,
  })
  if (defer) return Math.min(60_000, remaining)
}

/**
 * Email an offline visitor when an agent replies. An identified visitor's
 * account email is preferred; an anonymous visitor is reachable only via the
 * pre-chat email they captured on the conversation.
 */
export async function notifyAgentReply(opts: {
  conversationId: ConversationId
  visitorPrincipalId: PrincipalId
  content: string
  /** Rich message body (TipTap doc) rendered inline in the email, when present. */
  contentJson?: JSONContent | null
  agentName: string
  /** `agentName` is the support team's (an API key's message): see AgentMessageDeliveryCtx. */
  agentIsTeam?: boolean
  /** Pre-chat email captured on the conversation, if any. */
  capturedEmail?: string | null
  /** The channel this conversation is currently conducted on. REQUIRED, not
   *  optional-with-a-default: a future caller that forgets it must fail to
   *  compile rather than silently default to 'messenger' and reinstate the
   *  presence-suppression bug this parameter exists to fix. */
  channel: Conversation['channel']
  workflowBatch?: string
  skipPrimary?: boolean
  /** The agent message being delivered; thread-addressed adapters stamp
   *  pending → sent/failed on this row. */
  messageId?: ConversationMessageId
  attachments?: ConversationAttachment[]
}): Promise<void> {
  try {
    // Presence gates the MESSENGER surface only. On an email conversation the
    // visitor's mailbox IS the thread, so a live SSE stream elsewhere (a portal
    // tab, the widget open on another page) is no evidence they will see this
    // reply — there the gate is an anti-spam optimisation, and here it simply
    // does not apply. Worst case an online email visitor gets the in-app copy
    // AND the mail, which is the right way round to be wrong: a duplicate beats
    // a silent drop.
    if (
      !opts.workflowBatch &&
      getChannelDescriptor(opts.channel)?.surface === 'ours' &&
      (await isPrincipalOnline(opts.visitorPrincipalId))
    )
      return

    const [visitor] = await db
      .select({ type: principal.type, email: user.email, contactEmail: principal.contactEmail })
      .from(principal)
      .leftJoin(user, eq(principal.userId, user.id))
      .where(eq(principal.id, opts.visitorPrincipalId))
      .limit(1)

    const delivery = await conversationTestDelivery(opts.conversationId)
    if (delivery.test && opts.channel !== 'email' && opts.channel !== 'messenger') return
    const recipient = delivery.test
      ? delivery.recipient
      : resolveReplyRecipient(visitor, visitor?.contactEmail, opts.capturedEmail)
    if (delivery.test && !recipient) return
    // On a customer ticket's conversation this email is the customer's only
    // copy of the reply (the ticket reply email leaves them out), so it keeps
    // the ticket's email settings: "Ticket replies" off or "Stop watching"
    // means no email. A thread-addressed channel still posts: that is the
    // thread itself, not an email about it.
    const ticketEmail = delivery.test
      ? null
      : await import('@/lib/server/domains/tickets/ticket-reply-email')
    const ticketId = ticketEmail
      ? await ticketEmail.requesterTicketForConversation(
          opts.conversationId,
          opts.visitorPrincipalId
        )
      : null
    const wanted =
      !ticketEmail ||
      !ticketId ||
      (await ticketEmail.requesterWantsReplyEmail(ticketId, opts.visitorPrincipalId))
    if (!wanted) {
      log.debug(
        { conversation_id: opts.conversationId, ticket_id: ticketId },
        'agent reply email off by the ticket settings'
      )
    } else if (!recipient) {
      // The visitor is unreachable — surface it instead of dropping silently
      // (the inbox can flag conversations with no reply-to address). `channel`
      // discriminates the two severities: on messenger the widget's unread
      // badge still carries the reply, on email nothing does and it is lost.
      // No early return: on a group thread the participants may still be
      // reachable even when the primary visitor is not.
      log.warn(
        { conversation_id: opts.conversationId, channel: opts.channel },
        'agent reply undeliverable (no email)'
      )
    }

    const ctx = await buildHookContext()
    if (!ctx) return
    // Deep-link to the visitor's conversation surface (portal Support thread
    // when enabled, else the widget messenger view). The thread is surfaced from
    // the visitor's own session (or a re-identify in the host app), so the URL
    // only navigates — it carries no capability of its own.
    const ctaUrl = await resolveVisitorConversationLink(ctx, opts.conversationId)
    const agentName = opts.workflowBatch ? ctx.workspaceName : opts.agentName
    const adapter = requireChannelAdapter(opts.channel)
    const threadAddressed = getChannelDescriptor(opts.channel)?.addressing === 'thread'
    let failure: unknown
    if ((!opts.skipPrimary && recipient && wanted) || threadAddressed) {
      try {
        await adapter.deliverAgentMessage({
          conversationId: opts.conversationId,
          messageId: opts.messageId,
          visitorPrincipalId: opts.visitorPrincipalId,
          content: opts.content,
          contentJson: opts.contentJson,
          agentName,
          workflowBatch: opts.workflowBatch,
          senderIsTeam: opts.agentIsTeam,
          recipient: recipient ?? '',
          ctaUrl,
          workspaceName: ctx.workspaceName,
          logoUrl: ctx.logoUrl,
          direction: 'agent_reply',
          // On the customer's ticket this is their only copy of the reply.
          offlineCopy: !ticketId,
          attachments: opts.attachments,
        })
      } catch (err) {
        if (!opts.workflowBatch || delivery.test) throw err
        failure = err
      }
    }

    if (delivery.test) return

    // Group thread (§4.8): every added customer receives the reply too. One
    // participant's failure never eats the primary send (already delivered
    // above) nor the remaining participants. Participants always get the mail
    // — they have no widget session of their own on this thread, so their
    // mailbox IS the thread regardless of presence.
    try {
      const { listParticipantReplyRecipients } = await import('./conversation-participant.service')
      const participants = await listParticipantReplyRecipients(
        opts.conversationId,
        opts.visitorPrincipalId,
        recipient
      )
      for (const participant of participants) {
        try {
          await adapter.deliverAgentMessage({
            conversationId: opts.conversationId,
            messageId: opts.messageId,
            visitorPrincipalId: participant.principalId,
            content: opts.content,
            contentJson: opts.contentJson,
            agentName,
            workflowBatch: opts.workflowBatch,
            senderIsTeam: opts.agentIsTeam,
            recipient: participant.email,
            ctaUrl,
            workspaceName: ctx.workspaceName,
            logoUrl: ctx.logoUrl,
            direction: 'agent_reply',
            attachments: opts.attachments,
          })
        } catch (err) {
          failure ??= err
          log.warn(
            { err, conversation_id: opts.conversationId, principal_id: participant.principalId },
            'participant reply email failed'
          )
        }
      }
      if (opts.workflowBatch && failure) throw failure
    } catch (err) {
      if (opts.workflowBatch) throw err
      log.warn({ err, conversation_id: opts.conversationId }, 'participant reply fan-out failed')
    }
  } catch (err) {
    if (opts.workflowBatch) throw err
    log.warn({ err, conversation_id: opts.conversationId }, 'notify agent reply failed')
  }
}

/**
 * Email the first message of an agent-STARTED conversation. Unlike a reply,
 * this always sends — a brand-new outbound conversation's recipient is, by
 * definition, not sitting in the thread, so presence is never consulted. The
 * service validated a deliverable email before creating the conversation; a
 * send failure here logs and never rolls the conversation back.
 */
export async function notifyConversationStarted(opts: {
  conversationId: ConversationId
  visitorPrincipalId: PrincipalId
  content: string
  /** Rich message body (TipTap doc) rendered inline in the email, when present. */
  contentJson?: JSONContent | null
  agentName: string
  /** `agentName` is the support team's (an API key's message): see AgentMessageDeliveryCtx. */
  agentIsTeam?: boolean
  messageId?: ConversationMessageId
  attachments?: ConversationAttachment[]
}): Promise<void> {
  try {
    const [visitor] = await db
      .select({ type: principal.type, email: user.email, contactEmail: principal.contactEmail })
      .from(principal)
      .leftJoin(user, eq(principal.userId, user.id))
      .where(eq(principal.id, opts.visitorPrincipalId))
      .limit(1)

    const delivery = await conversationTestDelivery(opts.conversationId)
    const recipient = delivery.test
      ? delivery.recipient
      : resolveReplyRecipient(visitor, visitor?.contactEmail, null)
    const mailCtx = await loadConversationMailContext(opts.conversationId)
    const channel = mailCtx.channel ?? 'messenger'
    if (delivery.test && (!recipient || (channel !== 'email' && channel !== 'messenger'))) return
    const threadAddressed = getChannelDescriptor(channel)?.addressing === 'thread'
    if (!recipient && !threadAddressed) {
      log.warn(
        { conversation_id: opts.conversationId },
        'outbound message undeliverable (no email)'
      )
      return
    }

    const ctx = await buildHookContext()
    if (!ctx) return
    const ctaUrl = await resolveVisitorConversationLink(ctx, opts.conversationId)
    await requireChannelAdapter(channel).deliverAgentMessage({
      conversationId: opts.conversationId,
      messageId: opts.messageId,
      visitorPrincipalId: opts.visitorPrincipalId,
      content: opts.content,
      contentJson: opts.contentJson,
      agentName: opts.agentName,
      senderIsTeam: opts.agentIsTeam,
      recipient: recipient ?? '',
      ctaUrl,
      workspaceName: ctx.workspaceName,
      logoUrl: ctx.logoUrl,
      direction: 'agent_started',
      attachments: opts.attachments,
    })
  } catch (err) {
    log.warn({ err }, 'notify conversation started failed')
  }
}

/**
 * Email a dedicated CSAT rating-request when a workflow's `request_csat`
 * block posts on a conversation whose active channel is EMAIL
 * (`conversations.channel === 'email'` — set only for a cold-inbound email
 * conversation, conversation.email-cold-inbound.ts, and PROMOTED onto any thread
 * whose customer replies by mail — see sendVisitorMessage's channel write). The
 * in-app emoji row is inert in an email client,
 * so this sends a parallel email with real, one-click emoji links
 * (packages/email's csat-request template) — action.executor.ts's send_block
 * csat case calls this (via a dynamic import, to keep the rarely-hit path out
 * of that module's static graph) right after posting the block in-app.
 *
 * Reuses this module's own "email the visitor offline" recipient resolution
 * (the same principal/user join + resolveReplyRecipient every notify*
 * function above uses) rather than a separate lookup living in the workflows
 * domain. `promptText` is the block's already-interpolated body, pre-rendered
 * to plain text by the caller (action.executor.ts owns the TipTap ->
 * text conversion for every block kind already; this module has no other
 * reason to depend on that).
 *
 * Best-effort by design, same contract as every other notify* function here:
 * a failure (no deliverable recipient, an email provider outage, ...) must
 * never fail the block send that already posted in-app, so every failure is
 * caught and logged rather than propagated.
 */
export async function notifyCsatRequestEmail(
  conversationId: ConversationId,
  promptText: string
): Promise<void> {
  try {
    const [conv] = await db
      .select({
        channel: conversations.channel,
        visitorPrincipalId: conversations.visitorPrincipalId,
        subject: conversations.subject,
      })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1)
    if (
      !conv ||
      !conv.visitorPrincipalId ||
      getChannelDescriptor(conv.channel)?.surface !== 'theirs'
    )
      return
    const visitorPrincipalId = conv.visitorPrincipalId
    const { getsAutomatedEmail } = await import('@/lib/server/domains/principals/blocking')
    if (!(await getsAutomatedEmail(visitorPrincipalId))) return

    const [visitor] = await db
      .select({ type: principal.type, email: user.email, contactEmail: principal.contactEmail })
      .from(principal)
      .leftJoin(user, eq(principal.userId, user.id))
      .where(eq(principal.id, visitorPrincipalId))
      .limit(1)
    const recipient = resolveReplyRecipient(visitor, visitor?.contactEmail, null)
    const threadAddressed = getChannelDescriptor(conv.channel)?.addressing === 'thread'
    if (!recipient && !threadAddressed) return
    // An automated request, so "Pause all email" holds the email back. A
    // thread-addressed channel posts in the thread itself, which is not email.
    if (!threadAddressed) {
      const { hasPausedAllEmail } =
        await import('@/lib/server/domains/subscriptions/subscription.service')
      if (await hasPausedAllEmail(visitorPrincipalId)) return
    }

    const ctx = await buildHookContext()
    if (!ctx) return

    const { mintCsatEmailToken } = await import('./csat-email-token')
    const token = mintCsatEmailToken(conversationId, visitorPrincipalId)
    const base = `${ctx.portalBaseUrl.replace(/\/$/, '')}/csat?token=${encodeURIComponent(token)}`
    const ratingUrls = [1, 2, 3, 4, 5].map((r) => `${base}&rating=${r}`) as [
      string,
      string,
      string,
      string,
      string,
    ]

    await requireChannelAdapter(conv.channel).deliverCsatRequest({
      conversationId,
      visitorPrincipalId,
      recipient: recipient ?? '',
      promptText,
      ratingUrls,
      workspaceName: ctx.workspaceName,
      logoUrl: ctx.logoUrl,
      conversationSubject: conv.subject ?? null,
    })
  } catch (err) {
    log.warn({ err, conversationId }, 'csat request email failed')
  }
}
