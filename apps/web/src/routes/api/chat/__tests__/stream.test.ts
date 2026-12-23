/**
 * Characterization tests for /api/chat/stream scope routing + authorization,
 * pinning CURRENT behavior ahead of the thread-extraction refactor. Covers
 * principal resolution (stream token vs session cookie), the conversations
 * feature gate, and the three scopes (inbox / presence / conversationId) -
 * NOT the SSE streaming internals (heartbeats, backfill, buffering).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockVerifyStreamToken = vi.fn()
const mockGetSession = vi.fn()
const mockPrincipalFindFirst = vi.fn()
const mockConversationFindFirst = vi.fn()
const mockTicketSelect = vi.fn()
const mockSubscribe = vi.fn()
const mockCanView = vi.fn()
const mockTicketFilter = vi.fn()
const mockConversationsEnabled = vi.fn()
const mockPortalAccess = vi.fn()
const mockMarkPresent = vi.fn()
const mockRefreshPresence = vi.fn()
const mockClearPresence = vi.fn()
const mockPermissionsForPrincipal = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      principal: { findFirst: (...a: unknown[]) => mockPrincipalFindFirst(...a) },
      conversations: { findFirst: (...a: unknown[]) => mockConversationFindFirst(...a) },
    },
    // Chainable stub for the ticketId scope's existence+visibility query
    // (db.select({...}).from(tickets).where(...).limit(1)) — the resolved rows
    // are driven per-test via mockTicketSelect.
    select: () => ({ from: () => ({ where: () => ({ limit: () => mockTicketSelect() }) }) }),
  },
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  gt: vi.fn(),
  isNull: vi.fn(),
}))
vi.mock('@/lib/server/auth', () => ({
  auth: { api: { getSession: (...a: unknown[]) => mockGetSession(...a) } },
}))
vi.mock('@/lib/server/realtime/stream-token', () => ({
  verifyStreamToken: (...a: unknown[]) => mockVerifyStreamToken(...a),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  conversationChannel: (id: string) => `conversation:${id}`,
  CONVERSATION_INBOX_CHANNEL: 'conversation:inbox',
  ticketChannel: (id: string) => `ticket:${id}`,
  parseConversationFrame: (message: string) => {
    try {
      return JSON.parse(message)
    } catch {
      return null
    }
  },
  isOwnTyping: () => false,
}))
vi.mock('@/lib/server/policy/tickets', () => ({
  ticketFilter: (...a: unknown[]) => mockTicketFilter(...a),
}))
const mockBackfill = vi.fn()
const mockReadActivitySnapshot = vi.fn()
vi.mock('@/lib/server/domains/assistant/assistant-activity-snapshot', () => ({
  readActivitySnapshot: (...a: unknown[]) => mockReadActivitySnapshot(...a),
}))
vi.mock('@/lib/server/realtime/pubsub', () => ({
  subscribe: (...a: unknown[]) => mockSubscribe(...a),
}))
// The inbox scope's team ids, read once at connect. Its filtering is covered
// by stream-inbox-scope.db.test.ts.
vi.mock('@/lib/server/domains/teams', () => ({
  teamIdsForPrincipal: vi.fn(async () => new Set()),
}))
vi.mock('@/lib/server/realtime/presence', () => ({
  markPresent: (...a: unknown[]) => mockMarkPresent(...a),
  refreshPresence: (...a: unknown[]) => mockRefreshPresence(...a),
  clearPresence: (...a: unknown[]) => mockClearPresence(...a),
}))
vi.mock('@/lib/server/domains/conversation/conversation.query', () => ({
  loadAuthors: vi.fn(async () => new Map()),
  toMessageDTO: vi.fn(),
  fallbackAuthor: vi.fn(),
  findBackfillCursor: vi.fn(),
  listMissedMessagesForBackfill: (...args: unknown[]) => mockBackfill(...args),
}))
vi.mock('@/lib/server/policy/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/policy/permissions')>()),
  permissionsForPrincipal: (...a: unknown[]) => mockPermissionsForPrincipal(...a),
}))
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  normalizePrincipalType: (t: string) => t,
}))
const mockSupportTicketsEnabled = vi.fn()
vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isConversationsEnabled: (...a: unknown[]) => mockConversationsEnabled(...a),
  isConversationsEnabledFor: () => mockConversationsEnabled(),
  isSupportTicketsEnabled: (...a: unknown[]) => mockSupportTicketsEnabled(...a),
}))
vi.mock('@/lib/server/functions/portal-access', () => ({
  resolvePortalAccessForRequest: (...a: unknown[]) => mockPortalAccess(...a),
}))
// The per-item check the stream runs: here the row comes from the
// conversations lookup and the decision from mockCanView, so each test drives
// existence and visibility separately. Real scope is covered by
// stream-actor-permissions.db.test.ts.
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  requeueUnansweredOnAgentOffline: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', async () => {
  const { NotFoundError } = await import('@/lib/shared/errors')
  return {
    assertConversationVisible: async (_id: unknown, actor: unknown) => {
      const row = await mockConversationFindFirst()
      if (!row || !mockCanView(actor, row).allowed) {
        throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
      }
      return row
    },
  }
})
const mockAcquireSlot = vi.fn()
vi.mock('@/lib/server/realtime/stream-connection-limit', () => ({
  streamLimiter: { acquire: (...a: unknown[]) => mockAcquireSlot(...a) },
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  getClientIp: () => '203.0.113.7',
}))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) },
}))

import { Route } from '../stream'
import { SSE_HEARTBEAT_INTERVAL_MS } from '@/lib/server/realtime/stream-heartbeat'
import { SSE_STREAM_KEEPALIVE_MS } from '@/lib/server/utils/sse'

type RouteOpts = { server: { handlers: { GET: (a: { request: Request }) => Promise<Response> } } }
const GET = (Route as unknown as { options: RouteOpts }).options.server.handlers.GET

const req = (qs: string, headers?: Record<string, string>) =>
  new Request(`http://test/api/chat/stream${qs}`, { headers })

/** Wait for the (async) stream start to run, then release the stream. */
async function settleAndClose(res: Response) {
  await vi.waitFor(() => expect(mockMarkPresent).toHaveBeenCalled())
  await res.body?.cancel()
}

