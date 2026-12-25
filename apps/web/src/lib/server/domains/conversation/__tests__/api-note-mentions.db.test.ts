/**
 * An @mention in an internal note written through the REST API or MCP, over
 * real rows: the composer's directive `[@ id="principal_..." label="Name"]`
 * naming a current teammate becomes a mention, so the note stores the mention
 * row and rings the teammate's bell exactly as a note typed in the inbox does,
 * the notice naming the workspace key. An id that is not a current teammate
 * (unknown, a customer) is kept as the plain text `@Name`: no mention node, no
 * row, no notice, and no id in the stored doc.
 *
 * Real here: the key, its auth, the routes and the MCP tool, the parser, the
 * note services, the mention sync, the bell's target resolver and hook.
 * Stood in for: realtime fan-out and the event bus (the mention event it
 * receives is replayed straight into the bell hook).
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type { ConversationId, PrincipalId, RoleId, TicketId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))

vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))

vi.mock('@/lib/server/domains/tickets/ticket.webhooks', () => ({
  emitTicketCreated: vi.fn().mockResolvedValue(undefined),
  emitTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
  emitTicketAssigned: vi.fn().mockResolvedValue(undefined),
  emitTicketReplied: vi.fn().mockResolvedValue(undefined),
  emitTicketNoteAdded: vi.fn().mockResolvedValue(undefined),
  emitTicketExternalStatusChanged: vi.fn().mockResolvedValue(undefined),
}))

// The event bus is a spy; the mention event it is handed is replayed into the
// bell hook below.
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>()
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value === 'function' ? vi.fn().mockResolvedValue(undefined) : value,
    ])
  )
})

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('better-auth/oauth2', () => ({
  verifyAccessTokenRequest: vi.fn(async () => {
    throw new Error('not a JWT')
  }),
  requestToResourceInput: vi.fn(() => ({})),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessageMentions,
  conversationMessages,
  eq,
  inAppNotifications,
  roles,
} from '@/lib/server/db'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import { ALL_PERMISSIONS, SYSTEM_ROLES } from '@/lib/shared/permissions'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import { seedConversation, seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import { dispatchConversationNoteMentioned } from '@/lib/server/events/dispatch'
import { getConversationNoteMentionedTargets } from '@/lib/server/events/targets'
import { notificationHook } from '@/lib/server/events/handlers/notification'
import type { EventData } from '@/lib/server/events/types'
import { resolveAuthContext } from '@/lib/server/mcp/handler'
import { registerTicketTools } from '@/lib/server/mcp/tools/tickets'
import { Route as ConversationNoteRoute } from '@/routes/api/v1/conversations/$conversationId.note'
import { Route as TicketNoteRoute } from '@/routes/api/v1/tickets/$ticketId.note'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: conversationMessageMentions.id })
      .from(conversationMessageMentions)
      .limit(0)
  },
})

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.mocked(dispatchConversationNoteMentioned).mockClear()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const KEY_NAME = 'Slack bridge'

async function workspaceKey(): Promise<string> {
  const creator = await seedPerson('creator', 'admin')
  const [manager] = await testDb
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.key, SYSTEM_ROLES.MANAGER))
  const { plainTextKey } = await createApiKey(
    { name: KEY_NAME, kind: 'workspace', scopes: API_KEY_SCOPES, roleId: manager.id as RoleId },
    creator.id,
    { permissions: ALL_PERMISSIONS, role: 'admin' }
  )
  return plainTextKey
}

type Handler = (a: { request: Request; params: Record<string, string> }) => Promise<Response>
const post = (route: unknown): Handler =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers
    .POST

async function postNote(
  route: unknown,
  token: string,
  params: Record<string, string>,
  content: string
): Promise<{ id: string }> {
  const res = await post(route)({
    request: new Request('https://example.com/api/v1/x/note', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }),
    params,
  })
  expect(res.status).toBe(201)
  return ((await res.json()) as { data: { id: string } }).data
}

async function mentionRows(messageId: string) {
  const rows = await testDb
    .select({ principalId: conversationMessageMentions.principalId })
    .from(conversationMessageMentions)
    .where(eq(conversationMessageMentions.conversationMessageId, messageId as never))
  return rows.map((r) => r.principalId).sort()
}

async function storedDoc(messageId: string): Promise<string> {
  const [row] = await testDb
    .select({ contentJson: conversationMessages.contentJson })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId as never))
  return JSON.stringify(row.contentJson)
}

/** Replay the mention event the note raised into the bell; returns the rows it rang. */
async function ringBells() {
  const calls = vi.mocked(dispatchConversationNoteMentioned).mock.calls
  expect(calls).toHaveLength(1)
  const [actor, data] = calls[0]
  const event = {
    id: 'evt-mention',
    type: 'conversation.note_mentioned',
    timestamp: new Date().toISOString(),
    actor,
    data,
  } as unknown as EventData
  const target = await getConversationNoteMentionedTargets(event)
  expect(target).not.toBeNull()
  await notificationHook.run(event, target!.target, target!.config)
  return testDb
    .select({
      principalId: inAppNotifications.principalId,
      title: inAppNotifications.title,
      body: inAppNotifications.body,
    })
    .from(inAppNotifications)
}

