/** A rating, its event and the private timeline entry must survive
 * together, even if the server goes away during submission. */
import {
  conversationRow,
  runsFor,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  apiAs,
  callFn,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
} from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

type Source = 'score' | 'correction' | 'comment'
function followUp(marker: string, source: Source): WorkflowSpec {
  return {
    name: 'Review the refund ' + marker,
    class: 'background',
    live: true,
    triggerType: source === 'score' ? 'conversation.csat_submitted' : 'conversation.csat_changed',
    triggerSettings: { audience: { field: 'person.email', op: 'contains', value: marker } },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
      ],
      edges: [{ from: 'start', to: 'urgent' }],
    },
  }
}

async function finished(chat: string, type: string) {
  await pollFor(
    type + ' dispatch',
    async () => {
      const [job] = await supportDb()`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch'
    AND (payload#>>'{event,data,conversation,id}'=${chat} OR payload#>>'{event,data,message,conversationId}'=${chat}) AND payload#>>'{event,type}'=${type}
    AND status='succeeded'`
      return job
    },
    { timeoutMs: 20000 }
  )
}

async function countEvents(chat: string, type: string) {
  const [row] =
    await supportDb()`SELECT count(*)::int AS n FROM events WHERE entity_id=${chat} AND type=${type}`
  return row.n
}

async function interrupt(
  chat: string,
  source: Source,
  send: () => Promise<boolean>,
  stop: boolean,
  timeline: boolean
) {
  const sql = supportDb()
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
    if (timeline) await tx`LOCK TABLE conversation_messages IN SHARE MODE`
    else await tx`LOCK TABLE events IN SHARE MODE`
    const insert = timeline ? '%insert%conversation_messages%' : '%insert%events%'
    const [lock] = await tx`SELECT pg_backend_pid() AS pid`
    const response = send().catch(() => false)
    const writer = await pollFor(
      timeline ? 'the private timeline insert' : 'the rating event to reach the outbox',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
       AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${insert}`
        return row
      },
      { timeoutMs: 20000 }
    )
    const before = await conversationRow(chat)
    expect.soft(before.csat_rating).toBe(source === 'score' ? null : 5)
    expect.soft(before.csat_comment).toBeNull()
    if (stop) await app.crash()
    // Only cancel this test's blocked writer. The server process can exit
    // without the database seeing the disconnect until it releases the lock.
    await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
       AND pid=${writer.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${insert}`
    await pollFor('the blocked write to stop', async () => {
      const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
       AND pid=${writer.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
      return row ? undefined : true
    })
    expect
      .soft(await response, 'the server accepted a rating without its event or timeline entry')
      .toBe(false)
  })
}