/** Read frames off the SSE body until `want` shows up (or reads run out),
 *  then release the stream. Reads one chunk at a time rather than assuming a
 *  fixed count, since the underlying stream may coalesce or split enqueues. */
async function drainUntil(res: Response, want: string, maxReads = 10): Promise<string> {
  const reader = res.body!.getReader()
  let all = ''
  for (let i = 0; i < maxReads; i++) {
    const { value, done } = await reader.read()
    if (done) break
    all += new TextDecoder().decode(value)
    if (all.includes(want)) break
  }
  await reader.cancel()
  return all
}

/** The assignment-derived set a dashboard principal resolves to in this suite. */
const RESOLVED_PERMISSIONS: ReadonlySet<string> = new Set(['ticket.view'])

beforeEach(() => {
  vi.clearAllMocks()
  mockConversationsEnabled.mockResolvedValue(true)
  mockSupportTicketsEnabled.mockResolvedValue(true)
  mockVerifyStreamToken.mockReturnValue(null)
  mockGetSession.mockResolvedValue(null)
  mockPrincipalFindFirst.mockResolvedValue(undefined)
  mockConversationFindFirst.mockResolvedValue(undefined)
  mockTicketSelect.mockResolvedValue([])
  mockTicketFilter.mockReturnValue('MOCK_TICKET_FILTER_SQL')
  mockSubscribe.mockResolvedValue(async () => {})
  mockMarkPresent.mockResolvedValue(undefined)
  mockRefreshPresence.mockResolvedValue(undefined)
  mockClearPresence.mockResolvedValue(false)
  mockCanView.mockReturnValue({ allowed: true })
  mockPortalAccess.mockResolvedValue({ granted: true })
  mockAcquireSlot.mockReturnValue({ ok: true, release: vi.fn() })
  mockReadActivitySnapshot.mockResolvedValue(null)
  mockPermissionsForPrincipal.mockResolvedValue(RESOLVED_PERMISSIONS)
})

function tokenPrincipal(role: string, type = 'user', scope = 'dashboard') {
  mockVerifyStreamToken.mockReturnValue({ principalId: 'principal_tok', scope })
  mockPrincipalFindFirst.mockResolvedValue({ id: 'principal_tok', role, type })
}

