import {
  conversationRow,
  doc,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runEventKinds,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  withWorkflows,
} from '../../support/automation'
import { supportDb } from '../../support/db'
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

for (const policy of ['stop', 'continue'] as const) {
  test(`a webhook timeout leaves the chat open with the ${policy} failure policy`, async ({
    page,
    marker,
  }) => {
    await sink.respondWith(marker, 'hold')
    try {
      const graph = markerChain(marker, [
        { id: 'notify', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
        { id: 'close', type: 'action', action: { type: 'close' } },
      ])
      await withWorkflows(
        [
          {
            name: marker,
            class: 'background',
            triggerType: 'message.created',
            triggerSettings: { onActionFailure: policy },
            live: true,
            graph,
          },
        ],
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
}

for (const order of ['before', 'after'] as const) {
  test(`the Continue failure policy works ${order} a customer message`, async ({
    page,
    marker,
  }) => {
    const optional = {
      id: 'ticket',
      type: 'action',
      action: { type: 'set_ticket_status', statusId: await statusId('Resolved') },
    }
    const message = { id: 'message', type: 'message', body: doc('We received your request.') }
    const graph = markerChain(marker, [
      ...(order === 'before' ? [optional, message] : [message, optional]),
      { id: 'next', type: 'message', body: doc('A teammate will follow up.') },
    ])
    await withWorkflows(
      [
        {
          name: marker,
          class: 'customer_facing',
          triggerType: 'message.created',
          triggerSettings: { onActionFailure: 'continue' },
          live: true,
          graph,
        },
      ],
      async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const run = await waitForRun(chat, id, ['done', 'interrupted'])
        expect.soft(run.state).toBe('done')
        await expect.poll(() => runEventKinds(run.id)).toContain('action_failed:set_ticket_status')
        expect(
          (await runEventKinds(run.id)).filter((kind) => kind.startsWith('action_failed:'))
        ).toHaveLength(1)
        expect(
          (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
        ).toEqual([marker, 'We received your request.', 'A teammate will follow up.'])
      }
    )
  })
}

for (const original of ['stop', 'continue'] as const) {
  test(`a wait retains the ${original} failure policy after an edit and restart`, async ({
    page,
    marker,
    request,
  }) => {
    const graph = markerChain(marker, [
      { id: 'wait', type: 'wait', seconds: 3600 },
      { id: 'optional', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
      { id: 'next', type: 'message', body: doc('Your check-in is due.') },
    ])
    await sink.respondWith(marker, 503)
    try {
      await withWorkflows(
        [
          {
            name: marker,
            class: 'background',
            triggerType: 'message.created',
            triggerSettings: { onActionFailure: original },
            live: true,
            graph,
          },
        ],
        async ([id]) => {
          const chat = await widgetStartConversation(page, marker)
          const parked = await waitForRun(chat, id, 'waiting')
          await expect.poll(() => waitJobsOf(parked.id)).toMatchObject([{ status: 'pending' }])
          await app.crash()
          const next = original === 'stop' ? 'continue' : 'stop'
          await supportDb()`UPDATE workflows SET trigger_settings =
            jsonb_set(trigger_settings, '{onActionFailure}', to_jsonb(${next}::text))
            WHERE id = ${parked.workflow_id}`
          expect(await fireWaitJobsNow(parked.id)).toBe(1)
          await app.start(request)
          const end = await waitForRun(chat, id, ['done', 'interrupted'])
          expect.soft(end.state).toBe(original === 'stop' ? 'interrupted' : 'done')
          expect(end.id).toBe(parked.id)
          expect(
            (await runEventKinds(end.id)).filter((kind) => kind.startsWith('action_failed:'))
          ).toEqual(['action_failed:send_webhook'])
          expect(await sink.deliveries(marker)).toMatchObject([{ status: 503 }])
          expect(
            (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
          ).toEqual(original === 'stop' ? [marker] : [marker, 'Your check-in is due.'])
        }
      )
    } finally {
      await sink.respondWith(marker, null)
    }
  })
}
