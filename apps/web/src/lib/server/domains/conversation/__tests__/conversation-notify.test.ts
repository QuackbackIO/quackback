/**
 * Offline conversation notifications (conversation.notify): who gets pinged and emailed when a
 * visitor messages, when a note @-mentions a teammate, and when an agent replies
 * to an offline visitor. All three paths are fire-and-forget and must swallow
 * dependency errors rather than reject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId, ConversationId } from '@quackback/ids'
import { mailSlugFor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import type { Conversation } from '@/lib/server/db'
import { conversationIdFromInboundAddress } from '../conversation.email-channel'
import { SELF_HOSTED_MAIL_SLUG } from '../conversation.mail-slug'

// Drives the team/visitor SELECT result. notifyVisitorMessage resolves the
// `.where(...)` thenable to a team array; notifyAgentReply resolves `.limit(1)`
// to a single-row visitor array.
let teamRows: Array<Record<string, unknown>> = []
let visitorRows: Array<Record<string, unknown>> = []
// notifyCsatRequestEmail issues TWO sequential `.limit(1)` selects (the
// conversation's channel/visitorPrincipalId, then the visitor row) — queued
// FIFO so each gets its own result. Empty (the common case for every other
// describe block below) falls back to `visitorRows`, so this is additive and
// changes nothing for the pre-existing notifyAgentReply/notifyVisitorMessage
// tests below.
let limitQueue: Array<Record<string, unknown>[]> = []

const isAnyAgentOnline = vi.fn<() => Promise<boolean>>()
// Who is online when isAnyAgentOnline says someone is: the first team row,
// unless a case says otherwise.
const listOnlineAgentIds = vi.fn<() => Promise<string[]>>(async () => ['principal_admin'])
const isPrincipalOnline = vi.fn<(p: PrincipalId) => Promise<boolean>>()
const buildHookContext =
  vi.fn<
    () => Promise<{ workspaceName: string; portalBaseUrl: string; logoUrl: string | null } | null>
  >()
const sendConversationMessageEmail = vi.fn<(opts: Record<string, unknown>) => Promise<unknown>>()
const sendCsatRequestEmail = vi.fn<(opts: Record<string, unknown>) => Promise<unknown>>()
const mintCsatEmailToken =
  vi.fn<(conversationId: ConversationId, visitorPrincipalId: PrincipalId) => string>()

// The scope rule itself runs over real rows in
// events/__tests__/notification-scope.db.test.ts; here every recipient is in
// scope, so these cases test only what this module adds.
vi.mock('@/lib/server/domains/notifications/recipient-scope', async () =>
  (await import('@/lib/server/__tests__/conversation-visibility-mocks')).recipientScopePassThrough()
)
// Nobody here is blocked. Holding mail back from a blocked person runs over
// real rows in events/__tests__/blocked-person-email.db.test.ts.
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  getsAutomatedEmail: async () => true,
}))
vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

vi.mock('@/lib/server/realtime/presence', () => ({
  isAnyAgentOnline: (...a: []) => isAnyAgentOnline(...a),
  listOnlineAgentIds: (...a: []) => listOnlineAgentIds(...a),
  // The gates read presence once: nobody when isAnyAgentOnline says so, the
  // listed agents when someone is, and unknown (null) when the store throws.
  readAvailableAgentIds: async () => {
    try {
      return (await isAnyAgentOnline()) ? await listOnlineAgentIds() : []
    } catch {
      return null
    }
  },
  isPrincipalOnline: (...a: [PrincipalId]) => isPrincipalOnline(...a),
}))

vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: (...a: []) => buildHookContext(...a),
}))

// notify.ts imports this dynamically inside the email branches.
vi.mock('@quackback/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@quackback/email')>()
  return {
    ...actual,
    sendConversationMessageEmail: (...a: [Record<string, unknown>]) =>
      sendConversationMessageEmail(...a),
    sendCsatRequestEmail: (...a: [Record<string, unknown>]) => sendCsatRequestEmail(...a),
  }
})

// notifyCsatRequestEmail's mint import (moved here from action.executor.ts —
// see the module doc's CSAT-over-email paragraph).
vi.mock('../csat-email-token', () => ({
  mintCsatEmailToken: (...a: [ConversationId, PrincipalId]) => mintCsatEmailToken(...a),
}))

// Outbound-email persistence (threading map + channel identities). No-op here;
// exercised in its own suite. Keeps notify's fire-and-forget path off the db.
const threadIdsForOutbound = vi.fn<
  (...a: unknown[]) => Promise<{ inbound: string[]; outbound: string[]; merged: string[] }>
>(async () => ({ inbound: [], outbound: [], merged: [] }))
const recordOutboundEmail = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {})
const recordEmailIdentity = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {})
vi.mock('../conversation.email-store', () => ({
  threadIdsForOutbound: (...a: unknown[]) => threadIdsForOutbound(...a),
  recordOutboundEmail: (...a: unknown[]) => recordOutboundEmail(...a),
  recordEmailIdentity: (...a: unknown[]) => recordEmailIdentity(...a),
}))

// Visitor deep links consult the portal-support gate; default to the widget
// link (portal support off) so existing expectations hold.
const isPortalSupportEnabled = vi.fn<() => Promise<boolean>>(async () => false)
vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isPortalSupportEnabled: () => isPortalSupportEnabled(),
}))

// The From a conversation's outbound mail leaves as. Mocked because its own
// resolution (and the sending-identity guard behind it) is tested where it
// lives; what this suite pins is that the SAME answer reaches every mail in a
// thread. A rating prompt that arrived from the platform address on a
// conversation answered from the customer's own support address is a thread
// that changes identity halfway through.
const resolveConversationFrom = vi.fn<(...a: unknown[]) => Promise<string | null>>(async () => null)
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/domains/channel-accounts/sender-resolver')>()),
  resolveConversationFrom: (...a: unknown[]) => resolveConversationFrom(...a),
  resolveConversationSender: async (...a: unknown[]) => {
    const from = await resolveConversationFrom(...a)
    return from ? { from, source: 'surface', senderName: senderName.current } : null
  },
}))
const senderName = vi.hoisted(() => ({ current: null as string | null }))

// The group-thread fan-out (§4.8): which added customers a reply goes out to.
// Default none — the pre-group-thread assertions below keep their call counts.
const listParticipantReplyRecipients =
  vi.fn<(...a: unknown[]) => Promise<Array<{ principalId: PrincipalId; email: string }>>>()
vi.mock('../conversation-participant.service', () => ({
  listParticipantReplyRecipients: (...a: unknown[]) => listParticipantReplyRecipients(...a),
}))

// Spread the real db module (so every table export the notify path touches —
// including channelAccounts, added with the email channel — is present) and
// override ONLY the `db` handle. Re-listing tables here is the banned pattern
// that broke when channelAccounts landed.
// Address resolution has its own tests; this suite is about who gets fanned
// out to, so the resolver returns whatever the fixture's team rows carry.
vi.mock('@/lib/server/email/recipient', async (orig) => {
  const actual = await orig<typeof import('@/lib/server/email/recipient')>()
  return {
    ...actual,
    // Mirrors the real resolver against the fixture's rows rather than
    // inventing addresses: a teammate with no address must stay unreachable, or
    // the fan-out assertion stops meaning anything.
    resolveContactRecipients: vi.fn(async (ids: string[]) => {
      const byId = new Map(teamRows.map((t) => [t.principalId, t.email]))
      return new Map(
        ids.flatMap((id) => {
          const email = byId.get(id)
          return email ? [[id, email] as const] : []
        })
      )
    }),
  }
})

// Attachment byte loading + the email-safe link for whatever does not fit the
// per-email budget. Defaults keep every pre-existing test (none of which pass
// `attachments`) exercising nothing here.
const getS3Object =
  vi.fn<(key: string) => Promise<{ body: ReadableStream<Uint8Array>; contentType: string }>>()
const getEmailSafeUrl = vi.fn<(key: string | null | undefined) => string | null>()
vi.mock('@/lib/server/storage/s3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/storage/s3')>()),
  getS3Object: (...a: [string]) => getS3Object(...a),
  getEmailSafeUrl: (...a: [string | null | undefined]) => getEmailSafeUrl(...a),
}))

vi.mock('@/lib/server/db', async (importOriginal) => {
  // A thenable chain. `.where()` resolves to the team rows (so a bare await on
  // the where() builder yields the array); `.limit()` resolves to the single
  // visitor row. `.then` makes the where() builder awaitable directly.
  function chain(): Record<string, unknown> {
    const c: Record<string, unknown> = {}
    c.from = () => c
    c.leftJoin = () => c
    c.where = () => c
    c.orderBy = () => c
    c.limit = async () => (limitQueue.length ? limitQueue.shift()! : visitorRows)
    c.then = (resolve: (v: unknown) => unknown) => resolve(teamRows)
    return c
  }
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: { select: () => chain() },
  }
})

import {
  notifyVisitorMessage,
  notifyAgentReply,
  notifyCsatRequestEmail,
  EMAIL_SEND_RETRY_DELAYS_MS,
} from '../conversation.notify'
import { generateContentHTML } from '@/lib/shared/content-html'

const conversationId = 'conversation_1' as ConversationId
// Conversations here carry no customer ticket. The ticket gate on the reply
// email runs over real rows in
// domains/tickets/__tests__/ticket-reply-one-email.db.test.ts.
vi.mock('@/lib/server/domains/tickets/ticket-reply-email', () => ({
  requesterTicketForConversation: async () => null,
  requesterWantsReplyEmail: async () => {
    throw new Error('no ticket here, so no ticket settings to read')
  },
}))
vi.mock('../conversation.test-delivery', () => ({
  conversationTestDelivery: async (id: ConversationId) => {
    const ordinaryThreads = new Map([[conversationId, { test: false as const }]])
    const delivery = ordinaryThreads.get(id)
    if (!delivery) throw new Error('Unknown notification fixture conversation')
    return delivery
  },
}))
const conversation = { id: conversationId } as unknown as Conversation
const ctx = {
  workspaceName: 'Acme',
  portalBaseUrl: 'https://acme.example.com',
  logoUrl: null as string | null,
}

beforeEach(() => {
  teamRows = []
  visitorRows = []
  limitQueue = []
  vi.clearAllMocks()
  // clearAllMocks keeps implementations, so a case that set a From would leak
  // it into every later case without this.
  resolveConversationFrom.mockReset().mockResolvedValue(null)
  // Silence the fire-and-forget warning logs.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  buildHookContext.mockResolvedValue(ctx)
  // The shape every rung of the send layer actually returns. `undefined` is not
  // one of them, and defaulting to it would leave the caller's handling of a
  // reported Message-ID exercised by nothing.
  sendConversationMessageEmail.mockResolvedValue({ sent: true })
  listParticipantReplyRecipients.mockResolvedValue([])
  getEmailSafeUrl.mockImplementation((key) => (key ? `https://cdn.test/${key}?email=1` : null))
})

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let sent = false
  return new ReadableStream({
    pull(controller) {
      if (!sent) {
        controller.enqueue(bytes)
        sent = true
      } else {
        controller.close()
      }
    },
  })
}

describe('notifyVisitorMessage', () => {
  // WO-3 slice 5: notifyVisitorMessage is now EMAIL-ONLY — the in-app team
  // bell for the same event moved to the message.created event/hook
  // pipeline (events/__tests__/targets-message-created.test.ts +
  // events/__tests__/notification-handler.test.ts carry the ported
  // recipient/title/body assertions, plus the bell's own anti-spam presence
  // gate, which now runs in the notification hook's worker instead of here).
  it('sends no email when an agent is online and it is not the first message', async () => {
    isAnyAgentOnline.mockResolvedValue(true)
    teamRows = [
      { principalId: 'principal_admin', type: 'user', role: 'member', email: 'a@x.com', name: 'A' },
    ]

    await notifyVisitorMessage({
      conversation,
      content: 'hi',
      authorName: 'Visitor',
      isFirstMessage: false,
    })

    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  it('sends no email on the first message while an agent is online', async () => {
    isAnyAgentOnline.mockResolvedValue(true)
    teamRows = [
      { principalId: 'principal_admin', type: 'user', role: 'member', email: 'a@x.com', name: 'A' },
      {
        principalId: 'principal_member',
        type: 'user',
        role: 'member',
        email: 'm@x.com',
        name: 'M',
      },
    ]

    await notifyVisitorMessage({
      conversation,
      content: 'hello team',
      authorName: 'Visitor',
      isFirstMessage: true,
    })

    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  it('alerts the team with the words of a formatted message, never its markdown', async () => {
    isAnyAgentOnline.mockResolvedValue(false)
    teamRows = [
      { principalId: 'principal_admin', type: 'user', role: 'member', email: 'a@x.com', name: 'A' },
    ]

    await notifyVisitorMessage({
      conversation,
      content: 'The **export** button fails',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'The ' },
              { type: 'text', text: 'export', marks: [{ type: 'bold' }] },
              { type: 'text', text: ' button fails' },
            ],
          },
        ],
      },
      authorName: 'Jane',
      isFirstMessage: false,
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    const email = sendConversationMessageEmail.mock.calls[0][0]
    expect(email.messagePreview).toBe('The export button fails')
    expect(email.bodyHtml).toContain('<strong>export</strong>')
  })

  it('alerts the team with a plain-text message exactly as it was written', async () => {
    isAnyAgentOnline.mockResolvedValue(false)
    teamRows = [
      { principalId: 'principal_admin', type: 'user', role: 'member', email: 'a@x.com', name: 'A' },
    ]

    await notifyVisitorMessage({
      conversation,
      content: 'Calling __init__ with *args* fails',
      authorName: 'Jane',
      isFirstMessage: false,
    })

    const email = sendConversationMessageEmail.mock.calls[0][0]
    expect(email.messagePreview).toBe('Calling __init__ with *args* fails')
  })

  it('bounds team email preparation and reuses it after a missing SMTP greeting', async () => {
    isAnyAgentOnline.mockResolvedValue(false)
    teamRows = Array.from({ length: 24 }, (_, i) => ({
      principalId: 'principal_agent' + i,
      type: 'user',
      role: 'member',
      email: 'agent' + i + '@example.com',
      name: 'Agent ' + i,
    }))
    const email = await import('@quackback/email')
    const locales = await import('@/lib/server/email/email-locale')
    const channel = await import('../conversation.email-channel')
    const en = await locales.emailLocaleFor('en')
    const provider = vi.spyOn(email, 'getEmailProvider').mockReturnValue('smtp')
    let nextId = 0
    const mint = vi
      .spyOn(channel, 'mintTeamOutboundMessageId')
      .mockImplementation(() => 'team-' + ++nextId + '@example.com')
    let active = 0
    let peak = 0
    const locale = vi.spyOn(locales, 'recipientEmailLocale').mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return en
    })
    try {
      sendConversationMessageEmail.mockRejectedValueOnce(
        Object.assign(new Error('Greeting never received'), {
          code: 'ETIMEDOUT',
          timeoutType: 'GREETING_TIMEOUT',
        })
      )
      await notifyVisitorMessage({
        conversation,
        content: 'Help',
        authorName: 'Visitor',
        isFirstMessage: true,
      })
      expect(peak).toBe(16)
      const sends = sendConversationMessageEmail.mock.calls.map(([message]) => message)
      expect(sends).toHaveLength(25)
      expect(new Set(sends.map((m) => m.to)).size).toBe(24)
      expect(locale).toHaveBeenCalledTimes(24)
      expect(mint).toHaveBeenCalledTimes(24)
      expect(sends[24]).toEqual(sends[0])
    } finally {
      provider.mockRestore()
      mint.mockRestore()
      locale.mockRestore()
    }
  }, 10000)

  it('emails every team member with an address when no agent is online', async () => {
    isAnyAgentOnline.mockResolvedValue(false)
    teamRows = [
      { principalId: 'principal_admin', type: 'user', role: 'member', email: 'a@x.com', name: 'A' },
      { principalId: 'principal_noemail', type: 'user', role: 'member', email: null, name: 'N' },
      {
        principalId: 'principal_member',
        type: 'user',
        role: 'member',
        email: 'm@x.com',
        name: 'M',
      },
    ]

    await notifyVisitorMessage({
      conversation,
      content: 'urgent please help',
      authorName: 'Jane',
      isFirstMessage: false,
    })

    // The null-email teammate is filtered out of the email fan-out.
    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(2)
    const firstEmail = sendConversationMessageEmail.mock.calls[0][0]
    expect(firstEmail).toMatchObject({
      to: 'a@x.com',
      direction: 'visitor_message',
      purpose: 'support.new_message',
      senderName: 'Jane',
      isFirstMessage: false,
      ctaUrl: `https://acme.example.com/admin/inbox?i=${conversationId}`,
      workspaceName: 'Acme',
      conversationId,
    })
  })

  it('is a no-op when there are no team members', async () => {
    isAnyAgentOnline.mockResolvedValue(false)
    teamRows = []

    await notifyVisitorMessage({
      conversation,
      content: 'anyone there',
      authorName: 'Visitor',
      isFirstMessage: true,
    })

    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  it('swallows a thrown dependency (does not reject)', async () => {
    isAnyAgentOnline.mockRejectedValue(new Error('redis down'))

    await expect(
      notifyVisitorMessage({
        conversation,
        content: 'hi',
        authorName: 'V',
        isFirstMessage: true,
      })
    ).resolves.toBeUndefined()
    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })
})

// notifyTeamAssigned was removed in WO-3 slice 2: the team-assignment bell now
// rides the `conversation.assigned` event through the event/hook pipeline
// instead of a direct createNotificationsBatch call here. The characterization
// this block used to pin (team members minus the actor; type 'chat_message',
// deliberately now 'conversation_assigned'; title 'A conversation was assigned
// to your team') is ported to
// events/__tests__/targets-assignment.test.ts (recipient resolution) and
// events/__tests__/notification-handler.test.ts (title/type/metadata).

describe('notifyAgentReply', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId

  it('returns early without emailing an online visitor on a MESSENGER conversation', async () => {
    isPrincipalOnline.mockResolvedValue(true)
    visitorRows = [{ type: 'user', email: 'v@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'thanks for waiting',
      agentName: 'Agent',
      channel: 'messenger',
    })

    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  // The regression pin for the presence-suppression defect: on an email
  // conversation the visitor's mailbox IS the thread, so a live stream
  // elsewhere must not swallow the reply. Contrast with the case above —
  // identical input except the channel.
  it('emails an ONLINE visitor when the conversation is on the email channel', async () => {
    isPrincipalOnline.mockResolvedValue(true)
    visitorRows = [{ type: 'user', email: 'v@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'thanks for waiting',
      agentName: 'Agent',
      channel: 'email',
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationMessageEmail.mock.calls[0][0]).toMatchObject({
      to: 'v@x.com',
      direction: 'agent_reply',
      purpose: 'support.team_reply',
    })
    // Presence is not even consulted on an email conversation.
    expect(isPrincipalOnline).not.toHaveBeenCalled()
  })

  it('prefers an identified visitor account email', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'here is your answer',
      agentName: 'Agent',
      channel: 'messenger',
      capturedEmail: 'prechat@x.com',
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationMessageEmail.mock.calls[0][0]).toMatchObject({
      to: 'account@x.com',
      direction: 'agent_reply',
      // A messenger reply mailed to a visitor who is away: an offline cover.
      purpose: 'support.offline_reply',
      senderName: 'Agent',
      // Token-free deep link straight to the widget's messenger view.
      ctaUrl: expect.stringContaining('https://acme.example.com/widget/?c='),
      workspaceName: 'Acme',
    })
  })

  it('falls back to the captured pre-chat email for an anonymous visitor', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    // Anonymous principals have no account email even if a row exists.
    visitorRows = [{ type: 'anonymous', email: null }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'answer',
      agentName: 'Agent',
      channel: 'messenger',
      capturedEmail: 'prechat@x.com',
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationMessageEmail.mock.calls[0][0]).toMatchObject({ to: 'prechat@x.com' })
  })

  it('sends nothing when an anonymous visitor has neither an account email nor a captured email', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'anonymous', email: null }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'answer',
      agentName: 'Agent',
      channel: 'messenger',
      capturedEmail: null,
    })

    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  it('swallows a thrown dependency (does not reject)', async () => {
    isPrincipalOnline.mockRejectedValue(new Error('redis down'))

    await expect(
      notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'messenger',
        capturedEmail: 'prechat@x.com',
      })
    ).resolves.toBeUndefined()
    expect(sendConversationMessageEmail).not.toHaveBeenCalled()
  })

  it('emails every added customer the reply too (group thread)', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'v@x.com' }]
    listParticipantReplyRecipients.mockResolvedValue([
      { principalId: 'principal_p1' as PrincipalId, email: 'second@example.com' },
      { principalId: 'principal_p2' as PrincipalId, email: 'third@example.com' },
    ])

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'the fix is deployed',
      agentName: 'Agent',
      channel: 'messenger',
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(3)
    const tos = sendConversationMessageEmail.mock.calls.map((c) => c[0].to)
    expect(tos).toEqual(['v@x.com', 'second@example.com', 'third@example.com'])
    // The fan-out reads this conversation's participants, excluding the primary
    // visitor and the address already sent to.
    expect(listParticipantReplyRecipients).toHaveBeenCalledWith(
      conversationId,
      visitorPrincipalId,
      'v@x.com'
    )
  })

  it('still emails participants when the primary visitor is unreachable', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'anonymous', email: null }]
    listParticipantReplyRecipients.mockResolvedValue([
      { principalId: 'principal_p1' as PrincipalId, email: 'second@example.com' },
    ])

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'the fix is deployed',
      agentName: 'Agent',
      channel: 'messenger',
      capturedEmail: null,
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    expect(sendConversationMessageEmail.mock.calls[0][0]).toMatchObject({
      to: 'second@example.com',
      direction: 'agent_reply',
    })
  })

  it("one participant's send failure never eats the remaining participants", async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'v@x.com' }]
    listParticipantReplyRecipients.mockResolvedValue([
      { principalId: 'principal_p1' as PrincipalId, email: 'bad@example.com' },
      { principalId: 'principal_p2' as PrincipalId, email: 'good@example.com' },
    ])
    sendConversationMessageEmail.mockImplementation(async (opts: { to?: string }) => {
      if (opts.to === 'bad@example.com') throw new Error('provider bounce')
      return undefined
    })

    await expect(
      notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'the fix is deployed',
        agentName: 'Agent',
        channel: 'messenger',
      })
    ).resolves.toBeUndefined()

    const tos = sendConversationMessageEmail.mock.calls.map((c) => c[0].to)
    // bad@ retried through the retry budget, good@ still delivered after it.
    expect(tos[tos.length - 1]).toBe('good@example.com')
    expect(tos).toContain('v@x.com')
  })

  describe('inbound-email Reply-To', () => {
    const prevDomain = process.env.EMAIL_INBOUND_DOMAIN
    const prevSecret = process.env.EMAIL_INBOUND_SIGNING_SECRET
    const prevTenancy = process.env.QUACKBACK_TENANCY

    /** The one Reply-To the send layer was handed, or undefined. */
    async function replyToOf(run: (fn: () => Promise<void>) => Promise<void>): Promise<unknown> {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      await run(async () => {
        await notifyAgentReply({
          conversationId,
          visitorPrincipalId,
          content: 'here is your answer',
          agentName: 'Agent',
          channel: 'messenger',
        })
      })
      expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
      return sendConversationMessageEmail.mock.calls[0][0].replyTo
    }

    const bare = (fn: () => Promise<void>) => fn()

    afterEach(() => {
      if (prevDomain === undefined) delete process.env.EMAIL_INBOUND_DOMAIN
      else process.env.EMAIL_INBOUND_DOMAIN = prevDomain
      if (prevSecret === undefined) delete process.env.EMAIL_INBOUND_SIGNING_SECRET
      else process.env.EMAIL_INBOUND_SIGNING_SECRET = prevSecret
      if (prevTenancy === undefined) delete process.env.QUACKBACK_TENANCY
      else process.env.QUACKBACK_TENANCY = prevTenancy
    })

    // An inbound address names the workspace it belongs to, because one inbound
    // domain can stand in front of a whole fleet. Where that name comes from is
    // the only part that differs between a fleet replica and a self-hosted
    // install, so all three outcomes are pinned here.
    it('advertises an address under the active workspace’s mail slug', async () => {
      process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
      process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_test'
      process.env.QUACKBACK_TENANCY = 'pooled'

      const replyTo = await replyToOf((fn) => withWorkspace('ws-t2', fn))

      expect(replyTo).toMatch(
        new RegExp(`^${mailSlugFor('ws-t2')}\\+c1\\.[A-Za-z0-9_-]{22}@tenaevexeo\\.resend\\.app$`)
      )
      // The address is not merely slug-shaped: it verifies back to this
      // conversation, which is the whole point of advertising it.
      expect(conversationIdFromInboundAddress(String(replyTo))).toBe(conversationId)
    })

    it('advertises the self-hosted label when there is no workspace scope', async () => {
      // A single-workspace install owns its whole inbound domain, and `reply` is
      // the label the grammar minted under before a fleet existed — so the mail
      // routing an install already has keeps receiving. Falling to no address
      // here would end reply-by-email for every self-hoster on upgrade.
      process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
      process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_test'
      delete process.env.QUACKBACK_TENANCY

      const replyTo = await replyToOf(bare)

      expect(replyTo).toMatch(
        new RegExp(`^${SELF_HOSTED_MAIL_SLUG}\\+c1\\.[A-Za-z0-9_-]{22}@tenaevexeo\\.resend\\.app$`)
      )
      expect(conversationIdFromInboundAddress(String(replyTo))).toBe(conversationId)
    })

    it('omits Reply-To on a pooled process with no workspace resolved', async () => {
      // The address would name no workspace, so the shared front door could not
      // route it: better no route home than one that does not exist.
      process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
      process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_test'
      process.env.QUACKBACK_TENANCY = 'pooled'

      expect(await replyToOf(bare)).toBeUndefined()
    })

    it('omits Reply-To when inbound email is not configured', async () => {
      delete process.env.EMAIL_INBOUND_DOMAIN
      delete process.env.EMAIL_INBOUND_SIGNING_SECRET
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'here is your answer',
        agentName: 'Agent',
        channel: 'messenger',
      })

      expect(sendConversationMessageEmail.mock.calls[0][0].replyTo).toBeUndefined()
    })
  })
})