function sessionPrincipal(role: string, type = 'user', scope = 'dashboard') {
  mockGetSession.mockResolvedValue({ session: { id: 'sess_1', scope }, user: { id: 'user_1' } })
  mockPrincipalFindFirst.mockResolvedValue({ id: 'principal_sess', role, type })
}

describe('GET /api/chat/stream - principal resolution', () => {
  it('401s with neither a stream token nor a session', async () => {
    const res = await GET({ request: req('?scope=inbox') })
    expect(res.status).toBe(401)
  })

  it('401s for a session user with no principal row', async () => {
    mockGetSession.mockResolvedValue({ user: { id: 'user_1' } })
    mockPrincipalFindFirst.mockResolvedValue(undefined)
    const res = await GET({ request: req('?scope=inbox') })
    expect(res.status).toBe(401)
  })

  it('401s an invalid or expired stream token without falling back to the session cookie', async () => {
    mockVerifyStreamToken.mockReturnValue(null)
    sessionPrincipal('user', 'user', 'portal')
    const res = await GET({ request: req('?conversationId=conversation_1&token=expired') })
    expect(res.status).toBe(401)
    expect(mockGetSession).not.toHaveBeenCalled()
  })

  it('401s for a valid-signature token whose principal no longer exists', async () => {
    mockVerifyStreamToken.mockReturnValue({ principalId: 'principal_gone', scope: 'dashboard' })
    mockPrincipalFindFirst.mockResolvedValue(undefined)
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(401)
  })
})

describe('GET /api/chat/stream - feature gate', () => {
  it('404s when every conversation surface is disabled', async () => {
    tokenPrincipal('admin')
    mockConversationsEnabled.mockResolvedValue(false)
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(404)
  })
})

describe('GET /api/chat/stream - inbox scope', () => {
  it('403s a non-team principal', async () => {
    tokenPrincipal('user')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(403)
    expect(mockSubscribe).not.toHaveBeenCalled()
  })

  it('opens an SSE stream on the inbox channel for a team member', async () => {
    sessionPrincipal('member')
    const res = await GET({ request: req('?scope=inbox') })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('text/event-stream')
    await settleAndClose(res)
    // The principal's own channel carries scope changes for the inbox filter.
    expect(mockSubscribe).toHaveBeenCalledWith(
      ['conversation:inbox', expect.stringMatching(/^inbox-scope:/)],
      expect.any(Function)
    )
  })

  it('403s a promoted team role carried on a non-dashboard token', async () => {
    tokenPrincipal('admin', 'user', 'widget')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(403)
    expect(mockSubscribe).not.toHaveBeenCalled()
  })

  it('403s a promoted team role carried on a non-dashboard session', async () => {
    sessionPrincipal('admin', 'user', 'widget')
    const res = await GET({ request: req('?scope=inbox') })
    expect(res.status).toBe(403)
    expect(mockSubscribe).not.toHaveBeenCalled()
  })
})

