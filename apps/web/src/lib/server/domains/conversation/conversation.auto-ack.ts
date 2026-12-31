/**
 * Cold-inbound auto-acknowledgement. Default off. Loop-guarded: never ack an
 * auto-submitted / bulk / list / own-domain message, and cap per sender.
 */
import { incrementBucket } from '@/lib/server/utils/rate-bucket'
import { logger } from '@/lib/server/logger'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import type { ParsedInboundEmail } from './conversation.email-inbound'
import { ownEmailDomains } from './conversation.email-channel'
import { normalizeSenderAddress } from './conversation.email-inbound'
import { deliverInboundNotification } from './conversation.inbound-notifications'

const log = logger.child({ component: 'conversation-auto-ack' })

const ACK_WINDOW_SECONDS = 3600
const ACK_MAX = 2

export type AutoAckRefusal =
  | 'disabled'
  | 'auto_submitted'
  | 'precedence'
  | 'list'
  | 'own_domain'
  | 'no_sender'
  | 'rate_capped'
  | 'email_paused'

export function evaluateAutoAckGuards(
  parsed: ParsedInboundEmail,
  env: NodeJS.ProcessEnv = process.env
): AutoAckRefusal | null {
  const auto = parsed.autoSubmitted?.trim().toLowerCase()
  if (auto && auto !== 'no') return 'auto_submitted'

  const precedence = parsed.precedence?.trim().toLowerCase()
  if (precedence === 'bulk' || precedence === 'list' || precedence === 'junk') {
    return 'precedence'
  }
  if (parsed.hasListHeaders) return 'list'

  const sender = normalizeSenderAddress(parsed.from)
  if (!sender) return 'no_sender'

  const domain = sender.split('@')[1]?.toLowerCase()
  if (domain && ownEmailDomains(env).has(domain)) return 'own_domain'

  return null
}

export async function assertAutoAckRate(senderEmail: string): Promise<boolean> {
  const spec = { key: `email:auto-ack:${senderEmail}`, windowSeconds: ACK_WINDOW_SECONDS }
  const { count } = await incrementBucket(spec)
  if (count !== null && count > ACK_MAX) return false
  return true
}

/** Opening a thread queues two independent triggers. Let them finish before
 * sending a generic receipt. If dispatch stalls, skip the best-effort receipt
 * rather than race a later workflow reply. The ingest does not await this. */
async function workflowHandlesOpening(conversationId: ConversationId) {
  const { isEmailPurposeOn } = await import('../settings/settings.email-switches')
  if (!(await isEmailPurposeOn('support.workflow_message'))) return false
  const { db, eq, and, events, conversationMessages, sql, workflows } =
    await import('@/lib/server/db')
  const opening = await db
    .select({ id: events.eventId })
    .from(events)
    .where(
      and(
        eq(events.entityId, conversationId),
        sql`exists (select 1 from ${workflows} where ${workflows.status} = 'live'
          and ${workflows.deletedAt} is null and ${workflows.triggerType} = ${events.type})`,
        sql`(${events.type} = 'conversation.created' or (${events.type} = 'message.created' and ${events.payload}->>'isFirstMessage' = 'true'))`
      )
    )
  if (opening.length) {
    const { pendingWorkflowEvents } = await import('../workflows/workflow-assistant-turn')
    let pending = opening.map((row) => row.id)
    for (let attempt = 0; pending.length; attempt++) {
      pending = await pendingWorkflowEvents(db, pending)
      if (!pending.length) break
      if (attempt >= 18) return true
      await new Promise((resolve) => setTimeout(resolve, Math.min(150 * 2 ** attempt, 2000)))
    }
  }
  const [reply] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        sql`${conversationMessages.metadata} #>> '{block,kind}' <> 'csat'`
      )
    )
    .limit(1)
  return !!reply
}

export async function maybeSendColdInboundAck(opts: {
  parsed: ParsedInboundEmail
  conversationId: ConversationId
  conversationSubject: string | null
  /** The person the sender's address resolved to, whose "Pause all email"
   *  holds the acknowledgement back. */
  senderPrincipalId?: PrincipalId
}): Promise<AutoAckRefusal | 'sent' | 'skipped'> {
  const { getEmailAutoAck } = await import('@/lib/server/domains/settings/settings.email-auto-ack')
  const setting = await getEmailAutoAck()
  if (!setting.enabled) return 'disabled'

  const guard = evaluateAutoAckGuards(opts.parsed)
  if (guard) {
    log.info({ reason: guard }, 'auto-ack suppressed')
    return guard
  }

  const sender = normalizeSenderAddress(opts.parsed.from)
  if (!sender) return 'no_sender'
  if (opts.senderPrincipalId && (await workflowHandlesOpening(opts.conversationId)))
    return 'skipped'
  if (!(await assertAutoAckRate(sender))) {
    log.info({ reason: 'rate_capped' }, 'auto-ack suppressed')
    return 'rate_capped'
  }
  // An automated acknowledgement, so the sender's "Pause all email" holds it
  // back when they are someone we already know.
  const { hasPausedAllEmail } =
    await import('@/lib/server/domains/subscriptions/subscription.service')
  if (opts.senderPrincipalId && (await hasPausedAllEmail(opts.senderPrincipalId))) {
    log.info({ reason: 'email_paused' }, 'auto-ack suppressed')
    return 'email_paused'
  }

  try {
    const { getEmailProvider, sendConversationAutoAckEmail } = await import('@quackback/email')
    const { inboundReplyToAddress, mintOutboundMessageId } =
      await import('./conversation.email-channel')
    const { currentMailSlug } = await import('./conversation.mail-slug')
    const { typedAddressRecipient } = await import('@/lib/server/email/recipient')
    const { recordSent } = await import('./conversation.email-envelope')
    const { requireSettings } = await import('@/lib/server/domains/settings/settings.helpers')
    const { senderFrom, resolveConversationSender } =
      await import('@/lib/server/domains/channel-accounts/sender-resolver')
    const org = await requireSettings()
    const workspaceName = org.name ?? 'Support'
    const to = typedAddressRecipient(sender)
    if (!to) return 'no_sender'
    const replyTo = inboundReplyToAddress(opts.conversationId, currentMailSlug())
    const inboundId = opts.parsed.messageId
    const minted = mintOutboundMessageId(opts.conversationId) ?? undefined
    // Usually the thread's first outbound email, so this is also the call that
    // fixes the address every later reply on it sends from. Automated mail
    // speaks as the address's sender name (else the workspace), not as any one
    // teammate.
    const resolved = await resolveConversationSender(opts.conversationId)
    const from = senderFrom(resolved, workspaceName)
    const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
    // A missing SMTP greeting can be retried before any message is sent.
    // Reuse the envelope and count this once toward the sender's hourly cap.
    const message = {
      to,
      i18n: await recipientEmailLocale({ principalId: opts.senderPrincipalId, email: sender }),
      workspaceName,
      conversationSubject: opts.conversationSubject,
      replyTo: replyTo ?? undefined,
      from,
      messageId: minted,
      inReplyTo: inboundId ?? undefined,
      references: inboundId ? [inboundId] : undefined,
      conversationId: opts.conversationId,
    }
    const result = await deliverInboundNotification(getEmailProvider(), () =>
      sendConversationAutoAckEmail(message)
    )
    await recordSent(opts.conversationId, minted, result)
    return 'sent'
  } catch (err) {
    log.warn({ err }, 'auto-ack send failed')
    return 'skipped'
  }
}
