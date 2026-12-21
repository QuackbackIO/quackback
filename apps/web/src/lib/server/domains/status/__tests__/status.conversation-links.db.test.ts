/**
 * Linking support conversations to a status incident, and the one reply sent
 * to them all when it resolves, against real Postgres inside the fixture's
 * always-rolled-back transaction: the linking rules (one open incident per
 * conversation, Not posted incidents by Friendly name and posted ones by
 * public title, hidden monitors never), the reply scheduled on the resolve's
 * own transaction, the send itself (once per conversation however often it
 * runs, closed conversations skipped, a lost claim settled from its message),
 * and the failures the team can send again.
 *
 * The inbox's send is a double that writes the message row the real one
 * writes, so a run can be made to fail after the message landed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type ConversationId,
  type PrincipalId,
  type StatusIncidentId,
  type UserId,
} from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversationMessages,
  conversations,
  eq,
  principal,
  principalRoleAssignments,
  roles,
  permissions,
  rolePermissions,
  sql,
  statusComponentGroups,
  statusComponents,
  statusIncidentConversations,
  user,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

const send = vi.hoisted(() => ({
  calls: [] as Array<{ conversationId: string; content: string; author: string }>,
  /** Throw after writing the message, as a send that fails after its insert. */
  failAfterInsert: false,
  /** Throw before writing anything. */
  failBefore: null as Error | null,
}))
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  sendAgentMessage: async (
    conversationId: string,
    content: string,
    agent: { principalId: string },
    _actor: unknown,
    _attachments: unknown,
    _contentJson: unknown,
    metadata: Record<string, unknown>
  ) => {
    if (send.failBefore) throw send.failBefore
    const { testDb: tdb } = await import('@/lib/server/__tests__/db-test-fixture')
    const { conversationMessages: messages } = await import('@/lib/server/db')
    const [message] = await tdb
      .insert(messages)
      .values({
        conversationId: conversationId as never,
        principalId: agent.principalId as never,
        senderType: 'agent',
        content,
        metadata,
      })
      .returning()
    send.calls.push({ conversationId, content, author: agent.principalId })
    if (send.failAfterInsert) throw new Error('connection reset')
    return { message: { id: message.id, createdAt: message.createdAt.toISOString() } }
  },
}))
const translate = vi.hoisted(() => ({ fail: false, calls: 0 }))
vi.mock(
  '@/lib/server/domains/conversation/conversation-translation.service',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/lib/server/domains/conversation/conversation-translation.service')
      >()
    return {
      ...actual,
      resolveOutgoingReplyTranslation: async (input: { content: string }) => {
        translate.calls++
        if (translate.fail) throw new Error('translation unavailable')
        return { content: input.content, contentJson: null }
      },
    }
  }
)
const workspace = vi.hoisted(() => ({ mainLanguage: 'en' }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getMainLanguage: async () => workspace.mainLanguage,
}))

import { getConversationIncidentLink, searchLinkableIncidents } from '../status.conversation-links'
import {
  linkConversationToIncident,
  setPlannedReply,
  unlinkConversation,
} from '../status.conversation-link-writes'
import { listIncidentLinks } from '../status.incident-links'
import { retryLinkedReplies, sendLinkedReplies } from '../status.linked-replies'
import { ENGLISH_MONITOR_WORDS, monitorWordsIn } from '../status.monitor-words'
import { postDowntime, dismissDowntime } from '../status.monitor-post'
import { createIncident, postIncidentUpdate } from '../status.service'
import { addMonitor, beginPostTest, fixture, goDown, goUp } from './status-monitor-post-harness'

let agent: PrincipalId
let customer: PrincipalId

async function teammate(role: 'admin' | 'member' | 'user' = 'admin'): Promise<PrincipalId> {
  const uid = createId('user') as UserId
  const id = createId('principal')
  await testDb.insert(user).values({ id: uid, name: 'Acme Agent', email: `${uid}@example.com` })
  await testDb.insert(principal).values({
    id,
    userId: uid,
    role,
    type: 'user',
    displayName: 'Acme Agent',
    createdAt: new Date(),
  })
  return id
}