describe('GET /api/chat/stream - presence scope', () => {
  it('403s a non-team principal', async () => {
    sessionPrincipal('user')
    const res = await GET({ request: req('?scope=presence') })
    expect(res.status).toBe(403)
  })

  it('opens a heartbeat-only stream (no channels) for a team member', async () => {
    sessionPrincipal('admin')
    const res = await GET({ request: req('?scope=presence') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    // Presence subscribes to no channels - it only maintains the heartbeat.
    expect(mockSubscribe).toHaveBeenCalledWith([], expect.any(Function))
  })
})

describe('GET /api/chat/stream - conversationId scope', () => {
  it('subscribes a token-authed visitor to their conversation channel', async () => {
    tokenPrincipal('user', 'anonymous')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_tok',
    })
    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockSubscribe).toHaveBeenCalledWith(
      ['conversation:conversation_1'],
      expect.any(Function)
    )
    // Token streams were portal-gated at mint time; no re-check here.
    expect(mockPortalAccess).not.toHaveBeenCalled()
  })

  it('404s when the conversation does not exist (no existence leak)', async () => {
    tokenPrincipal('user')
    mockConversationFindFirst.mockResolvedValue(undefined)
    const res = await GET({ request: req('?conversationId=conversation_missing&token=t') })
    expect(res.status).toBe(404)
  })

  it('404s (not 403) when the policy denies viewing', async () => {
    tokenPrincipal('user')
    mockConversationFindFirst.mockResolvedValue({ id: 'conversation_1' })
    mockCanView.mockReturnValue({ allowed: false })
    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    expect(res.status).toBe(404)
  })

  it('re-gates a cookie-authed (non-team) visitor on portal access: denied -> 404', async () => {
    sessionPrincipal('user')
    mockPortalAccess.mockResolvedValue({ granted: false })
    const res = await GET({ request: req('?conversationId=conversation_1') })
    expect(res.status).toBe(404)
    expect(mockPortalAccess).toHaveBeenCalled()
    // Denied before the conversation is even looked up.
    expect(mockConversationFindFirst).not.toHaveBeenCalled()
  })

  it('allows a cookie-authed visitor once portal access is granted', async () => {
    sessionPrincipal('user')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_sess',
    })
    const res = await GET({ request: req('?conversationId=conversation_1') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockPortalAccess).toHaveBeenCalled()
    expect(mockSubscribe).toHaveBeenCalledWith(
      ['conversation:conversation_1'],
      expect.any(Function)
    )
  })

  it('skips the portal re-check for cookie-authed team members', async () => {
    sessionPrincipal('admin')
    mockConversationFindFirst.mockResolvedValue({ id: 'conversation_1' })
    const res = await GET({ request: req('?conversationId=conversation_1') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockPortalAccess).not.toHaveBeenCalled()
  })
})

describe('GET /api/chat/stream - actor permissions', () => {
  it('carries the assignment-derived set on a dashboard ticket stream', async () => {
    sessionPrincipal('member')
    mockTicketSelect.mockResolvedValue([{ id: 'ticket_1' }])
    const res = await GET({ request: req('?ticketId=ticket_1') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockPermissionsForPrincipal).toHaveBeenCalledWith('principal_sess', 'member')
    expect(mockTicketFilter).toHaveBeenCalledWith(
      expect.objectContaining({ permissions: RESOLVED_PERMISSIONS })
    )
  })

  it('carries the assignment-derived set on a dashboard conversation stream', async () => {
    tokenPrincipal('member')
    mockConversationFindFirst.mockResolvedValue({ id: 'conversation_1' })
    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockCanView.mock.calls[0][0].permissions).toBe(RESOLVED_PERMISSIONS)
  })

  it.each(['widget', 'portal'])(
    'carries no permissions for a teammate on a %s token',
    async (scope) => {
      tokenPrincipal('admin', 'user', scope)
      mockConversationFindFirst.mockResolvedValue({ id: 'conversation_1' })
      mockCanView.mockReturnValue({ allowed: false })
      const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
      expect(res.status).toBe(404)
      expect(mockPermissionsForPrincipal).not.toHaveBeenCalled()
      expect([...mockCanView.mock.calls[0][0].permissions]).toEqual([])
    }
  )

  it('carries no permissions for a teammate on a portal session', async () => {
    sessionPrincipal('admin', 'user', 'portal')
    mockConversationFindFirst.mockResolvedValue({ id: 'conversation_1' })
    mockCanView.mockReturnValue({ allowed: false })
    const res = await GET({ request: req('?conversationId=conversation_1') })
    expect(res.status).toBe(404)
    expect(mockPermissionsForPrincipal).not.toHaveBeenCalled()
    expect([...mockCanView.mock.calls[0][0].permissions]).toEqual([])
  })
})

describe('GET /api/chat/stream - no scope', () => {
  it('400s when neither scope nor conversationId is supplied', async () => {
    tokenPrincipal('admin')
    const res = await GET({ request: req('?token=t') })
    expect(res.status).toBe(400)
  })
})