describe('a note written through the API', () => {
  it('mentions a teammate: stores the mention row and rings their bell, naming the key', async () => {
    const token = await workspaceKey()
    const mate = await seedPerson('Casey Mate', 'member')
    const { conversation } = await seedConversation({})

    const note = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `Heads up [@ id="${mate.id}" label="Casey Mate"] can you look?`
    )

    expect(await mentionRows(note.id)).toEqual([mate.id])
    expect(await storedDoc(note.id)).toContain('"mention"')
    const bells = await ringBells()
    expect(bells.map((b) => b.principalId)).toEqual([mate.id])
    expect(`${bells[0].title} ${bells[0].body}`).toContain(KEY_NAME)
    expect(`${bells[0].title} ${bells[0].body}`).toContain('@Casey Mate')
    expect(`${bells[0].title} ${bells[0].body}`).not.toContain('principal_')
  })

  it('keeps an id that is not a current teammate as plain text, with no row or notice', async () => {
    const token = await workspaceKey()
    const customer = await seedPerson('Pat Customer', 'user')
    const unknown = 'principal_01m98exay6e8h9qgfsgckp2crm' as PrincipalId
    const { conversation } = await seedConversation({})

    const note = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `cc [@ id="${unknown}" label="Ghost"] and [@ id="${customer.id}" label="Pat"]`
    )

    expect(await mentionRows(note.id)).toEqual([])
    expect(dispatchConversationNoteMentioned).not.toHaveBeenCalled()
    const doc = await storedDoc(note.id)
    expect(doc).not.toContain('"mention"')
    expect(doc).not.toContain('principal_')
    expect(doc).toContain('cc @Ghost and @Pat')
  })

  it('keeps the marks on a mention of someone outside the team written as text', async () => {
    const token = await workspaceKey()
    const customer = await seedPerson('Pat Customer', 'user')
    const { conversation } = await seedConversation({})

    const note = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `cc **[@ id="${customer.id}" label="Pat"]** now`
    )

    expect(await mentionRows(note.id)).toEqual([])
    expect(await storedDoc(note.id)).toContain(
      '{"text":"@Pat","type":"text","marks":[{"type":"bold"}]}'
    )
  })

  it('keeps a malformed id as plain text instead of refusing the note', async () => {
    const token = await workspaceKey()
    const { conversation } = await seedConversation({})

    const note = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `ping [@ id="foo" label="Foo"] please`
    )

    expect(await mentionRows(note.id)).toEqual([])
    expect(dispatchConversationNoteMentioned).not.toHaveBeenCalled()
    const doc = await storedDoc(note.id)
    expect(doc).not.toContain('"mention"')
    expect(doc).toContain('ping @Foo please')
  })

  it('still mentions a teammate when the same note holds malformed ids', async () => {
    const badId = 'principal_01m9zzzzzzzzzzzzzzzzzzzzzz'
    const token = await workspaceKey()
    const mate = await seedPerson('Casey Mate', 'member')
    const { conversation } = await seedConversation({})

    const note = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `[@ id="${mate.id}" label="Casey Mate"] with [@ id="foo" label="Foo"] and ` +
        `[@ id="${badId}" label="Bad"]`
    )

    expect(await mentionRows(note.id)).toEqual([mate.id])
    const doc = await storedDoc(note.id)
    expect(doc).toContain(' with @Foo and @Bad')
    expect(doc).toContain(mate.id)
    expect(doc).not.toContain(badId)
    const bells = await ringBells()
    expect(bells.map((b) => b.principalId)).toEqual([mate.id])
  })

  it('mentions a teammate written where markdown reads a link definition target', async () => {
    const token = await workspaceKey()
    const mate = await seedPerson('Quinn', 'member')
    const other = await seedPerson('Casey Mate', 'member')
    const customer = await seedPerson('Pat Customer', 'user')
    const { conversation } = await seedConversation({})
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })

    const alone = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `[FYI]: [@ id="${mate.id}" label="Quinn"]`
    )
    expect(await mentionRows(alone.id)).toEqual([mate.id])
    expect(await storedDoc(alone.id)).toContain('[FYI]: ')

    // A quote ending the next line does not make the line a definition.
    const quoted = await postNote(
      ConversationNoteRoute,
      token,
      { conversationId: conversation.id as ConversationId },
      `[FYI]: [@ id="${mate.id}" label="Quinn"]\nplease look"`
    )
    expect(await mentionRows(quoted.id)).toEqual([mate.id])
    expect(await storedDoc(quoted.id)).toContain('{"text":"[FYI]: ","type":"text"}')

    const withText = await postNote(
      TicketNoteRoute,
      token,
      { ticketId: ticket.id as TicketId },
      `[Owner]: [@ id="${customer.id}" label="Pat"]\nplease take this one [@ id="${other.id}" label="Casey Mate"]`
    )
    expect(await mentionRows(withText.id)).toEqual([other.id])
    const doc = await storedDoc(withText.id)
    expect(doc).toContain('[Owner]: @Pat')
    expect(doc).toContain('please take this one')
    expect(doc).not.toContain(customer.id)
  })

  it('still mentions a teammate when another line holds a directive no mention can sit in', async () => {
    const token = await workspaceKey()
    const quinn = await seedPerson('Quinn', 'member')
    const emily = await seedPerson('Emily', 'member')
    const { conversation } = await seedConversation({})
    const params = { conversationId: conversation.id as ConversationId }

    // An image's alt cannot hold a mention, so that directive reads as @Name.
    const alt = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `![[@ id="${emily.id}" label="Emily"]](https://x.test/i.png)\n\n` +
        `**Note** id="main"] stays, and [@ id="${quinn.id}" label="Quinn"] should be notified`
    )
    expect(await mentionRows(alt.id)).toEqual([quinn.id])
    const altDoc = await storedDoc(alt.id)
    expect(altDoc).toContain('"alt":"@Emily"')
    expect(altDoc).toContain(' id=\\"main\\"] stays, and ')
    expect(altDoc).not.toContain(emily.id)

    // A quote in a label breaks the definition's title, so markdown reads the
    // lines as a paragraph, and both teammates are mentioned.
    const oddTitle = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `[x]: https://x.test '[@ id="${emily.id}" label="it's"]\nplease [@ id="${quinn.id}" label="Quinn"] look'`
    )
    expect(await mentionRows(oddTitle.id)).toEqual([emily.id, quinn.id].sort())

    // Text after a table row's last pipe is dropped, the directive with it.
    const table = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `| owner | [@ id="${quinn.id}" label="Quinn"] |\n|---|---|\n| a | b | cc [@ id="${emily.id}" label="Emily"]`
    )
    expect(await mentionRows(table.id)).toEqual([quinn.id])
    expect(await storedDoc(table.id)).not.toContain(emily.id)
  })

  it('reads typed references and escapes as text without forging or hiding a mention', async () => {
    const token = await workspaceKey()
    const quinn = await seedPerson('Quinn', 'member')
    const emily = await seedPerson('Emily', 'member')
    const { conversation } = await seedConversation({})
    const params = { conversationId: conversation.id as ConversationId }

    // Private-use characters spelled as references cannot pass for a placeholder.
    const alt = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `![[@ id="${emily.id}" label="Emily"]](https://x.test/i.png) %&#xE000;0 &#xE001;%`
    )
    expect(await mentionRows(alt.id)).toEqual([])
    const altDoc = await storedDoc(alt.id)
    expect(altDoc).toContain('"alt":"@Emily"')
    expect(altDoc).not.toContain('"mention"')
    expect(altDoc).not.toContain(emily.id)

    const twice = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `[@ id="${quinn.id}" label="Quinn"] and %&#57344;0 &#57345;%`
    )
    expect(await mentionRows(twice.id)).toEqual([quinn.id])
    expect((await storedDoc(twice.id)).match(/"type":"mention"/g)).toHaveLength(1)

    // An escaped directive stays text; one its label runs into is still a mention.
    const escaped = await postNote(
      ConversationNoteRoute,
      token,
      params,
      `\\[@ id="x" label="oops [@ id="${quinn.id}" label="Quinn"] tail`
    )
    expect(await mentionRows(escaped.id)).toEqual([quinn.id])
    const escapedDoc = await storedDoc(escaped.id)
    expect(escapedDoc.split(quinn.id)).toHaveLength(2)
    expect(escapedDoc).toContain('"type":"mention"')
  })

  it('mentions a teammate on a ticket note', async () => {
    const token = await workspaceKey()
    const mate = await seedPerson('Casey Mate', 'member')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })

    const note = await postNote(
      TicketNoteRoute,
      token,
      { ticketId: ticket.id as TicketId },
      `[@ id="${mate.id}" label="Casey Mate"] refund approved?`
    )

    expect(await mentionRows(note.id)).toEqual([mate.id])
    const bells = await ringBells()
    expect(bells.map((b) => b.principalId)).toEqual([mate.id])
  })
})

