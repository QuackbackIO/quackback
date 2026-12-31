/** Manual starts and page visits bypass the retry queue. A visible
 * prompt must already have a committed wait when the server restarts. */
import type { APIRequestContext, Page } from '@playwright/test'
import { toUuid, type ConversationId } from '@quackback/ids'
import {
  doc,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'
import { runSweep } from '../../support/sweeps'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

type Source = 'manual' | 'page visit'

function menu(marker: string, source: Source): WorkflowSpec {
  return {
    name: source + ' ' + marker,
    class: 'customer_facing',
    triggerType: source === 'manual' ? 'assistant.handed_off' : 'page.visited',
    triggerSettings: source === 'page visit' ? { pagePath: '/' + marker } : {},
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc('Choose a department'),
          options: [
            { key: 'orders', label: 'Orders' },
            { key: 'sales', label: 'Sales' },
          ],
          allowTyping: false,
        },
        { id: 'orders', type: 'message', body: doc('Order support') },
        { id: 'sales', type: 'message', body: doc('Sales support') },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'orders', branch: 'orders' },
        { from: 'ask', to: 'sales', branch: 'sales' },
      ],
    },
  }
}

async function visitorDispatch(chat: string, body: string) {
  await pollFor(
    'the visitor message to finish dispatch',
    async () => {
      const [row] = await supportDb()`SELECT 1 FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload->'event'->>'type'='message.created'
      AND payload->'event'->'data'->'message'->>'conversationId'=${chat}
      AND payload->'event'->'data'->'message'->>'content'=${body}`
      return row
    },
    { timeoutMs: 20000 }
  )
}

async function pageVisitStarter(page: Page, request: APIRequestContext, marker: string) {
  // Link the same anonymous widget session that opened the conversation.
  const deviceId = 'visitor-' + marker
  const linked = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/widget/device') && response.request().method() === 'POST'
  )
  await page.evaluate((id) => {
    window.postMessage({ type: 'quackback:device', data: id }, location.origin)
  }, deviceId)
  expect((await linked).ok()).toBe(true)
  return async () => {
    const response = await request.post('/api/track', {
      headers: {
        connection: 'close',
        'content-type': 'text/plain',
        // The beacon endpoint ignores bot and headless browser traffic.
        'user-agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      },
      data: JSON.stringify({ url: 'https://shop.example/' + marker, surface: 'widget', deviceId }),
    })
    expect(response.status()).toBe(204)
  }
}

for (const [source, timing] of [
  ['manual', 'during'],
  ['manual', 'after'],
  ['page visit', 'during'],
  ['page visit', 'after'],
] as const) {
  test(`a ${source} menu survives a restart ${timing} the input wait write`, async ({
    request,
    page,
    marker,
    newTeammate,
    playwright,
  }) => {
    const sql = supportDb()
    const admin =
      source === 'manual' ? await (await newTeammate({ roleKey: 'admin' })).api(playwright) : null
    try {
      await withWorkflows([menu(marker, source)], async ([workflowId]) => {
        const chat = await widgetStartConversation(page, marker)
        await visitorDispatch(chat, marker)
        expect(await runsFor(chat, workflowId)).toEqual([])
        const choice = page.getByRole('button', { name: 'Orders', exact: true })
        const start = admin
          ? async () => {
              const result = await fnOk<{ ok: boolean; state: string }>(
                admin,
                'runWorkflowManuallyFn',
                {
                  workflowId,
                  conversationId: chat,
                }
              )
              expect(result).toMatchObject({ ok: true, state: 'waiting' })
            }
          : await pageVisitStarter(page, request, marker)
        if (timing === 'during') {
          const gate = await sql.reserve()
          try {
            // Block the prompt insert, leaving the conversation free for
            // the manual start to record which messages already exist.
            // Once the run exists, release the prompt and hold the wait.
            await gate`BEGIN`
            await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
            await gate`LOCK TABLE conversation_messages IN SHARE MODE`
            const [lock] = await gate`SELECT pg_backend_pid() AS pid`
            const pending = start().catch(() => null)
            await pollFor(
              'prompt to reach the message insert',
              async () => {
                const [row] =
                  await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                AND ${lock.pid}=ANY(pg_blocking_pids(pid))
                AND query ILIKE '%insert%conversation_messages%'`
                return row
              },
              { timeoutMs: 15000 }
            )
            const run = await waitForRun(chat, workflowId, 'running')
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
              const [hold] = await tx`SELECT pg_backend_pid() AS pid FROM workflow_runs
                WHERE id=${run.id} FOR NO KEY UPDATE`
              await gate`COMMIT`
              await pollFor(
                'the input wait to reach the run',
                async () => {
                  const [row] = await gate`SELECT pid FROM pg_stat_activity
                  WHERE datname=current_database() AND ${hold.pid}=ANY(pg_blocking_pids(pid))
                    AND query ILIKE '%update%workflow_runs%'`
                  return row
                },
                { timeoutMs: 15000 }
              )
              const posted = await tx`SELECT id FROM conversation_messages
                WHERE conversation_id=${toUuid(chat as ConversationId)}
                AND metadata->'block'->>'nodeId'='ask'`
              expect.soft(posted, 'a prompt without its wait').toHaveLength(0)
              if (posted.length) await expect(choice).toBeVisible()
              await app.crash()
            })
            await pending
          } finally {
            await gate`ROLLBACK`
            gate.release()
          }
        } else {
          await start()
          await waitForRun(chat, workflowId, 'waiting')
          await expect(choice).toBeVisible()
          await app.crash()
        }

        await app.start(request)
        const [original] = await runsFor(chat, workflowId)
        if (timing === 'during') {
          // A direct start has no retry job. A sweep after the 15-minute
          // grace period releases its slot without sending anything.
          expect(await runEventKinds(original.id)).toEqual(['started'])
          expect((await messagesOf(chat)).map((m) => m.content)).toEqual([marker])
          await runSweep(request, 'workflow-sweep', { asOf: new Date(Date.now() + 16 * 60_000) })
          expect(await runEventKinds(original.id)).toEqual(['started', 'swept_stale'])
          expect((await messagesOf(chat)).map((m) => m.content)).toEqual([marker])
          await start()
        }
        const run = await waitForRun(chat, workflowId, 'waiting')
        await choice.click()
        await visitorDispatch(chat, 'Orders')
        expect((await runsFor(chat, workflowId)).map((r) => r.state)).toEqual(
          timing === 'during' ? ['interrupted', 'done'] : ['done']
        )
        expect((await messagesOf(chat)).map((m) => m.content)).toEqual([
          marker,
          'Choose a department\n[Orders] [Sales]',
          'Orders',
          'Order support',
        ])
        expect(await runEventKinds(run.id)).toEqual([
          'started',
          'block_sent',
          'waiting',
          'block_engaged',
          'block_sent',
          'completed',
        ])
      })
    } finally {
      await admin?.dispose()
    }
  })
}