describe('GET /api/chat/stream - ticketId scope (unified inbox §3.2, M3)', () => {
  it('403s a non-team principal', async () => {
    tokenPrincipal('user')
    const res = await GET({ request: req('?ticketId=ticket_1&token=t') })
    expect(res.status).toBe(403)
    expect(mockSubscribe).not.toHaveBeenCalled()
    // Rejected on role alone — never even queries the ticket.
    expect(mockTicketSelect).not.toHaveBeenCalled()
  })

  it('opens an SSE stream on the ticket channel for a team member who can view it', async () => {
    sessionPrincipal('member')
    mockTicketSelect.mockResolvedValue([{ id: 'ticket_1' }])
    const res = await GET({ request: req('?ticketId=ticket_1') })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('text/event-stream')
    await settleAndClose(res)
    expect(mockSubscribe).toHaveBeenCalledWith(['ticket:ticket_1'], expect.any(Function))
  })

  it('404s (not 403) when the ticket does not exist or ticketFilter denies it (no existence leak)', async () => {
    sessionPrincipal('member')
    mockTicketSelect.mockResolvedValue([])
    const res = await GET({ request: req('?ticketId=ticket_missing') })
    expect(res.status).toBe(404)
    expect(mockSubscribe).not.toHaveBeenCalled()
  })

  it('404s when every ticket surface is disabled (both supportTickets and conversations off)', async () => {
    sessionPrincipal('member')
    mockSupportTicketsEnabled.mockResolvedValue(false)
    mockConversationsEnabled.mockResolvedValue(false)
    const res = await GET({ request: req('?ticketId=ticket_1') })
    expect(res.status).toBe(404)
  })

  it('allows a ticket stream when supportTickets is on even though conversations is off', async () => {
    sessionPrincipal('member')
    mockSupportTicketsEnabled.mockResolvedValue(true)
    mockConversationsEnabled.mockResolvedValue(false)
    mockTicketSelect.mockResolvedValue([{ id: 'ticket_1' }])
    const res = await GET({ request: req('?ticketId=ticket_1') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
  })

  it('never touches the conversations gate check for a non-ticket, non-conversation request path', async () => {
    // Sanity: the plain inbox scope is unaffected by the new ticket-gate branch.
    tokenPrincipal('member')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(200)
    await settleAndClose(res)
    expect(mockConversationsEnabled).toHaveBeenCalled()
    expect(mockSupportTicketsEnabled).not.toHaveBeenCalled()
  })
})

describe('GET /api/chat/stream - connection cap (Phase 6 R1)', () => {
  it('503s when the connection limiter refuses a slot', async () => {
    tokenPrincipal('member')
    mockAcquireSlot.mockReturnValueOnce({ ok: false, release: vi.fn() })
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(503)
    // Refused before any stream setup — presence must never be marked.
    expect(mockMarkPresent).not.toHaveBeenCalled()
  })

  it('reserves the slot keyed on the client IP, only after auth + scope pass', async () => {
    tokenPrincipal('member')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    expect(res.status).toBe(200)
    expect(mockAcquireSlot).toHaveBeenCalledWith('203.0.113.7')
    await settleAndClose(res)
  })

  it('does NOT reserve a slot when auth fails (cap gate is the last gate)', async () => {
    // No principal → 401 well before the cap gate, so no slot is consumed.
    const res = await GET({ request: req('?scope=inbox') })
    expect(res.status).toBe(401)
    expect(mockAcquireSlot).not.toHaveBeenCalled()
  })

  it('releases the slot when the stream tears down', async () => {
    const release = vi.fn()
    mockAcquireSlot.mockReturnValue({ ok: true, release })
    tokenPrincipal('member')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    await settleAndClose(res)
    await vi.waitFor(() => expect(release).toHaveBeenCalled())
  })
})

describe('GET /api/chat/stream - assistant activity snapshot replay', () => {
  it.each(['delayed', 'in buffer', 'second in buffer'])(
    'keeps an older preview off a backfilled reply (%s)',
    async (mode) => {
      const duplicate = mode !== 'delayed'
      tokenPrincipal('user', 'anonymous')
      mockConversationFindFirst.mockResolvedValue({
        id: 'conversation_1',
        visitorPrincipalId: 'principal_tok',
      })
      let send!: (channel: string, message: string) => void
      mockSubscribe.mockImplementation(async (_channels, deliver) => {
        send = deliver
        return async () => {}
      })
      const message = {
        id: 'message_answer',
        conversationId: 'conversation_1',
        senderType: 'agent',
        content: 'Refund approved.',
      }
      mockBackfill.mockImplementationOnce(async () => {
        const offer = (frame: unknown) => send('conversation:conversation_1', JSON.stringify(frame))
        offer({ kind: 'assistant_activity', status: 'thinking' })
        offer({ kind: 'assistant_delta', text: 'Stale proposal' })
        if (duplicate) {
          offer({ kind: 'message', message })
          offer({ kind: 'assistant_delta', text: 'New question' })
        }
        offer({ kind: 'typing', side: 'agent' })
        return mode === 'second in buffer'
          ? [{ ...message, id: 'message_first', content: 'I can check' }, message]
          : [message]
      })
      const res = await GET({
        request: req('?conversationId=conversation_1&token=t', {
          'last-event-id': 'message_previous',
        }),
      })
      const body = await drainUntil(res, 'event: typing')
      expect(body.match(/Refund approved\./g)).toHaveLength(1)
      if (duplicate) expect(body).toContain('New question')
      expect(body).not.toContain('Stale proposal')
      expect(body).not.toContain('event: assistant_activity')
    }
  )

  it('buffers live replies until a fresh subscriber has checked the activity', async () => {
    tokenPrincipal('user', 'anonymous')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_tok',
    })
    let send!: (channel: string, message: string) => void
    mockSubscribe.mockImplementation(async (_channels, deliver) => {
      send = deliver
      return async () => {}
    })
    mockReadActivitySnapshot.mockImplementationOnce(async () => {
      send(
        'conversation:conversation_1',
        JSON.stringify({
          kind: 'message',
          message: {
            id: 'message_answer',
            conversationId: 'conversation_1',
            senderType: 'agent',
            content: 'Refund approved.',
          },
        })
      )
      send('conversation:conversation_1', JSON.stringify({ kind: 'typing', side: 'agent' }))
      return { kind: 'assistant_activity', conversationId: 'conversation_1', status: 'thinking' }
    })
    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    await vi.waitFor(() => expect(mockReadActivitySnapshot).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    send(
      'conversation:conversation_1',
      JSON.stringify({ kind: 'typing', side: 'agent', check: 'last-frame' })
    )
    const body = await drainUntil(res, 'last-frame')
    expect(body).toContain('Refund approved.')
    // A cleared frame must not arrive after the public reply.
    expect(body.slice(body.indexOf('Refund approved.'))).not.toContain('event: assistant_activity')
  })

  it('replays a pending Quinn activity snapshot as an SSE frame for a fresh conversation subscriber', async () => {
    tokenPrincipal('user', 'anonymous')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_tok',
    })
    mockReadActivitySnapshot.mockResolvedValue({
      kind: 'assistant_activity',
      conversationId: 'conversation_1',
      status: 'thinking',
      at: '2026-01-01T00:00:00.000Z',
    })

    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    expect(res.status).toBe(200)
    const body = await drainUntil(res, 'assistant_activity')

    expect(mockReadActivitySnapshot).toHaveBeenCalledWith('conversation_1')
    expect(body).toContain('event: assistant_activity')
    expect(body).toContain('"status":"thinking"')
  })

  it('reads the snapshot only after subscribing (no gap between subscribe and replay)', async () => {
    tokenPrincipal('user', 'anonymous')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_tok',
    })
    const order: string[] = []
    mockSubscribe.mockImplementation(async () => {
      order.push('subscribe')
      return async () => {}
    })
    mockReadActivitySnapshot.mockImplementation(async () => {
      order.push('read-snapshot')
      return null
    })

    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    await settleAndClose(res)
    await vi.waitFor(() => expect(mockReadActivitySnapshot).toHaveBeenCalled())

    expect(order).toEqual(['subscribe', 'read-snapshot'])
  })

  it('emits no frame and never reads the snapshot for the inbox/presence scopes', async () => {
    tokenPrincipal('member')
    const res = await GET({ request: req('?scope=inbox&token=t') })
    await settleAndClose(res)
    expect(mockReadActivitySnapshot).not.toHaveBeenCalled()
  })

  it('emits nothing extra when no turn is in flight (snapshot miss)', async () => {
    tokenPrincipal('user', 'anonymous')
    mockConversationFindFirst.mockResolvedValue({
      id: 'conversation_1',
      visitorPrincipalId: 'principal_tok',
    })
    mockReadActivitySnapshot.mockResolvedValue(null)

    const res = await GET({ request: req('?conversationId=conversation_1&token=t') })
    await settleAndClose(res)
    expect(mockReadActivitySnapshot).toHaveBeenCalledWith('conversation_1')
  })
})