describe('a note written through MCP', () => {
  type ToolHandler = (args: Record<string, unknown>) => Promise<CallToolResult>

  it('add_ticket_note mentions a teammate and keeps a stranger as text', async () => {
    const token = await workspaceKey()
    const mate = await seedPerson('Casey Mate', 'member')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })

    const auth = await resolveAuthContext(
      new Request('https://example.com/api/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
    )
    if (auth instanceof Response) throw new Error(`MCP auth refused: ${auth.status}`)
    const tools = new Map<string, ToolHandler>()
    registerTicketTools(
      {
        registerTool: (name: string, _config: unknown, handler: ToolHandler) =>
          tools.set(name, handler),
      } as never,
      auth
    )

    const result = await tools.get('add_ticket_note')!({
      ticketId: ticket.id,
      content: `[@ id="${mate.id}" label="Casey Mate"] and [@ id="${requester.id}" label="Req"]`,
    })
    expect(result.isError).toBeFalsy()
    const { id } = JSON.parse((result.content[0] as { text: string }).text) as { id: string }

    expect(await mentionRows(id)).toEqual([mate.id])
    const doc = await storedDoc(id)
    expect(doc).toContain('@Req')
    expect(doc).not.toContain(requester.id)
    const bells = await ringBells()
    expect(bells.map((b) => b.principalId)).toEqual([mate.id])
  })
})