// The send path is fire-and-forget behind a `void` call, so a throw from the
// provider has no caller to surface it: the message row is already committed and
// the thread already shows the reply as sent. A bounded retry is what stops a
// brief provider outage from silently losing it.
describe('conversation email send retry', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId
  const realDelays = [...EMAIL_SEND_RETRY_DELAYS_MS]

  beforeEach(() => {
    // Keep the suite fast: same attempt budget, no real waiting.
    EMAIL_SEND_RETRY_DELAYS_MS.splice(0, EMAIL_SEND_RETRY_DELAYS_MS.length, 0, 0)
  })
  afterEach(() => {
    EMAIL_SEND_RETRY_DELAYS_MS.splice(0, EMAIL_SEND_RETRY_DELAYS_MS.length, ...realDelays)
  })

  it('retries a throwing provider and records the outbound id exactly once on success', async () => {
    process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
    process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_test'
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    sendConversationMessageEmail
      .mockRejectedValueOnce(new Error('provider 503'))
      .mockResolvedValueOnce({ sent: true })

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'answer',
      agentName: 'Agent',
      channel: 'messenger',
    })

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(2)
    // Threading is minted ONCE above the retry: a fresh Message-ID per attempt
    // would deliver two mails that neither dedupe nor thread together.
    const [first, second] = sendConversationMessageEmail.mock.calls
    expect(second[0].messageId).toBe(first[0].messageId)
    expect(recordOutboundEmail).toHaveBeenCalledTimes(1)

    delete process.env.EMAIL_INBOUND_DOMAIN
    delete process.env.EMAIL_INBOUND_SIGNING_SECRET
  })

  it('sends one idempotency key for every attempt of one email, and a new one per email', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const { currentEmailIdempotencyKey } = await import('@quackback/email/idempotency')
    const keys: Array<string | undefined> = []
    sendConversationMessageEmail
      .mockImplementationOnce(async () => {
        keys.push(currentEmailIdempotencyKey())
        throw new Error('provider 503')
      })
      .mockImplementationOnce(async () => {
        keys.push(currentEmailIdempotencyKey())
        return { sent: true }
      })
      .mockImplementationOnce(async () => {
        keys.push(currentEmailIdempotencyKey())
        return { sent: true }
      })

    const reply = () =>
      notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'messenger',
      })
    await reply()
    await reply()

    expect(keys).toHaveLength(3)
    expect(keys[0]).toMatch(/^qb-[0-9a-f]{64}$/)
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).toMatch(/^qb-[0-9a-f]{64}$/)
    expect(keys[2]).not.toBe(keys[0])
  })

  it('does not retry an error that declares itself permanent', async () => {
    // Retrying is the default precisely because a hand-maintained taxonomy of
    // transient errors fails closed. An error that says re-sending reproduces it
    // is the one thing worth honouring: a From on a domain the provider is not
    // authorized for is the same rejection every time, and spending the budget
    // on it only delays the failure.
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    sendConversationMessageEmail.mockRejectedValue(
      Object.assign(new Error('domain not onboarded'), { retryable: false })
    )

    await expect(
      notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'email',
      })
    ).resolves.toBeUndefined()

    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).not.toHaveBeenCalled()
  })

  it('gives up after the retry budget without rejecting or recording the send', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    sendConversationMessageEmail.mockRejectedValue(new Error('provider down'))

    await expect(
      notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'email',
      })
    ).resolves.toBeUndefined()

    // Two delays configured = three attempts total.
    expect(sendConversationMessageEmail).toHaveBeenCalledTimes(3)
    // Nothing is recorded for a mail that never left: an id in the threading map
    // would corrupt the References chain and the inbound Message-ID match.
    expect(recordOutboundEmail).not.toHaveBeenCalled()
    expect(recordEmailIdentity).not.toHaveBeenCalled()
  })
})

