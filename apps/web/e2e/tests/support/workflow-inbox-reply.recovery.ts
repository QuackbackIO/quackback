/** An inbox retry uses its original send receipt. It cannot recreate a
 * missing message event or repeat an assignment that already committed. */
import { randomUUID } from 'node:crypto'
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  markerChain,
  messagesOf,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk, seedPerson } from '../../support/sla-csat'
import { mailTo } from '../../support/mailpit'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request)
})
test.afterEach(() => app.teardown())

async function delivered(chat: string, kind: string, sender: string | null = null) {
  return pollFor(
    'the ' + kind + ' dispatch to finish',
    async () => {
      const [row] = await supportDb()`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
      AND status='succeeded' AND payload#>>'{event,type}'=${kind}
      AND payload#>>'{event,data,conversation,id}'=${chat}
      AND (payload#>>'{event,data,message,senderType}' IS NOT DISTINCT FROM ${sender}::text)`
      return row
    },
    { timeoutMs: 20000 }
  )
}

async function snapshot(chat: string) {
  const [saved] = await supportDb()`SELECT
    assigned_agent_principal_id IS NOT NULL AS assigned,
    (SELECT count(*)::int FROM conversation_messages WHERE conversation_id=c.id AND sender_type='agent' AND NOT is_internal) AS replies,
    (SELECT count(*)::int FROM events WHERE entity_id=${chat} AND type='message.created' AND payload#>>'{message,senderType}'='agent') AS messages,
    (SELECT count(*)::int FROM events WHERE entity_id=${chat} AND type='conversation.assigned') AS assignments
  FROM conversations c WHERE c.id=${toUuid(chat as ConversationId)}`
  return saved
}

async function interruptSend(chat: string, send: () => Promise<unknown>, crash: boolean) {
  const sql = supportDb()
  const original = await snapshot(chat)
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
    await tx`LOCK TABLE events IN SHARE MODE`
    const [lock] = await tx`SELECT pg_backend_pid() AS pid`
    const request = send().then(
      () => true,
      () => false
    )
    const writers = () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
    await pollFor('a reply event waiting to be saved', async () => (await writers())[0], {
      timeoutMs: 15000,
    })
    const visible = await snapshot(chat)
    expect.soft(visible).toEqual(original)
    // If the message is already visible, check whether the caller also got
    // a receipt before stopping the server.
    if (visible.replies) await request
    if (crash) await app.crash()
    // A blocked PostgreSQL statement can outlive its client. Only cancel
    // event writes waiting on this fixture in the isolated database.
    await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity WHERE datname=current_database()
      AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
    await pollFor('the event writes to leave the lock queue', async () =>
      (await writers()).length ? null : true
    )
    expect.soft(await request, 'an incomplete send was confirmed').toBe(false)
  })
}

for (const phase of [
  'during the event write',
  'on a failed write',
  'after confirmation',
] as const) {
  test(
    'a teammate reply and its workflow events stay together ' + phase,
    async ({ request, page, marker, playwright, newTeammate }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        const content = 'Your replacement is on its way. ' + marker
        const onReply: WorkflowSpec = {
          name: 'After reply ' + marker,
          class: 'background',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(marker, [
            {
              id: 'receipt',
              type: 'action',
              action: { type: 'add_note', body: 'Replied to the customer' },
            },
          ]),
        }
        const onClaim: WorkflowSpec = {
          name: 'After assignment ' + marker,
          class: 'background',
          triggerType: 'conversation.assigned',
          live: true,
          graph: {
            nodes: [
              { id: 'trigger', type: 'trigger' },
              {
                id: 'claim',
                type: 'action',
                action: { type: 'add_note', body: 'Claimed by a teammate' },
              },
            ],
            edges: [{ from: 'trigger', to: 'claim' }],
          },
        }
        await withWorkflows([onReply, onClaim], async ([reply, claim]) => {
          const chat = await widgetStartConversation(
            page,
            'Could you check my replacement? ' + randomUUID().slice(0, 8)
          )
          await delivered(chat, 'message.created', 'visitor')
          const alreadyAssigned = phase === 'on a failed write'
          if (alreadyAssigned) {
            await fnOk(admin, 'assignConversationFn', { conversationId: chat, assignTo: 'me' })
            await delivered(chat, 'conversation.assigned')
            await waitForRun(chat, claim, 'done', 20000)
          }
          const before = await snapshot(chat)
          expect(before).toEqual({
            assigned: alreadyAssigned,
            replies: 0,
            messages: 0,
            assignments: alreadyAssigned ? 1 : 0,
          })
          const attemptId = randomUUID()
          const send = () =>
            fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content, attemptId })
          const committed = { assigned: true, replies: 1, messages: 1, assignments: 1 }
          if (phase === 'after confirmation') {
            await app.crash()
            await app.start(request, { pauseEvents: true, pauseReactions: true })
            await send()
            await expect.poll(() => snapshot(chat)).toEqual(committed)
            await app.crash()
            await app.start(request)
          } else {
            const crash = phase === 'during the event write'
            await interruptSend(chat, send, crash)
            if (crash) await app.start(request)
            expect.soft(await snapshot(chat)).toEqual(before)
          }
          // Resend exactly the same attempt, as the composer does after a disconnect.
          await send()
          await send()
          const saved = await snapshot(chat)
          expect.soft(saved).toEqual(committed)
          if (saved.messages) {
            await delivered(chat, 'message.created', 'agent')
            await waitForRun(chat, reply, 'done', 20000)
          }
          if (saved.assignments && !alreadyAssigned) {
            await delivered(chat, 'conversation.assigned')
            await waitForRun(chat, claim, 'done', 20000)
          }
          const messages = await messagesOf(chat)
          expect.soft(await runsFor(chat, reply)).toHaveLength(1)
          expect.soft(await runsFor(chat, claim)).toHaveLength(1)
          expect.soft(messages.filter((m) => m.content === content)).toHaveLength(1)
          expect
            .soft(messages.filter((m) => m.is_internal && m.content === 'Replied to the customer'))
            .toHaveLength(1)
          expect
            .soft(messages.filter((m) => m.is_internal && m.content === 'Claimed by a teammate'))
            .toHaveLength(1)
        })
      } finally {
        await admin.dispose()
      }
    }
  )
}

