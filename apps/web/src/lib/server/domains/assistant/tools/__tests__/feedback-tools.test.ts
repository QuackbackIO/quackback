import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { generateId, toUuid } from '@quackback/ids'
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { principal, posts, boards, conversations, conversationMessages, sql } from '@/lib/server/db'
import { makeAssistantToolContext } from '../../assistant.toolspec'
import { executeListFeedback, executeFeedbackStats, flexibleDatetime } from '../feedback-tools'
import { workspaceConversationSource } from '../../workspace-retrieval'
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select().from(posts).limit(0)
  },
})
describe.skipIf(!fixture.available)('workspace reads with real DB', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  const context = () =>
    makeAssistantToolContext({
      actor: {
        principalId: generateId('principal'),
        principalType: 'user',
        role: 'admin',
        segmentIds: new Set(),
        permissions: new Set([PERMISSIONS.POST_VIEW_PRIVATE, PERMISSIONS.CONVERSATION_VIEW_ALL]),
      },
      db: testDb,
      assistantPrincipalId: generateId('principal'),
      audience: 'team',
      role: 'workspace_assistant',
      conversationId: null,
      workspaceThreadKey: 'test',
      knowledge: { sources: new Set(['post']), status: false },
    })
  it('lists and aggregates citable post IDs while excluding deleted posts', async () => {
    const [author] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    const [board] = await testDb
      .insert(boards)
      .values({ name: 'Test board', slug: `test-${generateId('board')}` })
      .returning()
    const [post] = await testDb
      .insert(posts)
      .values({
        boardId: board.id,
        principalId: author.id,
        title: 'CSV request',
        content: 'Export feedback',
        voteCount: 7,
      })
      .returning()
    await testDb.insert(posts).values({
      boardId: board.id,
      principalId: author.id,
      title: 'Deleted',
      content: 'Gone',
      voteCount: 100,
      deletedAt: new Date(),
    })
    const ctx = context()
    const list = await executeListFeedback({ boardSlug: board.slug }, ctx)
    expect(list.items.map((item) => item.id)).toEqual([post.id])
    expect(list.items[0]?.title).toBe('CSV request')
    expect(list.items[0]?.title).not.toContain('"""')
    expect(list.note).toBeTruthy()
    expect(ctx.ledger.sources.get(post.id)?.url).toContain(post.id)
    const stats = await executeFeedbackStats({ groupBy: 'board' }, ctx)
    const group = stats.groups.find((group) => group.postId === post.id)
    expect(group).toMatchObject({ count: 1, votes: 7 })
    expect(group?.url).toContain(post.id)
  })
  it('fails closed for public audience even with the workspace role', async () => {
    const ctx = context()
    ctx.audience = 'public'
    expect(await executeListFeedback({}, ctx)).toEqual({ items: [] })
    expect(await executeFeedbackStats({ groupBy: 'board' }, ctx)).toEqual({ groups: [] })
    expect(
      await workspaceConversationSource(true).retrieve('billing', 'public', { topK: 5 })
    ).toEqual([])
  })
  it('limits distinct conversations instead of repeated matching messages', async () => {
    const [author] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    const rows = await testDb
      .insert(conversations)
      .values([
        { visitorPrincipalId: author.id, channel: 'messenger', subject: 'Busy billing' },
        { visitorPrincipalId: author.id, channel: 'messenger', subject: 'Other billing' },
      ])
      .returning()
    // More than the whole recent window belongs to one thread.
    await testDb.execute(sql`
      INSERT INTO ${conversationMessages}
        (id, conversation_id, principal_id, sender_type, content, created_at)
      SELECT gen_random_uuid(), ${toUuid(rows[0].id)}::uuid, ${toUuid(author.id)}::uuid,
        'visitor', 'billing repeated ' || i, now() + i * interval '1 second'
      FROM generate_series(1, 2100) i
    `)
    await testDb.insert(conversationMessages).values({
      conversationId: rows[1].id,
      principalId: author.id,
      senderType: 'visitor',
      content: 'billing other ancientglacier',
      createdAt: new Date(100_000),
    })
    const result = await workspaceConversationSource(false, false, context().actor).retrieve(
      'billing',
      'team',
      { topK: 2 }
    )
    expect(result.map((row) => row.id)).toEqual(rows.map((row) => row.id))
    expect(result[0].excerpt).toBe('billing repeated 2100')
    const historical = await workspaceConversationSource(false, false, context().actor).retrieve(
      'ancientglacier',
      'team',
      { topK: 1 }
    )
    expect(historical.map((row) => row.id)).toEqual([rows[1].id])
  })
  it('breaks ties at the batch and result boundaries without returning an internal or deleted message', async () => {
    const [author] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    const at = new Date()
    const rows = await testDb
      .insert(conversations)
      .values(
        Array.from({ length: 400 }, () => ({
          assignedAgentPrincipalId: author.id,
          visitorPrincipalId: author.id,
          channel: 'messenger' as const,
        }))
      )
      .returning({ id: conversations.id })
    const ids = rows.map((row) => row.id).sort()
    await testDb.insert(conversationMessages).values(
      rows.map((row) => ({
        conversationId: row.id,
        principalId: author.id,
        senderType: 'visitor' as const,
        content: 'Kingfisher arrival',
        createdAt: at,
      }))
    )
    for (const visibility of [{ isInternal: true }, { deletedAt: at }]) {
      await testDb.insert(conversationMessages).values({
        conversationId: ids[0],
        principalId: author.id,
        senderType: 'agent',
        content: 'Kingfisher hidden',
        createdAt: new Date(at.getTime() + 1000),
        ...visibility,
      })
    }
    const newest = await workspaceConversationSource(false, false, context().actor).retrieve(
      'kingfisher',
      'team',
      { topK: 3 }
    )
    expect(newest.map((row) => row.id)).toEqual(ids.slice(0, 3))
    expect(newest.every((row) => row.excerpt === 'Kingfisher arrival')).toBe(true)

    // Every recent candidate belongs to someone else. A scoped viewer
    // must still find an older unassigned conversation.
    const [open] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: author.id, channel: 'messenger' })
      .returning()
    await testDb.insert(conversationMessages).values({
      conversationId: open.id,
      principalId: author.id,
      senderType: 'visitor',
      content: 'Kingfisher older',
      createdAt: new Date(at.getTime() - 1000),
    })
    const member = {
      ...context().actor,
      role: 'member' as const,
      permissions: new Set([PERMISSIONS.CONVERSATION_VIEW]),
    }
    const visible = await workspaceConversationSource(false, false, member).retrieve(
      'kingfisher',
      'team',
      { topK: 1 }
    )
    expect(visible.map((row) => row.id)).toEqual([open.id])
  })
  it('searches across customers only on the explicit team adapter and honors internal-note controls', async () => {
    const [author] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    // Assigned to someone else with no team, so a scoped viewer cannot see it.
    const [assignee] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    const [conversation] = await testDb
      .insert(conversations)
      .values({
        visitorPrincipalId: author.id,
        channel: 'messenger',
        subject: 'Billing',
        assignedAgentPrincipalId: assignee.id,
      })
      .returning()
    await testDb.insert(conversationMessages).values({
      conversationId: conversation.id,
      principalId: author.id,
      senderType: 'visitor',
      content: 'Billing payment question',
      isInternal: false,
    })
    await testDb.insert(conversationMessages).values({
      conversationId: conversation.id,
      principalId: author.id,
      senderType: 'agent',
      content: 'Confidential billing investigation',
      isInternal: true,
    })
    expect(
      await workspaceConversationSource(false, false, context().actor).retrieve(
        'confidential',
        'team',
        { topK: 5 }
      )
    ).toEqual([])
    const items = await workspaceConversationSource(true, true, context().actor).retrieve(
      'confidential billing',
      'team',
      { topK: 5 }
    )
    expect(items[0]).toMatchObject({ id: conversation.id, citation: { internal: true } })
    expect(items[0]?.citation.url).toContain(`?i=${conversation.id}`)
    const restrictedActor = {
      ...context().actor,
      role: 'member' as const,
      permissions: new Set([PERMISSIONS.CONVERSATION_VIEW]),
    }
    expect(
      await workspaceConversationSource(true, false, restrictedActor).retrieve('billing', 'team', {
        topK: 5,
      })
    ).toEqual([])
    expect(
      await workspaceConversationSource(true).retrieve('billing', 'team', { topK: 5 })
    ).toEqual([])
  })
})