// CSAT-over-email (support platform's CSAT-over-email extension, moved here
// from action.executor.ts — see this module's own doc on notifyCsatRequestEmail):
// a request_csat block on an email-channel conversation also gets a dedicated
// rating-request email, since the in-app emoji row is inert in an email client.
describe('notifyCsatRequestEmail', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not send an email when the conversation channel is not email', async () => {
    limitQueue = [[{ channel: 'messenger', visitorPrincipalId }]]

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    expect(sendCsatRequestEmail).not.toHaveBeenCalled()
  })

  it('does not send an email when the conversation has no visitor principal', async () => {
    limitQueue = [[{ channel: 'email', visitorPrincipalId: null }]]

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    expect(sendCsatRequestEmail).not.toHaveBeenCalled()
  })

  it('does not send an email when the visitor has no deliverable recipient', async () => {
    limitQueue = [
      [{ channel: 'email', visitorPrincipalId }],
      [{ type: 'anonymous', email: null, contactEmail: null }],
    ]

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    expect(sendCsatRequestEmail).not.toHaveBeenCalled()
  })

  it('sends the CSAT-over-email request when the channel is email and the visitor is reachable', async () => {
    limitQueue = [
      [{ channel: 'email', visitorPrincipalId }],
      [{ type: 'user', email: 'visitor@example.com', contactEmail: null }],
    ]
    mintCsatEmailToken.mockReturnValue('signed-token')
    sendCsatRequestEmail.mockResolvedValue({ sent: true })

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    expect(mintCsatEmailToken).toHaveBeenCalledWith(conversationId, visitorPrincipalId)
    expect(sendCsatRequestEmail).toHaveBeenCalledWith({
      i18n: expect.objectContaining({ lang: 'en' }),
      to: 'visitor@example.com',
      promptText: 'How did we do?',
      ratingUrls: [
        'https://acme.example.com/csat?token=signed-token&rating=1',
        'https://acme.example.com/csat?token=signed-token&rating=2',
        'https://acme.example.com/csat?token=signed-token&rating=3',
        'https://acme.example.com/csat?token=signed-token&rating=4',
        'https://acme.example.com/csat?token=signed-token&rating=5',
      ],
      // No name of its own for the platform address: the email package names
      // it for `workspaceName` (platform-display-name.test.ts).
      workspaceName: 'Acme',
      logoUrl: undefined,
      from: undefined,
      conversationSubject: undefined,
      replyTo: undefined,
      // No sending domain configured, so there is nothing to mint an id on.
      messageId: undefined,
      inReplyTo: undefined,
      references: undefined,
      conversationId,
    })
  })

  it('threads the rating request into the conversation, like the closing notice', async () => {
    vi.stubEnv('EMAIL_FROM', 'Platform <noreply@mail.example>')
    limitQueue = [
      [{ channel: 'email', visitorPrincipalId, subject: 'Help with billing' }],
      [{ type: 'user', email: 'visitor@example.com', contactEmail: null }],
    ]
    mintCsatEmailToken.mockReturnValue('signed-token')
    sendCsatRequestEmail.mockResolvedValue({ sent: true })
    threadIdsForOutbound.mockResolvedValue({
      inbound: ['cust-inbound@mail.example'],
      outbound: ['c.1.aaa@mail.example'],
      merged: ['cust-inbound@mail.example', 'c.1.aaa@mail.example'],
    })

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    const call = sendCsatRequestEmail.mock.calls[0][0]
    expect(call).toMatchObject({
      conversationSubject: 'Help with billing',
      inReplyTo: 'cust-inbound@mail.example',
      references: ['cust-inbound@mail.example', 'c.1.aaa@mail.example'],
      workspaceName: 'Acme',
    })
    expect(call.fromDisplayName).toBeUndefined()
    // The id that went out is recorded, so a reply quoting it routes home.
    expect(call.messageId).toEqual(expect.any(String))
    expect(recordOutboundEmail).toHaveBeenCalledWith(call.messageId, conversationId)
  })

  it('asks the rating from the address the thread is already being answered from', async () => {
    // The conversation is answered as the customer's own support address, so the
    // prompt has to arrive from there too. From the recipient's side — and from
    // their mail client's threading — a different sender is a different
    // conversation.
    limitQueue = [
      [{ channel: 'email', visitorPrincipalId }],
      [{ type: 'user', email: 'visitor@example.com', contactEmail: null }],
    ]
    mintCsatEmailToken.mockReturnValue('signed-token')
    sendCsatRequestEmail.mockResolvedValue({ sent: true })
    resolveConversationFrom.mockResolvedValue('support@tenant-a.example')

    await notifyCsatRequestEmail(conversationId, 'How did we do?')

    expect(resolveConversationFrom).toHaveBeenCalledWith(conversationId)
    expect(sendCsatRequestEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Acme <support@tenant-a.example>',
      })
    )
  })

  it('swallows a thrown dependency (does not reject) — best-effort, same as every other notify* function', async () => {
    limitQueue = [
      [{ channel: 'email', visitorPrincipalId }],
      [{ type: 'user', email: 'visitor@example.com', contactEmail: null }],
    ]
    mintCsatEmailToken.mockReturnValue('signed-token')
    sendCsatRequestEmail.mockRejectedValue(new Error('provider down'))

    await expect(notifyCsatRequestEmail(conversationId, 'How did we do?')).resolves.toBeUndefined()
  })
})