async function conversation(status: 'open' | 'closed' = 'open'): Promise<ConversationId> {
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer, channel: 'messenger', status })
    .returning({ id: conversations.id })
  return row.id
}

async function scopedTeammate(grants: string[]) {
  const scoped = await teammate('member')
  const roleId = createId('role')
  await testDb
    .insert(roles)
    .values({ id: roleId, key: 'status_scoped', name: 'Scoped', isSystem: false })
  for (const key of grants) {
    const [permission] = await testDb.select().from(permissions).where(eq(permissions.key, key))
    await testDb.insert(rolePermissions).values({ roleId, permissionId: permission.id })
  }
  await testDb.insert(principalRoleAssignments).values({ principalId: scoped, roleId })
  return scoped
}

async function postedIncident(title = 'Checkout is unavailable'): Promise<StatusIncidentId> {
  const api = await addMonitor({ name: 'Checkout', checkType: 'manual', checkConfig: null })
  const incident = await createIncident(
    {
      kind: 'incident',
      title,
      status: 'investigating',
      body: 'Looking into it.',
      affectedComponents: [{ componentId: api, componentStatus: 'major_outage' }],
      notifySubscribers: false,
    },
    { principalId: agent }
  )
  return incident.id
}

function resolve(id: StatusIncidentId) {
  return postIncidentUpdate(id, { status: 'resolved', body: 'Fixed.' }, { principalId: agent })
}

async function linkRow(id: string) {
  const [row] = await testDb
    .select()
    .from(statusIncidentConversations)
    .where(eq(statusIncidentConversations.id, id as never))
  return row
}

async function repliesIn(conversationId: ConversationId) {
  return testDb
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        sql`${conversationMessages.metadata}->>'statusIncidentLinkId' IS NOT NULL`
      )
    )
}

async function addGroup() {
  const [row] = await testDb
    .insert(statusComponentGroups)
    .values({ name: 'Internal', shareIncident: false })
    .returning({ id: statusComponentGroups.id })
  return row
}

async function jobsFor(payloadKey: string, id: string) {
  const rows = await testDb.execute(
    sql`SELECT dedupe_key, run_at FROM job_queue
        WHERE queue = 'status-linked-replies' AND payload->>${payloadKey} = ${id}`
  )
  return (rows as unknown as { rows?: unknown[] }).rows ?? (rows as unknown as unknown[])
}