for (const source of ['score', 'correction', 'comment'] as const) {
  for (const phase of [
    'restart',
    'write error',
    'timeline restart',
    'timeline write error',
    'control',
  ] as const) {
    test(`rating and event stay together (${source}, ${phase})`, async ({
      marker,
      playwright,
      request,
    }) => {
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      const sql = supportDb()
      try {
        // A comment has a webhook only. Leave a change rule listening to
        // catch a spurious correction when the customer adds a comment.
        await withWorkflows([followUp(marker, source)], async ([id]) => {
          const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
          await finished(chat, 'message.created')
          await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
          if (source !== 'score') {
            await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
            await finished(chat, 'conversation.csat_submitted')
          }
          const type =
            source === 'score'
              ? 'conversation.csat_submitted'
              : source === 'comment'
                ? 'conversation.csat_comment_added'
                : 'conversation.csat_changed'
          const token = mintCsatToken(chat, customer.principalId)
          const send = async () => {
            if (source === 'correction') {
              const res = await callFn<{ success: boolean }>(visitor, 'recordCsatViaTokenFn', {
                token,
                rating: 2,
              })
              return res.ok && res.data?.success === true
            }
            const data =
              source === 'comment'
                ? { rating: 5, comment: 'Still missing my refund' }
                : { rating: 2 }
            const res = await callFn<{ ok: boolean }>(visitor, 'submitCsatFn', {
              conversationId: chat,
              ...data,
            })
            return res.ok && res.data?.ok === true
          }

          if (phase !== 'control') {
            const restart = phase.endsWith('restart')
            const timeline = phase.startsWith('timeline')
            if (timeline) {
              // A priority rule also inserts a system message. Keep its
              // worker out of the cut so only the rating writer can block.
              await app.crash()
              await app.start(request, { pauseEvents: true })
            }
            await interrupt(chat, source, send, restart, timeline)
            if (timeline && !restart) await app.crash()
            if (timeline || restart) await app.start(request)
          }
          expect(await send()).toBe(true)
          if (phase === 'control') await expect.poll(() => countEvents(chat, type)).toBe(1)
          expect(await send()).toBe(true)
          const row = await conversationRow(chat)
          expect(row.csat_rating).toBe(source === 'comment' ? 5 : 2)
          if (source === 'comment') expect(row.csat_comment).toBe('Still missing my refund')
          // A retry must not duplicate a score or comment. These system
          // messages belong only in the teammate's transcript.
          const notes =
            await sql`SELECT content, is_internal, metadata#>>'{systemEvent,rating}' AS score
            FROM conversation_messages WHERE conversation_id=${uuid} AND sender_type='system'
            AND (metadata#>>'{systemEvent,kind}'='csat_submitted' OR content LIKE '%Still missing my refund%')
            ORDER BY created_at,id`
          expect
            .soft(notes.map((n) => n.score))
            .toEqual(source === 'score' ? ['2'] : source === 'comment' ? ['5', null] : ['5', '2'])
          const transcript = await fnOk<{ messages: { content: string }[] }>(
            visitor,
            'listConversationMessagesFn',
            { conversationId: chat },
            { method: 'GET' }
          )
          for (const note of notes) {
            expect(note.is_internal).toBe(true)
            expect(transcript.messages.map((m) => m.content)).not.toContain(note.content)
          }
          const count = await countEvents(chat, type)
          expect.soft(count).toBe(1)
          if (count === 1) {
            const [event] =
              await sql`SELECT payload FROM events WHERE entity_id=${chat} AND type=${type}`
            expect(event.payload).toMatchObject({
              conversation: { id: chat },
              rating: row.csat_rating,
              submittedAt: (row.csat_submitted_at as Date).toISOString(),
              ...(source === 'correction'
                ? { previousRating: 5 }
                : { comment: source === 'comment' ? 'Still missing my refund' : null }),
            })
          }
          if (source === 'comment') {
            expect(await countEvents(chat, 'conversation.csat_submitted')).toBe(1)
            expect(await runsFor(chat, id)).toHaveLength(0)
            return
          }
          if (count) await finished(chat, type)
          expect.soft((await conversationRow(chat)).priority).toBe('urgent')
          expect.soft(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
        })
      } finally {
        await visitor.dispose()
      }
    })
  }
}

test('a rating with its comment recovers both private notices in order', async ({
  marker,
  request,
  playwright,
  newTeammate,
}) => {
  const customer = await seedPerson(marker, 'customer')
  const visitor = await apiAs(playwright, customer)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const sql = supportDb()
  try {
    await withWorkflows([followUp(marker, 'score')], async ([id]) => {
      const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
      await finished(chat, 'message.created')
      await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
      const input = { conversationId: chat, rating: 2, comment: 'Still missing my refund' }
      const send = async () => {
        const result = await callFn<{ ok: boolean }>(visitor, 'submitCsatFn', input)
        return result.ok && result.data?.ok === true
      }
      await app.crash()
      await app.start(request, { pauseEvents: true })
      await interrupt(chat, 'score', send, true, true)
      await app.start(request)
      expect(await send()).toBe(true)
      expect(await send()).toBe(true)
      await finished(chat, 'conversation.csat_submitted')
      expect(await countEvents(chat, 'conversation.csat_submitted')).toBe(1)
      expect(await countEvents(chat, 'conversation.csat_comment_added')).toBe(1)
      const transcript = async (api: typeof visitor) => {
        const { messages } = await fnOk<{ messages: { content: string }[] }>(
          api,
          'listConversationMessagesFn',
          { conversationId: chat },
          { method: 'GET' }
        )
        return messages.map((message) => message.content)
      }
      const notices = (await transcript(admin)).filter(
        (content) =>
          content.startsWith('The customer rated') || content.startsWith('The customer commented')
      )
      expect
        .soft(notices)
        .toEqual([
          expect.stringContaining('(2 out of 5)'),
          'The customer commented: "Still missing my refund"',
        ])
      const publicMessages = await transcript(visitor)
      expect(publicMessages.length).toBeGreaterThan(0)
      for (const notice of notices) expect(publicMessages).not.toContain(notice)
      expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
    })
  } finally {
    await Promise.all([visitor.dispose(), admin.dispose()])
  }
})

test('a rating held for the chat lock follows earlier team activity', async ({
  marker,
  playwright,
}) => {
  const customer = await seedPerson(marker, 'customer')
  const visitor = await apiAs(playwright, customer)
  const sql = supportDb()
  try {
    await withWorkflows([followUp(marker, 'score')], async ([id]) => {
      const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
      await finished(chat, 'message.created')
      await sql`UPDATE conversations SET status='closed', resolved_at=now() WHERE id=${uuid}`
      let rating: Promise<boolean> | undefined
      await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
        const [gate] =
          await tx`SELECT pg_backend_pid() AS pid FROM conversations WHERE id=${uuid} FOR UPDATE`
        rating = callFn(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
          .then((res) => res.ok)
          .catch(() => false)
        await pollFor('the rating waiting for its turn', async () => {
          const [row] =
            await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND
          ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%csat_submitted_at%conversations%for update%'`
          return row
        })
        // Keep the earlier writer in control of the chat until it adds its notice.
        await tx`INSERT INTO conversation_messages(id, conversation_id, sender_type, content, is_internal, created_at)
        VALUES(gen_random_uuid(), ${uuid}, 'system', 'Refund processed', true, clock_timestamp())`
      })
      expect(await rating).toBe(true)
      await finished(chat, 'conversation.csat_submitted')
      const rows = await sql`SELECT content FROM conversation_messages WHERE conversation_id=${uuid}
      AND (content='Refund processed' OR metadata#>>'{systemEvent,kind}'='csat_submitted')
      ORDER BY created_at,id`
      expect(rows.map((row) => row.content)).toEqual([
        'Refund processed',
        expect.stringContaining('(5 out of 5)'),
      ])
      expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
    })
  } finally {
    await visitor.dispose()
  }
})