// A teammate can start a conversation in the inbox. Both the new-chat rule
// and the teammate-message rule depend on the opening transaction.
for (const phase of [
  'restart during the write',
  'write failure',
  'restart after commit',
] as const) {
  test(
    'a teammate opens a conversation (' + phase + ')',
    async ({ request, playwright, newTeammate, marker }) => {
      test.setTimeout(125000)
      const sql = supportDb()
      const customer = await seedPerson(marker, 'customer')
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const content = 'The replacement is ready for collection. ' + marker
      const start = () =>
        fnOk<{ conversation: { id: string } }>(admin, 'startAgentConversationFn', {
          targetPrincipalId: customer.principalId,
          content,
        })
      const chatIds = () =>
        sql`SELECT id FROM conversations WHERE visitor_principal_id=${customer.principalUuid}`
      const onChat: WorkflowSpec = {
        name: 'New chat ' + marker,
        live: true,
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            {
              id: 'record',
              type: 'action',
              action: { type: 'add_note', body: 'New chat received' },
            },
          ],
          edges: [{ from: 'start', to: 'record' }],
        },
      }
      const onMessage: WorkflowSpec = {
        name: 'New message ' + marker,
        live: true,
        class: 'background',
        triggerType: 'message.created',
        graph: markerChain(marker, [
          {
            id: 'sent',
            type: 'action',
            action: { type: 'add_note', body: 'Replacement confirmed' },
          },
        ]),
      }
      try {
        await withWorkflows([onChat, onMessage], async ([opening, message]) => {
          await app.crash()
          await app.start(request, { pauseEvents: true, pauseReactions: true })
          const interrupt = phase !== 'restart after commit'
          if (interrupt) {
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
              await tx`LOCK TABLE events IN SHARE MODE`
              const [lock] = await tx`SELECT pg_backend_pid() AS pid`
              const writers =
                () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
              const response = start().then(
                () => true,
                () => false
              )
              await pollFor(
                'an opening event waiting on the fixture',
                async () => (await writers())[0],
                { timeoutMs: 20000 }
              )
              const visible = await chatIds()
              expect.soft(visible, 'visible before the events').toHaveLength(0)
              if (visible.length) {
                await response
                await pollFor('both independent opening writes', async () =>
                  (await writers()).length >= 2 ? true : null
                )
              }
              const stop = phase === 'restart during the write'
              if (stop) await app.crash()
              await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
              await pollFor('the blocked statements to drain', async () =>
                (await writers()).length ? null : true
              )
              expect.soft(await response, 'confirmed before recording the events').toBe(false)
            })
            if (phase === 'write failure') await app.crash()
            await app.start(request, { pauseEvents: true, pauseReactions: true })
            expect.soft(await chatIds(), 'partial conversation after restart').toHaveLength(0)
            expect
              .soft(await mailTo(customer.email), 'a notification from the failed start')
              .toHaveLength(0)
          }
          // Retry only if nothing was saved. Starting a conversation has no send receipt.
          if (!(await chatIds()).length) await start()
          const chats = await chatIds()
          expect(chats).toHaveLength(1)
          const chat = fromUuid('conversation', chats[0].id)
          const events = () =>
            sql`SELECT type FROM events WHERE entity_id=${chat} AND type IN ('conversation.created','message.created') ORDER BY type`
          if (!interrupt)
            await pollFor('both events to commit', async () =>
              (await events()).length === 2 ? true : null
            )
          await app.crash()
          await app.start(request)
          const kinds = (await events()).map((e) => e.type)
          expect.soft(kinds).toEqual(['conversation.created', 'message.created'])
          if (kinds.includes('conversation.created')) await waitForRun(chat, opening, 'done', 20000)
          if (kinds.includes('message.created')) await waitForRun(chat, message, 'done', 20000)
          const messages = await messagesOf(chat)
          expect.soft(messages.filter((m) => m.content === content)).toHaveLength(1)
          expect
            .soft(
              messages
                .filter((m) => m.is_internal)
                .map((m) => m.content)
                .sort()
            )
            .toEqual(['New chat received', 'Replacement confirmed'])
        })
      } finally {
        await admin.dispose()
      }
    }
  )
}