// P4.5: the outbound conversation email carries the whole message body, not just
// a ~120-char excerpt. bodyHtml is the rich contentJson rendered to HTML, or the
// FULL plain-text content wrapped in escaped paragraphs; the truncated preview is
// retained only as messagePreview (subject/preheader).
describe('conversation email body (P4.5)', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId

  it('renders the rich contentJson as bodyHtml while keeping the truncated preview separate', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const contentJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Here is ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          ],
        },
      ],
    }

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'Here is bold',
      contentJson,
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    // bodyHtml is exactly what the shared serializer produces for the doc.
    expect(call.bodyHtml).toBe(generateContentHTML(contentJson))
    expect(call.bodyHtml).toContain('<strong>bold</strong>')
    // The preview excerpt is still provided for the subject/preheader.
    expect(call.messagePreview).toBe('Here is bold')
  })

  it('links the addresses in the preformatted text of an email', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'Jo https://e.com/jo',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'codeBlock',
            attrs: { language: 'email-pre' },
            content: [{ type: 'text', text: 'Jo https://e.com/jo' }],
          },
        ],
      },
      agentName: 'Agent',
      channel: 'messenger',
    })

    expect(sendConversationMessageEmail.mock.calls[0][0].bodyHtml).toBe(
      '<pre class="not-prose my-[1.25em] whitespace-pre-wrap font-mono text-[0.875em] first:mt-0 last:mb-0" style="white-space:pre-wrap">' +
        'Jo <a href="https://e.com/jo" class="text-primary underline" target="_blank" rel="noopener noreferrer">https://e.com/jo</a></pre>'
    )
  })

  it('appends the ?email=1 proxy hint to self-origin storage image srcs only', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const contentJson = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'see:' }] },
        // Self-origin storage ref: mail clients won't follow the route's 302,
        // so the email body must carry the force-proxy hint.
        { type: 'resizableImage', attrs: { src: '/api/storage/chat-images/a.png' } },
        // Foreign origin: left byte-identical.
        { type: 'resizableImage', attrs: { src: 'https://cdn.example.com/b.png' } },
      ],
    }

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'see:',
      contentJson,
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.bodyHtml).toContain('/api/storage/chat-images/a.png?email=1')
    expect(call.bodyHtml).toContain('https://cdn.example.com/b.png')
    expect(call.bodyHtml).not.toContain('b.png?email=1')
  })

  it('falls back to the FULL plain-text content wrapped in escaped <p> paragraphs (no contentJson)', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    // Long, multi-paragraph, and containing HTML-special chars.
    const body = `${'A'.repeat(200)}\n\nsecond <script> line`

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: body,
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    // The whole body (not the 140-char preview), split on the blank line and
    // with text escaped so stored content can't inject HTML into the inbox.
    expect(call.bodyHtml).toBe(`<p>${'A'.repeat(200)}</p><p>second &lt;script&gt; line</p>`)
    // messagePreview stays the truncated excerpt.
    expect((call.messagePreview as string).length).toBeLessThan(body.length)
  })

  const MENTIONED = 'principal_01m98exay6e8h9qgfsgckp2crm'

  it('writes a teammate mention in the rich body and preview as @Label, never its principal id', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const contentJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Looping in ' },
            { type: 'mention', attrs: { id: MENTIONED, label: 'Quinn Johnson' } },
            { type: 'text', text: ' now' },
          ],
        },
      ],
    }

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: `Looping in [@ id="${MENTIONED}" label="Quinn Johnson"] now`,
      contentJson,
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.bodyHtml).toBe('<p>Looping in @Quinn Johnson now</p>')
    expect(call.messagePreview).toBe('Looping in @Quinn Johnson now')
  })

  it('keeps markdown out of the preview of a formatted reply', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      // The inbox composer stores the reply's markdown beside its doc.
      content: 'Reply with **bold words** from the inbox',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Reply with ' },
              { type: 'text', text: 'bold words', marks: [{ type: 'bold' }] },
              { type: 'text', text: ' from the inbox' },
            ],
          },
        ],
      },
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.messagePreview).toBe('Reply with bold words from the inbox')
  })

  it('writes a teammate mention in a plain-text body as @Label', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: `Looping in [@ id="${MENTIONED}" label="Quinn Johnson"] now`,
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.bodyHtml).toBe('<p>Looping in @Quinn Johnson now</p>')
    expect(call.messagePreview).toBe('Looping in @Quinn Johnson now')
  })
})

