import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationId, PrincipalId } from '@quackback/ids'

const sendConversationClosedEmail = vi.fn(async (_opts: unknown) => ({ sent: true }))
const enforceEmailBudget = vi.fn(async () => undefined)
const buildHookContext = vi.fn(async () => ({
  workspaceName: 'Acme',
  portalBaseUrl: 'https://acme.example.com',
  logoUrl: null,
}))
const isCsatAlreadyRequested = vi.fn(async (_id: unknown) => false)
const claimCloseEmailRatingAsk = vi.fn(async (_id: unknown): Promise<string | null> => 'claim-1')
const releaseRatingAsk = vi.fn(async (_claim: unknown) => undefined)
const isEmailPurposeOn = vi.fn(async (_id: unknown) => true)
let limitQueue: Array<Array<Record<string, unknown>>> = []

// Nobody here is blocked. Holding mail back from a blocked person runs over
// real rows in events/__tests__/blocked-person-email.db.test.ts.
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  getsAutomatedEmail: async () => true,
}))
vi.mock('@quackback/email', () => ({
  sendConversationClosedEmail: (opts: unknown) => sendConversationClosedEmail(opts),
}))

vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceEmailBudget: () => enforceEmailBudget(),
  emailBudgetAvailable: async () => {
    try {
      await enforceEmailBudget()
      return true
    } catch {
      return false
    }
  },
}))

vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: () => buildHookContext(),
}))

vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isPortalSupportEnabled: async () => false,
}))

vi.mock('../conversation.email-channel', () => ({
  isEmailInboundConfigured: () => false,
  inboundReplyToAddress: () => null,
  mintOutboundMessageId: () => undefined,
}))

vi.mock('../conversation.email-store', () => ({
  threadIdsForOutbound: async () => ({ inbound: [], outbound: [], merged: [] }),
  recordOutboundEmail: async () => undefined,
}))

vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveConversationFrom: async () => null,
  resolveConversationSender: async () => null,
  senderFrom: () => undefined,
}))

vi.mock('@/lib/server/email/email-log.sink', () => ({
  ensureEmailLogSink: () => undefined,
}))

vi.mock('../csat-request.service', () => ({
  isCsatAlreadyRequested: (id: unknown) => isCsatAlreadyRequested(id),
  claimCloseEmailRatingAsk: (id: unknown) => claimCloseEmailRatingAsk(id),
  releaseRatingAsk: (claim: unknown) => releaseRatingAsk(claim),
}))

vi.mock('@/lib/server/domains/settings/settings.email-switches', () => ({
  isEmailPurposeOn: (id: unknown) => isEmailPurposeOn(id),
}))

// Nobody here paused all email. Holding automated email back for someone who
// did runs over real rows in conversation/__tests__/paused-email.db.test.ts.
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  hasPausedAllEmail: async () => false,
}))
vi.mock('../csat-email-token', () => ({
  mintCsatEmailToken: () => 'csat-token',
}))

vi.mock('@/lib/server/db', async (importOriginal) => {
  function chain(): Record<string, unknown> {
    const c: Record<string, unknown> = {}
    c.from = () => c
    c.leftJoin = () => c
    c.where = () => c
    c.limit = async () => (limitQueue.length ? limitQueue.shift()! : [])
    return c
  }
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: { select: () => chain() },
  }
})

import { notifyConversationClosed } from '../conversation.notify-closed'

beforeEach(() => {
  vi.clearAllMocks()
  isCsatAlreadyRequested.mockResolvedValue(false)
  claimCloseEmailRatingAsk.mockResolvedValue('claim-1')
  isEmailPurposeOn.mockResolvedValue(true)
  limitQueue = []
  sendConversationClosedEmail.mockResolvedValue({ sent: true })
  enforceEmailBudget.mockResolvedValue(undefined)
})