describe.skipIf(!fixture.available)('status incident conversation links (real Postgres)', () => {
  beforeEach(async () => {
    await beginPostTest()
    send.calls = []
    send.failAfterInsert = false
    send.failBefore = null
    translate.calls = 0
    translate.fail = false
    workspace.mainLanguage = 'en'
    agent = await teammate()
    customer = createId('principal')
    await testDb
      .insert(principal)
      .values({ id: customer, role: 'user', type: 'anonymous', createdAt: new Date() })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('linking', () => {
    it('links to a Not posted incident by its Friendly name, then reads it as the incident once posted', async () => {
      const api = await addMonitor({ name: 'Checkout API health', publicName: 'Checkout API' })
      const down = await goDown(api)
      const convo = await conversation()

      const linked = await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: down.id },
        linkedBy: agent,
      })
      expect(linked).toMatchObject({ ok: true })

      const before = await getConversationIncidentLink(convo)
      expect(before?.target).toMatchObject({
        id: down.id,
        posted: false,
        name: 'Checkout API health',
        downStatus: 'major_outage',
        end: null,
        linkedCount: 1,
        reply: { body: ENGLISH_MONITOR_WORDS.linkedReply(), authorName: 'Acme Agent' },
      })
      expect(before?.replyState).toBe('pending')

      const posted = await postDowntime(down.id, agent)
      expect(posted).toMatchObject({ ok: true })
      const after = await getConversationIncidentLink(convo)
      expect(after?.target).toMatchObject({
        id: (posted as { incidentId: string }).incidentId,
        posted: true,
        lifecycle: 'investigating',
        linkedCount: 1,
        reply: { body: ENGLISH_MONITOR_WORDS.linkedReply() },
      })
      expect(after?.target.name).not.toBe('Checkout API health')
    })

    it('allows one open incident per conversation; the same one again is a no-op', async () => {
      const first = await postedIncident('Checkout is unavailable')
      const second = await postedIncident('Search is slow')
      const convo = await conversation()

      const a = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: first },
        linkedBy: agent,
      })
      const again = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: first },
        linkedBy: agent,
      })
      expect(again).toEqual(a)
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { incidentId: second },
          linkedBy: agent,
        })
      ).toEqual({ ok: false, reason: 'linked_elsewhere', name: 'Checkout is unavailable' })

      // Resolved, the first releases the conversation.
      await resolve(first)
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { incidentId: second },
          linkedBy: agent,
        })
      ).toMatchObject({ ok: true })
      expect((await getConversationIncidentLink(convo))?.target.name).toBe('Search is slow')
    })

    it('refuses an incident that is resolved, a Not posted one that ended, and hidden monitors', async () => {
      const convo = await conversation()
      const done = await postedIncident()
      await resolve(done)
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { incidentId: done },
          linkedBy: agent,
        })
      ).toEqual({ ok: false, reason: 'not_open' })

      const api = await addMonitor()
      const down = await goDown(api)
      await goUp(api)
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { downtimeId: down.id },
          linkedBy: agent,
        })
      ).toEqual({ ok: false, reason: 'not_open' })

      const hidden = await addMonitor({ name: 'Internal', visibility: 'hidden' })
      const hiddenDown = await goDown(hidden)
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { downtimeId: hiddenDown.id },
          linkedBy: agent,
        })
      ).toEqual({ ok: false, reason: 'not_found' })
    })

    it('finds open posted and Not posted incidents, leaving out hidden monitors and resolved ones', async () => {
      const open = await postedIncident('Checkout is unavailable')
      const done = await postedIncident('Checkout was slow')
      await resolve(done)
      const api = await addMonitor({ name: 'Checkout worker', publicName: 'Payments' })
      const down = await goDown(api)
      const hidden = await addMonitor({ name: 'Checkout internal', visibility: 'hidden' })
      await goDown(hidden)

      const found = await searchLinkableIncidents('checkout')
      const ids = found.map((f) => f.id)
      expect(ids).toContain(open)
      expect(ids).toContain(down.id)
      expect(ids).not.toContain(done)
      expect(found.find((f) => f.id === down.id)).toMatchObject({
        posted: false,
        name: 'Checkout worker',
      })
      // The Name on status page finds it too.
      expect((await searchLinkableIncidents('payments')).map((f) => f.id)).toContain(down.id)
    })

    it('unlinks a waiting link, and keeps one whose reply was sent', async () => {
      const incident = await postedIncident()
      const convo = await conversation()
      const linked = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      const linkId = (linked as { linkId: string }).linkId as never
      expect(await unlinkConversation(linkId)).toEqual({ ok: true })
      expect(await linkRow(linkId)).toBeUndefined()

      const relinked = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await resolve(incident)
      await sendLinkedReplies({ incidentId: incident })
      const kept = (relinked as { linkId: string }).linkId as never
      expect(await unlinkConversation(kept)).toEqual({ ok: false, reason: 'already_replied' })
      expect((await linkRow(kept)).replyState).toBe('sent')
    })
  })

  describe('the reply on resolve', () => {
    it('queues on the resolve, then sends once to each open conversation and skips closed ones', async () => {
      const incident = await postedIncident()
      const a = await conversation()
      const b = await conversation()
      const closed = await conversation()
      for (const convo of [a, b, closed]) {
        await linkConversationToIncident({
          conversationId: convo,
          target: { incidentId: incident },
          linkedBy: agent,
        })
      }
      await testDb
        .update(conversations)
        .set({ status: 'closed' })
        .where(eq(conversations.id, closed))
      expect(
        await setPlannedReply({
          target: { incidentId: incident },
          body: 'All fixed now.',
          by: agent,
        })
      ).toEqual({ ok: true })

      // Nothing is sent while it is open.
      expect(await sendLinkedReplies({ incidentId: incident })).toEqual({
        sent: 0,
        failed: 0,
        skipped: 0,
      })
      expect(await jobsFor('incidentId', incident)).toHaveLength(0)

      await resolve(incident)
      expect(await jobsFor('incidentId', incident)).toHaveLength(1)

      expect(await sendLinkedReplies({ incidentId: incident })).toEqual({
        sent: 2,
        failed: 0,
        skipped: 1,
      })
      expect(send.calls.map((c) => c.content)).toEqual(['All fixed now.', 'All fixed now.'])
      expect(send.calls.every((c) => c.author === agent)).toBe(true)

      // A retried job sends nothing more.
      expect(await sendLinkedReplies({ incidentId: incident })).toEqual({
        sent: 0,
        failed: 0,
        skipped: 0,
      })
      expect(await repliesIn(a)).toHaveLength(1)
      expect(await repliesIn(closed)).toHaveLength(0)

      const page = await listIncidentLinks(
        { incidentId: incident },
        async (ids) => new Set(ids.filter((id) => id !== b))
      )
      expect(page).toMatchObject({ hiddenCount: 1, repliedCount: 2 })
      expect(page?.conversations.map((c) => c.replyState).sort()).toEqual(['sent', 'skipped'])
      expect(page?.firstLinkedAt).not.toBeNull()
    })

    it('settles a claim whose message landed before the run failed, without sending again', async () => {
      const incident = await postedIncident()
      const convo = await conversation()
      const linked = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await resolve(incident)
      send.failAfterInsert = true
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 1 })
      expect((await linkRow((linked as { linkId: string }).linkId)).replyState).toBe('sent')

      // A claim the run lost track of (it crashed between send and stamp).
      send.failAfterInsert = false
      const linkId = (linked as { linkId: string }).linkId
      await testDb
        .update(statusIncidentConversations)
        .set({ replyState: 'sending', replyClaimedAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(statusIncidentConversations.id, linkId as never))
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 1 })
      expect(send.calls).toHaveLength(1)
      expect(await repliesIn(convo)).toHaveLength(1)
    })

    it('fails a conversation whose translation fails, and sends it again as whoever retries', async () => {
      const incident = await postedIncident()
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await testDb
        .update(conversations)
        .set({ translationEnabled: true })
        .where(eq(conversations.id, convo))
      await resolve(incident)
      translate.fail = true
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ failed: 1 })
      expect(send.calls).toHaveLength(0)
      const [row] = await testDb
        .select()
        .from(statusIncidentConversations)
        .where(eq(statusIncidentConversations.conversationId, convo))
      expect(row).toMatchObject({ replyState: 'failed', replyError: 'translation_failed' })

      translate.fail = false
      const other = await teammate()
      expect(await retryLinkedReplies({ incidentId: incident }, other)).toEqual({
        ok: true,
        queued: 1,
      })
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 1 })
      expect(send.calls[0].author).toBe(other)
    })

    it('sends the original when only automatic translation failed', async () => {
      const incident = await postedIncident()
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await resolve(incident)
      translate.fail = true
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 1 })
      expect(send.calls).toHaveLength(1)
    })

    it.each(['conversation.reply', 'conversation.view'])(
      'fails without translating if the planned author lacks %s',
      async (missing) => {
        const author = await scopedTeammate(
          [
            'conversation.reply',
            'conversation.view',
            'conversation.view_all',
            'status_page.publish',
          ].filter((grant) => grant !== missing)
        )
        const target = { incidentId: await postedIncident() }
        const conversationId = await conversation()
        await linkConversationToIncident({ conversationId, target, linkedBy: agent })
        await setPlannedReply({ target, body: 'Resolved.', by: author })
        await resolve(target.incidentId)

        expect(await sendLinkedReplies(target)).toMatchObject({ failed: 1 })
        expect((await getConversationIncidentLink(conversationId))?.replyError).toBe(
          'author_unavailable'
        )
        expect(translate.calls).toBe(0)
        expect(send.calls).toHaveLength(0)
      }
    )

    it('checks live assignment before translating a planned reply', async () => {
      const scoped = await scopedTeammate([
        'conversation.view',
        'conversation.reply',
        'status_page.publish',
      ])
      const incidentId = await postedIncident()
      const target = { incidentId }
      const first = await conversation()
      const second = await conversation()
      for (const conversationId of [first, second]) {
        await linkConversationToIncident({ conversationId, target, linkedBy: scoped })
      }
      await testDb
        .update(conversations)
        .set({ assignedAgentPrincipalId: agent })
        .where(eq(conversations.id, second))
      await resolve(incidentId)
      expect(await sendLinkedReplies(target)).toEqual({ sent: 1, skipped: 0, failed: 1 })
      expect(translate.calls).toBe(1)
      expect(send.calls).toHaveLength(1)
      expect((await getConversationIncidentLink(second))?.replyError).toBe('not_visible')
    })

    it('fails every conversation when the teammate it is sent as can no longer reply', async () => {
      const portalOnly = await teammate('user')
      const incident = await postedIncident()
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await setPlannedReply({ target: { incidentId: incident }, body: 'Fixed.', by: portalOnly })
      await resolve(incident)
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ failed: 1 })
      expect(send.calls).toHaveLength(0)
    })

    it('answers a Not posted incident a resume window after it recovers, and not one dismissed', async () => {
      const api = await addMonitor()
      const down = await goDown(api)
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: down.id },
        linkedBy: agent,
      })
      await goUp(api)
      const [job] = (await jobsFor('downtimeId', down.id)) as Array<{ run_at: Date | string }>
      expect(new Date(job.run_at).getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)
      expect(await sendLinkedReplies({ downtimeId: down.id })).toMatchObject({ sent: 1 })

      const other = await addMonitor({
        name: 'Search',
        checkConfig: { url: 'https://b.example.com/health' },
      })
      const otherDown = await goDown(other)
      const second = await conversation()
      await linkConversationToIncident({
        conversationId: second,
        target: { downtimeId: otherDown.id },
        linkedBy: agent,
      })
      expect(await dismissDowntime(otherDown.id, agent)).toMatchObject({ ok: true })
      expect(await sendLinkedReplies({ downtimeId: otherDown.id })).toMatchObject({ sent: 0 })
      // Dismissed, it releases the conversation.
      const fresh = await postedIncident()
      expect(
        await linkConversationToIncident({
          conversationId: second,
          target: { incidentId: fresh },
          linkedBy: agent,
        })
      ).toMatchObject({ ok: true })
    })

    it('holds the reply when a monitor moved to another group goes down again within the resume window', async () => {
      const api = await addMonitor()
      const old = await goDown(api)
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: old.id },
        linkedBy: agent,
      })
      const writer = await teammate()
      await setPlannedReply({ target: { downtimeId: old.id }, body: 'Back up.', by: writer })
      await goUp(api)
      const group = await addGroup()
      await testDb
        .update(statusComponents)
        .set({ groupId: group.id })
        .where(eq(statusComponents.id, api))

      // A new incident, not the old one resumed: the old one's reply would
      // say it is fixed while the monitor is down again.
      const again = await goDown(api)
      expect(again.id).not.toBe(old.id)
      expect(await sendLinkedReplies({ downtimeId: old.id })).toMatchObject({ sent: 0 })
      expect(send.calls).toHaveLength(0)
      const [link] = await testDb
        .select()
        .from(statusIncidentConversations)
        .where(eq(statusIncidentConversations.conversationId, convo))
      expect(link).toMatchObject({ downtimeId: again.id, replyState: 'pending' })

      await goUp(api)
      expect(await jobsFor('downtimeId', again.id)).toHaveLength(1)
      expect(await sendLinkedReplies({ downtimeId: again.id })).toMatchObject({ sent: 1 })
      expect(send.calls).toEqual([{ conversationId: convo, content: 'Back up.', author: writer }])
    })

    it("carries the links into a shared group's incident when the moved monitor joins it", async () => {
      const api = await addMonitor()
      const old = await goDown(api)
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: old.id },
        linkedBy: agent,
      })
      const writer = await teammate()
      await setPlannedReply({ target: { downtimeId: old.id }, body: 'Back up.', by: writer })
      await goUp(api)
      const [group] = await testDb
        .insert(statusComponentGroups)
        .values({ name: 'Payments' })
        .returning({ id: statusComponentGroups.id })
      const peer = await addMonitor({
        name: 'Cards',
        groupId: group.id,
        checkConfig: { url: 'https://b.example.com/health' },
      })
      const peerDown = await goDown(peer)
      await testDb
        .update(statusComponents)
        .set({ groupId: group.id })
        .where(eq(statusComponents.id, api))

      const joined = await goDown(api)
      expect(joined.groupDraftId).toBe(peerDown.groupDraftId)
      expect(await sendLinkedReplies({ downtimeId: old.id })).toMatchObject({ sent: 0 })
      const [link] = await testDb
        .select()
        .from(statusIncidentConversations)
        .where(eq(statusIncidentConversations.conversationId, convo))
      expect(link).toMatchObject({ downtimeId: joined.id, replyState: 'pending' })

      await goUp(api)
      expect(await jobsFor('downtimeId', joined.id)).toHaveLength(1)
      expect(await sendLinkedReplies({ downtimeId: joined.id })).toMatchObject({ sent: 1 })
      expect(send.calls).toEqual([{ conversationId: convo, content: 'Back up.', author: writer }])
    })

    it('leaves a link where it is when its conversation was linked elsewhere before the monitor went down again', async () => {
      const api = await addMonitor()
      const old = await goDown(api)
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: old.id },
        linkedBy: agent,
      })
      await goUp(api)
      const elsewhere = await postedIncident('Search is slow')
      expect(
        await linkConversationToIncident({
          conversationId: convo,
          target: { incidentId: elsewhere },
          linkedBy: agent,
        })
      ).toMatchObject({ ok: true })
      await testDb
        .update(statusComponents)
        .set({ groupId: (await addGroup()).id })
        .where(eq(statusComponents.id, api))

      const again = await goDown(api)
      expect(again.id).not.toBe(old.id)
      const links = await testDb
        .select({ downtimeId: statusIncidentConversations.downtimeId })
        .from(statusIncidentConversations)
        .where(eq(statusIncidentConversations.conversationId, convo))
      expect(links.map((l) => l.downtimeId)).not.toContain(again.id)
    })

    it('sends to links made before Post when the posted incident resolves', async () => {
      const api = await addMonitor()
      const down = await goDown(api)
      const convo = await conversation()
      await linkConversationToIncident({
        conversationId: convo,
        target: { downtimeId: down.id },
        linkedBy: agent,
      })
      await setPlannedReply({ target: { downtimeId: down.id }, body: 'Back up.', by: agent })
      const posted = (await postDowntime(down.id, agent)) as { incidentId: StatusIncidentId }
      await resolve(posted.incidentId)
      expect(await sendLinkedReplies({ incidentId: posted.incidentId })).toMatchObject({ sent: 1 })
      expect(send.calls[0].content).toBe('Back up.')
    })

    it('frees a replied conversation when the incident reopens, and a re-link waits for the next resolve', async () => {
      const incident = await postedIncident()
      const other = await postedIncident('Search is slow')
      const convo = await conversation()
      const first = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await resolve(incident)
      await sendLinkedReplies({ incidentId: incident })
      await postIncidentUpdate(
        incident,
        { status: 'investigating', body: 'It is back.' },
        { principalId: agent }
      )

      // The reply went out, so the reopened incident does not hold the conversation.
      expect((await getConversationIncidentLink(convo))?.replyState).toBe('sent')
      const elsewhere = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: other },
        linkedBy: agent,
      })
      expect(elsewhere).toMatchObject({ ok: true })
      await unlinkConversation((elsewhere as { linkId: string }).linkId as never)

      // Linked again to the reopened incident, a new link waits for the next resolve.
      const again = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      expect(again).toMatchObject({ ok: true })
      expect(await linkRow((first as { linkId: string }).linkId)).toBeUndefined()
      expect((await linkRow((again as { linkId: string }).linkId)).replyState).toBe('pending')
      await resolve(incident)
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 1 })
      expect(await repliesIn(convo)).toHaveLength(2)
    })

    it('leaves a live claim for its own run, and queues a run for when it goes stale', async () => {
      const incident = await postedIncident()
      const convo = await conversation()
      const linked = await linkConversationToIncident({
        conversationId: convo,
        target: { incidentId: incident },
        linkedBy: agent,
      })
      await resolve(incident)
      const claimedAt = new Date()
      await testDb
        .update(statusIncidentConversations)
        .set({ replyState: 'sending', replyClaimedAt: claimedAt })
        .where(eq(statusIncidentConversations.id, (linked as { linkId: string }).linkId as never))
      expect(await sendLinkedReplies({ incidentId: incident })).toMatchObject({ sent: 0 })
      expect(send.calls).toHaveLength(0)
      const jobs = (await jobsFor('incidentId', incident)) as Array<{
        dedupe_key: string
        run_at: Date | string
      }>
      const followUp = jobs.find((j) => j.dedupe_key.startsWith('followup:'))
      expect(new Date(followUp!.run_at).getTime()).toBeGreaterThan(claimedAt.getTime() + 9 * 60_000)
    })

    it('writes the default reply in the language of the teammate who links first', async () => {
      const incident = await postedIncident()
      await testDb
        .update(user)
        .set({ preferredLanguage: 'de' })
        .where(eq(user.id, (await principalUser(agent))!))
      await linkConversationToIncident({
        conversationId: await conversation(),
        target: { incidentId: incident },
        linkedBy: agent,
      })
      const page = await listIncidentLinks({ incidentId: incident }, async (ids) => new Set(ids))
      expect(page?.target.reply.body).toBe((await monitorWordsIn('de')).linkedReply())
      expect(page?.target.reply.body).not.toBe(ENGLISH_MONITOR_WORDS.linkedReply())
    })

    it.each([
      ['the language of their interface', { detectedLocale: 'de' }, 'de'],
      ['the default language when theirs is not known', {}, 'fr'],
    ] as const)('writes it for a teammate who chose none in %s', async (_name, known, language) => {
      workspace.mainLanguage = 'fr'
      await testDb
        .update(user)
        .set({ preferredLanguage: null, ...known })
        .where(eq(user.id, (await principalUser(agent))!))
      const incident = await postedIncident()
      await linkConversationToIncident({
        conversationId: await conversation(),
        target: { incidentId: incident },
        linkedBy: agent,
      })
      const page = await listIncidentLinks({ incidentId: incident }, async (ids) => new Set(ids))
      expect(page?.target.reply.body).toBe((await monitorWordsIn(language)).linkedReply())
    })
  })
})

async function principalUser(id: PrincipalId) {
  const [row] = await testDb
    .select({ userId: principal.userId })
    .from(principal)
    .where(eq(principal.id, id))
  return row?.userId ?? null
}