describe('flexibleDatetime since-filter', () => {
  it.each([
    '2026-01-05T06:15:00.000Z',
    '2026-01-05T06:15:00Z',
    '2026-01-05T06:15Z', // minute precision (what LLMs emit)
    '2024-02-29T06:15Z', // leap day
  ])('accepts %s', (value) => {
    expect(flexibleDatetime.safeParse(value).success).toBe(true)
  })
  it.each([
    '2026-02-30T06:15:00Z', // `new Date` rolls this to Mar 2
    '2026-02-30T06:15Z',
    '2026-13-01T06:15Z',
    '2026-01-05T06:15', // naive: server-local TZ would shift the cutoff
    '2026-01-05T06:15+02:00', // offsets were never in the pre-4.5 schema
    '2026-01-05T25:15Z',
    'not a date',
    '',
  ])('rejects %s', (value) => {
    expect(flexibleDatetime.safeParse(value).success).toBe(false)
  })
})

it('denies private feedback to a custom role without the administrative read permission', async () => {
  const ctx = makeAssistantToolContext({
    conversationId: null,
    db: testDb,
    assistantPrincipalId: generateId('principal'),
    audience: 'team',
    role: 'workspace_assistant',
    knowledge: { sources: new Set(['post']), status: false },
    actor: {
      principalId: generateId('principal'),
      principalType: 'user',
      role: 'member',
      segmentIds: new Set(),
      permissions: new Set([PERMISSIONS.COPILOT_USE]),
    },
  })
  expect(await executeListFeedback({}, ctx)).toEqual({ items: [] })
  expect(await executeFeedbackStats({ groupBy: 'board' }, ctx)).toEqual({ groups: [] })
})