// Outbound email carries attachments: a real MIME part for a file that fits
// the per-email budget, a plain link appended to the body for one that does
// not load.
describe('conversation email attachments', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId

  it('carries a loadable attachment as a real MIME part on an agent reply', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const bytes = new TextEncoder().encode('%PDF-1.4')
    getS3Object.mockResolvedValue({ body: streamOf(bytes), contentType: 'application/pdf' })

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'see attached',
      agentName: 'Agent',
      channel: 'messenger',
      attachments: [
        {
          url: '/api/storage/files/a.pdf?read=sig',
          name: 'a.pdf',
          contentType: 'application/pdf',
          fileId: 'file_1',
          size: bytes.byteLength,
        },
      ],
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.attachments).toEqual([
      { filename: 'a.pdf', contentType: 'application/pdf', content: bytes },
    ])
    // Carried as a real part, not also linked in the body.
    expect(call.bodyHtml).not.toContain('Attachments')
  })

  it('links a file whose bytes fail to load instead of dropping it silently', async () => {
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    getS3Object.mockRejectedValue(new Error('object not found'))

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'see attached',
      agentName: 'Agent',
      channel: 'messenger',
      attachments: [
        {
          url: '/api/storage/files/a.pdf?read=sig',
          name: 'a.pdf',
          contentType: 'application/pdf',
          size: 100,
        },
      ],
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.attachments).toEqual([])
    expect(call.bodyHtml).toContain('Attachments')
    expect(call.bodyHtml).toContain('https://cdn.test/files/a.pdf?email=1')
    expect(call.bodyHtml).toContain('a.pdf')
  })

  it('carries attachments on the first message of an agent-started conversation', async () => {
    visitorRows = [{ type: 'user', email: 'account@x.com' }]
    const bytes = new TextEncoder().encode('hello')
    getS3Object.mockResolvedValue({ body: streamOf(bytes), contentType: 'text/plain' })

    const { notifyConversationStarted } = await import('../conversation.notify')
    await notifyConversationStarted({
      conversationId,
      visitorPrincipalId,
      content: 'welcome',
      agentName: 'Agent',
      attachments: [
        {
          url: '/api/storage/files/notes.txt?read=sig',
          name: 'notes.txt',
          contentType: 'text/plain',
          fileId: 'file_1',
          size: bytes.byteLength,
        },
      ],
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.attachments).toEqual([
      { filename: 'notes.txt', contentType: 'text/plain', content: bytes },
    ])
  })

  // The team alert is about the VISITOR's own message, so its attachments get
  // an extra gate resolveEmailAttachments's agent-reply callers never need:
  // real MIME only from a sender the alert can vouch for (an identified
  // session on our own surface). An anonymous visitor or an inbound-email
  // correspondent always links, whatever the file's type.
  describe('team alert sender trust', () => {
    const screenshotAttachment = [
      {
        url: '/api/storage/files/screenshot.png?read=sig',
        name: 'screenshot.png',
        contentType: 'image/png',
        fileId: 'file_1',
        size: 17,
      },
    ]

    it('carries an identified visitor’s own attachment through to the team email', async () => {
      isAnyAgentOnline.mockResolvedValue(false)
      teamRows = [
        {
          principalId: 'principal_admin',
          type: 'user',
          role: 'member',
          email: 'a@x.com',
          name: 'A',
        },
      ]
      visitorRows = [{ type: 'user' }]
      const bytes = new TextEncoder().encode('screenshot-bytes')
      getS3Object.mockResolvedValue({ body: streamOf(bytes), contentType: 'image/png' })

      await notifyVisitorMessage({
        conversation: { id: conversationId, channel: 'messenger' } as unknown as Conversation,
        content: 'see my screenshot',
        authorName: 'Visitor',
        isFirstMessage: true,
        attachments: screenshotAttachment,
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.attachments).toEqual([
        { filename: 'screenshot.png', contentType: 'image/png', content: bytes },
      ])
    })

    it('never attaches an anonymous visitor’s file to the team alert, links instead', async () => {
      isAnyAgentOnline.mockResolvedValue(false)
      teamRows = [
        {
          principalId: 'principal_admin',
          type: 'user',
          role: 'member',
          email: 'a@x.com',
          name: 'A',
        },
      ]
      visitorRows = [{ type: 'anonymous' }]
      getEmailSafeUrl.mockImplementation((key) => (key ? `https://cdn.test/${key}?email=1` : null))

      await notifyVisitorMessage({
        conversation: { id: conversationId, channel: 'messenger' } as unknown as Conversation,
        content: 'see my screenshot',
        authorName: 'Visitor',
        isFirstMessage: true,
        attachments: screenshotAttachment,
      })

      expect(getS3Object).not.toHaveBeenCalled()
      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.attachments).toEqual([])
      expect(call.bodyHtml).toContain('https://cdn.test/files/screenshot.png?email=1')
    })

    it('never attaches an inbound-email visitor’s file to the team alert, even an identified one', async () => {
      isAnyAgentOnline.mockResolvedValue(false)
      teamRows = [
        {
          principalId: 'principal_admin',
          type: 'user',
          role: 'member',
          email: 'a@x.com',
          name: 'A',
        },
      ]
      // Identified ('user'), but arriving over the email correspondence
      // channel — still unverified for MIME-attachment purposes.
      visitorRows = [{ type: 'user' }]

      await notifyVisitorMessage({
        conversation: { id: conversationId, channel: 'email' } as unknown as Conversation,
        content: 'see my screenshot',
        authorName: 'Visitor',
        isFirstMessage: true,
        attachments: screenshotAttachment,
      })

      expect(getS3Object).not.toHaveBeenCalled()
      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.attachments).toEqual([])
    })
  })
})

