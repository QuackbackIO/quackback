import { db, eq, conversations, principal, user } from '@/lib/server/db'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import { resolveReplyRecipient } from './conversation.recipient'
import { conversationEnvelope, recordSent } from './conversation.email-envelope'
import { visitorConversationLink } from './conversation.notify'
import { buildHookContext } from '@/lib/server/events/hook-context'
import { hookOrigins } from '@/lib/server/events/hook-origins'
import { logger } from '@/lib/server/logger'
import { ensureEmailLogSink } from '@/lib/server/email/email-log.sink'
import { claimCloseEmailRatingAsk, releaseRatingAsk } from './csat-request.service'
import { getsAutomatedEmail } from '@/lib/server/domains/principals/blocking'

const log = logger.child({ component: 'conversation-notify-closed' })

/**
 * Visitor-facing close mail for the email channel. Called only through the
 * email adapter's deliverLifecycleEvent.
 */
export async function notifyConversationClosed(opts: {
  conversationId: ConversationId
  variant: 'closed' | 'auto_closed'
  closerPrincipalId?: PrincipalId | null
}): Promise<void> {
  try {
    ensureEmailLogSink()
    const [conv] = await db
      .select({
        id: conversations.id,
        channel: conversations.channel,
        subject: conversations.subject,
        visitorPrincipalId: conversations.visitorPrincipalId,
        visitorEmail: conversations.visitorEmail,
        endReason: conversations.endReason,
      })
      .from(conversations)
      .where(eq(conversations.id, opts.conversationId))
      .limit(1)
    if (!conv?.visitorPrincipalId) return
    if (conv.endReason === 'spam') return
    if (opts.closerPrincipalId && opts.closerPrincipalId === conv.visitorPrincipalId) return
    if (!(await getsAutomatedEmail(conv.visitorPrincipalId))) return

    const [visitor] = await db
      .select({ type: principal.type, email: user.email, contactEmail: principal.contactEmail })
      .from(principal)
      .leftJoin(user, eq(principal.userId, user.id))
      .where(eq(principal.id, conv.visitorPrincipalId))
      .limit(1)
    const recipient = resolveReplyRecipient(visitor, visitor?.contactEmail, conv.visitorEmail)
    if (!recipient) return
    // An automated notice, so "Pause all email" holds it back.
    const { hasPausedAllEmail } =
      await import('@/lib/server/domains/subscriptions/subscription.service')
    if (await hasPausedAllEmail(conv.visitorPrincipalId)) return

    const ctx = await buildHookContext()
    if (!ctx) return

    const { isPortalSupportEnabled } =
      await import('@/lib/server/domains/settings/settings.support')
    const ctaUrl = visitorConversationLink(
      hookOrigins(ctx),
      opts.conversationId,
      await isPortalSupportEnabled()
    )

    // Automated mail goes under the address's sender name, else the workspace's.
    // Rating links ride the close email when it claims this close's one rating
    // ask: not when the conversation is rated, a rating email went out, or a
    // workflow's rating step already asked during this close (csat-request.service).
    // A switched-off closing message is still handed to the send, which logs it
    // as skipped, but it never goes out, so it leaves the ask to a workflow.
    const { isEmailPurposeOn } =
      await import('@/lib/server/domains/settings/settings.email-switches')
    const [envelope, closingMessageOn] = await Promise.all([
      conversationEnvelope(opts.conversationId, ctx.workspaceName),
      isEmailPurposeOn('support.closing_message'),
    ])
    const ratingAsk = closingMessageOn ? await claimCloseEmailRatingAsk(opts.conversationId) : null
    let ratingUrls: [string, string, string, string, string] | undefined
    if (ratingAsk) {
      const { mintCsatEmailToken } = await import('./csat-email-token')
      const token = mintCsatEmailToken(opts.conversationId, conv.visitorPrincipalId)
      const base = `${ctx.portalBaseUrl.replace(/\/$/, '')}/csat?token=${encodeURIComponent(token)}`
      ratingUrls = [1, 2, 3, 4, 5].map((r) => `${base}&rating=${r}`) as [
        string,
        string,
        string,
        string,
        string,
      ]
    }

    const { sendConversationClosedEmail } = await import('@quackback/email')
    const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
    const result = await sendConversationClosedEmail({
      to: recipient,
      i18n: await recipientEmailLocale({ principalId: conv.visitorPrincipalId }),
      workspaceName: ctx.workspaceName,
      variant: opts.variant,
      conversationSubject: conv.subject ?? undefined,
      viewUrl: ctaUrl,
      ratingUrls,
      ...envelope,
      conversationId: opts.conversationId,
    }).catch(async (err: unknown) => {
      if (ratingAsk) await releaseRatingAsk(ratingAsk)
      throw err
    })
    // An email that did not go out asked nobody: give the ask back.
    if (ratingAsk && !result.sent) await releaseRatingAsk(ratingAsk)
    await recordSent(opts.conversationId, envelope.messageId, result)
  } catch (err) {
    log.warn({ err, conversationId: opts.conversationId }, 'notify conversation closed failed')
  }
}