describe('GET /api/chat/stream - teardown keeps the workspace scope', () => {
  it('clears presence inside the request workspace scope when the client disconnects', async () => {
    const { createWorkspaceScope, getWorkspaceScope, runWithWorkspaceScope } =
      await import('@/lib/server/workspaces/workspace-context')
    const scope = createWorkspaceScope({
      workspace: { workspaceKey: 'inst_stream' },
      db: {},
      sql: {},
      origin: 'request',
      secrets: { secretKey: 'd'.repeat(64), storage: null, storageProblem: 'not read here' },
    } as never)
    tokenPrincipal('member')
    let scopeSeenByClear: string | null | undefined
    mockClearPresence.mockImplementation(async () => {
      scopeSeenByClear = getWorkspaceScope()?.workspace.workspaceKey ?? null
      return false
    })

    // Opened inside a workspace scope, exactly as the middleware would run it…
    const controller = new AbortController()
    const request = new Request('http://test/api/chat/stream?scope=inbox&token=t', {
      signal: controller.signal,
    })
    const res = await runWithWorkspaceScope(scope, () => GET({ request }))
    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(mockMarkPresent).toHaveBeenCalled())

    // …and aborted from outside it, which is where the runtime fires the
    // signal. Teardown must not see an empty scope.
    expect(getWorkspaceScope()).toBeNull()
    controller.abort()
    await vi.waitFor(() => expect(mockClearPresence).toHaveBeenCalled())
    expect(scopeSeenByClear).toBe('inst_stream')
  })
})

