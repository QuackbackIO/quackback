import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  runEventKinds,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
} from '../../support/automation'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { statusId } from '../../support/tickets'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp()
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

// The destination is valid, but the visitor has no ticket. Only the position
// of the failing step changes. A previously posted message cannot be recalled.
for (const order of ['before', 'after'] as const) {
  test(`a missing ticket ${order} a message stops the workflow by default`, async ({
    page,
    marker,
  }) => {
    const ticket = {
      id: 'ticket',
      type: 'action',
      action: { type: 'set_ticket_status', statusId: await statusId('Resolved') },
    }
    const confirmation = 'Your request has been resolved.'
    const message = { id: 'say', type: 'message', body: doc(confirmation) }
    const graph = markerChain(marker, [
      ...(order === 'before' ? [ticket, message] : [message, ticket]),
      { id: 'close', type: 'action', action: { type: 'close' } },
    ])

    await withWorkflows(
      [
        {
          name: marker,
          class: 'customer_facing',
          triggerType: 'message.created',
          live: true,
          graph,
        },
      ],
      async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const run = await waitForRun(chat, id, ['done', 'interrupted'])
        const kinds = await runEventKinds(run.id)
        expect(kinds.filter((k) => k === 'action_failed:set_ticket_status')).toHaveLength(1)
        expect.soft(run.state).toBe('interrupted')
        expect.soft((await conversationRow(chat)).status).toBe('open')
        const transcript = (await messagesOf(chat))
          .filter((m) => !m.is_internal)
          .map((m) => m.content)
        expect(transcript).toEqual(order === 'before' ? [marker] : [marker, confirmation])
      }
    )
  })
}

test('a webhook timeout leaves its outcome unknown and the chat open', async ({ page, marker }) => {
  await sink.respondWith(marker, 'hold')
  try {
    const graph = markerChain(marker, [
      { id: 'notify', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
      { id: 'close', type: 'action', action: { type: 'close' } },
    ])
    await withWorkflows(
      [{ name: marker, class: 'background', triggerType: 'message.created', live: true, graph }],
      async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const run = await waitForRun(chat, id, ['done', 'interrupted'])
        expect(await sink.deliveries(marker)).toMatchObject([{ status: null }])
        expect(run.state).toBe('interrupted')
        expect((await conversationRow(chat)).status).toBe('open')
        expect(await runEventKinds(run.id)).toEqual([
          'started',
          'action_outcome_unknown:send_webhook',
        ])
      }
    )
  } finally {
    await sink.respondWith(marker, 200)
    await sink.respondWith(marker, null)
  }
})