// P4.6: pin the RFC 5322 threading headers byte-for-byte so the P4.5 body change
// can't perturb Message-ID / In-Reply-To / References (which back conversation
// threading + inbound reply routing).
describe('threading headers (P4.6 regression guard)', () => {
  const visitorPrincipalId = 'principal_visitor' as PrincipalId

  it('omits all threading headers and records no outbound id when no sending domain is configured', async () => {
    // Base test env: EMAIL_FROM and EMAIL_INBOUND_DOMAIN are both unset, so no
    // Message-ID is minted and nothing is persisted to the threading store.
    isPrincipalOnline.mockResolvedValue(false)
    visitorRows = [{ type: 'user', email: 'account@x.com' }]

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId,
      content: 'hello',
      agentName: 'Agent',
      channel: 'messenger',
    })

    const call = sendConversationMessageEmail.mock.calls[0][0]
    expect(call.messageId).toBeUndefined()
    expect(call.inReplyTo).toBeUndefined()
    expect(call.references).toBeUndefined()
    expect(recordOutboundEmail).not.toHaveBeenCalled()
  })

  describe('with a sending domain configured', () => {
    const prevDomain = process.env.EMAIL_INBOUND_DOMAIN
    const prevSecret = process.env.EMAIL_INBOUND_SIGNING_SECRET

    beforeEach(() => {
      process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
      process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_test'
    })
    afterEach(() => {
      if (prevDomain === undefined) delete process.env.EMAIL_INBOUND_DOMAIN
      else process.env.EMAIL_INBOUND_DOMAIN = prevDomain
      if (prevSecret === undefined) delete process.env.EMAIL_INBOUND_SIGNING_SECRET
      else process.env.EMAIL_INBOUND_SIGNING_SECRET = prevSecret
    })

    it('threads a team alert under team.<conversation> and stamps conversationId', async () => {
      isAnyAgentOnline.mockResolvedValue(false)
      teamRows = [
        {
          principalId: 'principal_admin',
          type: 'user',
          role: 'member',
          email: 'a@x.com',
          name: 'A',
        },
      ]

      await notifyVisitorMessage({
        conversation,
        content: 'urgent please help',
        authorName: 'Jane',
        isFirstMessage: false,
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      const suffix = conversationId.replace(/^conversation_/, '')
      expect(call.conversationId).toBe(conversationId)
      expect(call.inReplyTo).toBe(`team.${suffix}@tenaevexeo.resend.app`)
      expect(call.references).toEqual([`team.${suffix}@tenaevexeo.resend.app`])
      expect(call.messageId).toMatch(
        new RegExp(`^team\\.${suffix}\\.[A-Za-z0-9_-]+@tenaevexeo\\.resend\\.app$`)
      )
    })

    it('mints a fresh Message-ID (no parent) and records it against the conversation', async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      // No prior outbound mails → nothing to reply to / reference.
      threadIdsForOutbound.mockResolvedValue({ inbound: [], outbound: [], merged: [] })

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'messenger',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      const suffix = conversationId.replace(/^conversation_/, '')
      expect(call.messageId).toMatch(
        new RegExp(`^c\\.${suffix}\\.[A-Za-z0-9_-]+@tenaevexeo\\.resend\\.app$`)
      )
      expect(call.inReplyTo).toBeUndefined()
      expect(call.references).toBeUndefined()
      // The minted id is persisted (so a later reply threads back to it).
      expect(recordOutboundEmail).toHaveBeenCalledWith(call.messageId, conversationId)
    })

    it('carries the prior-id References chain and sets In-Reply-To to the latest', async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      const prior = ['c.1.aaa@tenaevexeo.resend.app', 'c.1.bbb@tenaevexeo.resend.app']
      threadIdsForOutbound.mockResolvedValue({ inbound: [], outbound: prior, merged: prior })

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'messenger',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.references).toEqual(prior)
      expect(call.inReplyTo).toBe('c.1.bbb@tenaevexeo.resend.app')
    })

    it('names a messenger reply after the agent and the workspace', async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Alex',
        channel: 'messenger',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.from).toBeUndefined()
      expect(call.fromDisplayName).toBe('Alex from Acme')
    })

    it("names a messenger reply sent from the thread's own address", async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      resolveConversationFrom.mockResolvedValueOnce('help@home.example')

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Alex',
        channel: 'messenger',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.from).toBe('Alex from Acme <help@home.example>')
      expect(call.fromDisplayName).toBeUndefined()
    })

    it("names the reply after the address's sender name when it has one", async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      resolveConversationFrom.mockResolvedValueOnce('help@home.example')
      senderName.current = 'Acme Support'

      try {
        await notifyAgentReply({
          conversationId,
          visitorPrincipalId,
          content: 'answer',
          agentName: 'Alex',
          channel: 'messenger',
        })
      } finally {
        senderName.current = null
      }

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.from).toBe('Alex from Acme Support <help@home.example>')
    })

    it('names a reply that speaks as the team after the workspace alone', async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Acme',
        agentIsTeam: true,
        channel: 'messenger',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.from).toBeUndefined()
      expect(call.fromDisplayName).toBe('Acme')
      expect(call.senderName).toBe('Acme')
      expect(call.senderIsTeam).toBe(true)
    })

    it("names a reply that speaks as the team after the address's sender name alone", async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      resolveConversationFrom.mockResolvedValueOnce('help@home.example')
      senderName.current = 'Acme Support'

      try {
        await notifyAgentReply({
          conversationId,
          visitorPrincipalId,
          content: 'answer',
          agentName: 'Acme Help',
          agentIsTeam: true,
          channel: 'messenger',
        })
      } finally {
        senderName.current = null
      }

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.from).toBe('Acme Support <help@home.example>')
    })

    it('forwards the stored conversation subject to the sender', async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      limitQueue = [
        [{ type: 'user', email: 'account@x.com' }],
        [{ subject: 'Re: Billing overcharge', channel: 'email' }],
      ]

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Alex',
        channel: 'email',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.conversationSubject).toBe('Re: Billing overcharge')
      expect(call.channel).toBe('email')
    })

    it("puts the customer's inbound Message-ID in In-Reply-To and References", async () => {
      isPrincipalOnline.mockResolvedValue(false)
      visitorRows = [{ type: 'user', email: 'account@x.com' }]
      threadIdsForOutbound.mockResolvedValue({
        inbound: ['cust-inbound@mail.example'],
        outbound: ['c.1.aaa@tenaevexeo.resend.app'],
        merged: ['cust-inbound@mail.example', 'c.1.aaa@tenaevexeo.resend.app'],
      })

      await notifyAgentReply({
        conversationId,
        visitorPrincipalId,
        content: 'answer',
        agentName: 'Agent',
        channel: 'email',
      })

      const call = sendConversationMessageEmail.mock.calls[0][0]
      expect(call.inReplyTo).toBe('cust-inbound@mail.example')
      expect(call.references).toEqual([
        'cust-inbound@mail.example',
        'c.1.aaa@tenaevexeo.resend.app',
      ])
      expect(call.channel).toBe('email')
      // Named From is on the resolved identity when one exists, else on
      // fromDisplayName so dispatch can wrap EMAIL_FROM.
      expect(
        [call.from, call.fromDisplayName].some(
          (value) => typeof value === 'string' && value.includes('Agent from Acme')
        )
      ).toBe(true)
    })

    /**
     * Which Message-ID is stored is decided by the send layer's three-state
     * answer, and the three states mean genuinely different things: we own the
     * header, the transport owns it and said which id it used, or the transport
     * owns it and did not say. Only the stored id can match an inbound reply's
     * In-Reply-To, so storing the wrong one is a routing failure that surfaces
     * as a reply opening a second conversation.
     */
    describe('which Message-ID is recorded', () => {
      beforeEach(() => {
        isPrincipalOnline.mockResolvedValue(false)
        visitorRows = [{ type: 'user', email: 'account@x.com' }]
        threadIdsForOutbound.mockResolvedValue({ inbound: [], outbound: [], merged: [] })
      })

      const reply = () =>
        notifyAgentReply({
          conversationId,
          visitorPrincipalId,
          content: 'answer',
          agentName: 'Agent',
          channel: 'messenger',
        })

      it('records the id we minted when the transport does not report one', async () => {
        // No `messageId` key at all: the transport took the header we set, so
        // the minted id is what went out and what a reply will quote.
        sendConversationMessageEmail.mockResolvedValue({ sent: true })

        await reply()

        const minted = sendConversationMessageEmail.mock.calls[0][0].messageId
        expect(minted).toMatch(/^c\.1\./)
        expect(recordOutboundEmail).toHaveBeenCalledWith(minted, conversationId)
      })

      it("records the transport's id when it generated and reported its own", async () => {
        // The minted id never left: a transport that owns Message-ID strips
        // ours. Storing it would store an id that exists nowhere.
        sendConversationMessageEmail.mockResolvedValue({
          sent: true,
          messageId: 'cf-assigned-1@mx.cloudflare.net',
        })

        await reply()

        expect(sendConversationMessageEmail.mock.calls[0][0].messageId).toMatch(/^c\.1\./)
        expect(recordOutboundEmail).toHaveBeenCalledWith(
          'cf-assigned-1@mx.cloudflare.net',
          conversationId
        )
      })

      it('records nothing when the transport generated an id it did not disclose', async () => {
        // Explicit null is not "no id was set", it is "an id was set and we do
        // not know it". Nothing can be stored, and falling back to the minted id
        // would guarantee every Message-ID lookup for this mail misses.
        sendConversationMessageEmail.mockResolvedValue({ sent: true, messageId: null })

        await reply()

        expect(sendConversationMessageEmail.mock.calls[0][0].messageId).toMatch(/^c\.1\./)
        expect(recordOutboundEmail).not.toHaveBeenCalled()
        // The recipient identity is still recorded: the mail did go out.
        expect(recordEmailIdentity).toHaveBeenCalled()
      })
    })
  })
})