describe('GET /api/chat/stream - abandoned heartbeat timeout', () => {
  it('stops polling presence and unsubscribes when pings go unconsumed', async () => {
    vi.useFakeTimers()
    try {
      sessionPrincipal('admin')
      const unsub = vi.fn(async () => {})
      mockSubscribe.mockResolvedValue(unsub)
      const res = await GET({ request: req('?scope=presence') })
      expect(res.status).toBe(200)
      await vi.advanceTimersByTimeAsync(0)
      expect(mockMarkPresent).toHaveBeenCalled()

      // Nobody is reading the body — the shape of a tab that has gone away
      // without aborting the request. Two unconsumed pings tear it down.
      await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_INTERVAL_MS)
      expect(mockRefreshPresence).not.toHaveBeenCalled()
      expect(mockClearPresence).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_INTERVAL_MS)
      expect(mockClearPresence).toHaveBeenCalled()
      expect(unsub).toHaveBeenCalled()
      expect(mockRefreshPresence).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes presence while the consumer is still reading pings', async () => {
    vi.useFakeTimers()
    const reader = { current: null as ReadableStreamDefaultReader<Uint8Array> | null }
    try {
      sessionPrincipal('admin')
      const res = await GET({ request: req('?scope=presence') })
      await vi.advanceTimersByTimeAsync(0)
      expect(mockMarkPresent).toHaveBeenCalled()

      reader.current = res.body!.getReader()
      // Drain the connect frames (`retry` + `: connected`) so the queue is
      // empty before the first ping — otherwise heartbeatPing reports
      // unconsumed and never refreshes presence.
      const decoder = new TextDecoder()
      let opened = ''
      while (!opened.includes(': connected')) {
        const { value, done } = await reader.current.read()
        if (done) break
        opened += decoder.decode(value)
      }
      // A live consumer keeps reading, keepalives included, so the queue is
      // empty whenever the heartbeat looks at it.
      for (let t = 0; t < SSE_HEARTBEAT_INTERVAL_MS; t += SSE_STREAM_KEEPALIVE_MS) {
        await vi.advanceTimersByTimeAsync(SSE_STREAM_KEEPALIVE_MS)
        await reader.current.read()
      }
      expect(mockRefreshPresence).toHaveBeenCalled()
      expect(mockClearPresence).not.toHaveBeenCalled()
    } finally {
      await reader.current?.cancel().catch(() => {})
      vi.useRealTimers()
    }
  })
})