describe('notifyConversationClosed', () => {
  it('sends a resolved close email for an email-channel conversation', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(sendConversationClosedEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationClosedEmail.mock.calls[0][0]).toMatchObject({
      to: 'priya@x.com',
      variant: 'closed',
      conversationSubject: 'Billing',
      conversationId: 'conversation_1',
    })
    expect(claimCloseEmailRatingAsk).toHaveBeenCalledWith('conversation_1')
    expect(releaseRatingAsk).not.toHaveBeenCalled()
    const ratingUrls = (sendConversationClosedEmail.mock.calls[0][0] as { ratingUrls?: string[] })
      .ratingUrls
    expect(ratingUrls).toHaveLength(5)
    expect(ratingUrls?.[4]).toBe('https://acme.example.com/csat?token=csat-token&rating=5')
  })

  it('leaves the platform address to be named for the workspace when no address resolves', async () => {
    // The email package names the platform address for `workspaceName`
    // (platform-display-name.test.ts), so nothing here names it again.
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    const call = sendConversationClosedEmail.mock.calls[0][0] as Record<string, unknown>
    expect(call.from).toBeUndefined()
    expect(call.workspaceName).toBe('Acme')
    expect('fromDisplayName' in call).toBe(false)
  })

  it('is invoked through the email adapter lifecycle seam', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]

    const { emailAdapter } = await import('@/lib/server/domains/channels/email')
    await emailAdapter.deliverLifecycleEvent('auto_closed', {
      conversationId: 'conversation_1' as ConversationId,
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(sendConversationClosedEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationClosedEmail.mock.calls[0][0]).toMatchObject({
      variant: 'auto_closed',
      conversationId: 'conversation_1',
    })
  })

  it('skips spam-filtered conversations', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Spam',
          visitorPrincipalId: 'principal_v',
          visitorEmail: 'a@x.com',
          endReason: 'spam',
        },
      ],
    ]

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
    })

    expect(sendConversationClosedEmail).not.toHaveBeenCalled()
  })

  it('skips when the visitor closed the thread', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Hi',
          visitorPrincipalId: 'principal_v',
          visitorEmail: 'a@x.com',
          endReason: null,
        },
      ],
    ]

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_v' as PrincipalId,
    })

    expect(sendConversationClosedEmail).not.toHaveBeenCalled()
  })

  it('omits CSAT when this close was already asked, or the conversation rated', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]
    claimCloseEmailRatingAsk.mockResolvedValue(null)

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(sendConversationClosedEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationClosedEmail.mock.calls[0][0]).toMatchObject({
      conversationId: 'conversation_1',
    })
    expect(
      (sendConversationClosedEmail.mock.calls[0][0] as { ratingUrls?: unknown }).ratingUrls
    ).toBeUndefined()
  })

  it('carries rating links when only an unanswered csat block from an earlier close sits in the thread', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]
    // The thread holds a csat block from an earlier close, but no rating and
    // no rating email: the workflow asks are already blocked, the close email
    // still claims this close's ask.
    isCsatAlreadyRequested.mockResolvedValue(true)

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    const { ratingUrls } = sendConversationClosedEmail.mock.calls[0][0] as {
      ratingUrls?: string[]
    }
    expect(ratingUrls).toHaveLength(5)
    expect(ratingUrls?.[4]).toContain('rating=5')
  })

  it('a switched-off closing message does not take the rating ask', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]
    isEmailPurposeOn.mockResolvedValue(false)

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(isEmailPurposeOn).toHaveBeenCalledWith('support.closing_message')
    expect(claimCloseEmailRatingAsk).not.toHaveBeenCalled()
    // The send still runs, so it can log the email as skipped; it carries no links.
    expect(
      (sendConversationClosedEmail.mock.calls[0][0] as { ratingUrls?: unknown }).ratingUrls
    ).toBeUndefined()
  })

  it('gives the rating ask back when the close email does not go out', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]
    sendConversationClosedEmail.mockResolvedValue({ sent: false })

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(releaseRatingAsk).toHaveBeenCalledWith('claim-1')
  })

  it('gives the rating ask back when sending the close email fails', async () => {
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]
    sendConversationClosedEmail.mockRejectedValue(new Error('smtp down'))

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
      closerPrincipalId: 'principal_agent' as PrincipalId,
    })

    expect(releaseRatingAsk).toHaveBeenCalledWith('claim-1')
  })

  it('still sends close mail when the monthly broadcast budget is exhausted', async () => {
    const { TierLimitError } = await import('@/lib/server/errors/tier-limit-error')
    enforceEmailBudget.mockRejectedValueOnce(
      new TierLimitError({ limit: 'emailsPerMonth', message: 'Email budget exhausted' })
    )
    limitQueue = [
      [
        {
          id: 'conversation_1',
          channel: 'email',
          subject: 'Billing',
          visitorPrincipalId: 'principal_v' as PrincipalId,
          visitorEmail: 'priya@x.com',
          endReason: null,
        },
      ],
      [{ type: 'user', email: 'priya@x.com', contactEmail: null }],
    ]

    await notifyConversationClosed({
      conversationId: 'conversation_1' as ConversationId,
      variant: 'closed',
    })

    expect(sendConversationClosedEmail).toHaveBeenCalled()
  })
})
