/** Check the time an unrelated conversation spends behind ticket work.
 * Use the queue's own timestamps so that neither setup nor cold startup
 * counts against the polling budget. */
import { runsFor, waitForRun, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

function rule(email: string, triggerType: string): WorkflowSpec {
  return {
    name: triggerType + ' ' + email,
    class: 'background',
    live: true,
    triggerType,
    triggerSettings: { audience: { field: 'person.email', op: 'eq', value: email } },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        { id: 'note', type: 'action', action: { type: 'add_note', body: 'Review ' + triggerType } },
      ],
      edges: [{ from: 'trigger', to: 'note' }],
    },
  }
}

async function jobFor(id: string, status: 'pending' | 'running' | 'succeeded') {
  return pollFor(
    id + ' to reach ' + status,
    async () => {
      const [job] = await supportDb()`SELECT started_at, attempts FROM job_queue
      WHERE queue='workflow-dispatch' AND status=${status}
      AND (payload->'event'->>'type'='ticket.created' AND payload->'event'->'data'->'ticket'->>'id'=${id}
        OR payload->'event'->>'type'='conversation.created' AND payload->'event'->'data'->'conversation'->>'id'=${id})`
      return job
    },
    { timeoutMs: 20000, intervalMs: 100 }
  )
}

test('ticket dispatch for internal work does not stall an unrelated chat', async ({
  playwright,
  marker,
  newTeammate,
  request,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  const visitor = await apiAs(playwright, customer)
  try {
    await withWorkflows(
      [rule(customer.email, 'conversation.created'), rule(customer.email, 'ticket.created')],
      async ([onChat]) => {
        // Ensure both ticket jobs are in the queue before opening the chat.
        const ids: string[] = []
        for (const type of ['back_office', 'tracker']) {
          const ticket = await fnOk<{ id: string }>(admin, 'createTicketFn', {
            type,
            title: marker + ' ' + type,
          })
          await jobFor(ticket.id, 'pending')
          ids.push(ticket.id)
        }
        const chat = await startPortalConversation(
          visitor,
          customer,
          'I have a question about my order.'
        )
        await jobFor(chat.id, 'pending')
        await app.crash()
        await app.start(request)
        await waitForRun(chat.id, onChat, 'done')
        const [first, second, after] = await Promise.all(
          [...ids, chat.id].map((id) => jobFor(id, 'succeeded'))
        )
        for (const job of [first, second, after]) {
          expect(job.attempts).toBe(1)
          expect(job.started_at).toBeTruthy()
        }
        // Even one full link poll takes 4.5s. Neither type can form a
        // customer pair. Allow several seconds for ordinary queue work.
        const delay = new Date(after.started_at).getTime() - new Date(first.started_at).getTime()
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay, 'milliseconds from first ticket claim to unrelated chat claim').toBeLessThan(
          4000
        )
      }
    )
  } finally {
    await visitor.dispose()
  }
})

test('ticket dispatch still sees a customer pair linked after the first claim', async ({
  playwright,
  marker,
  newTeammate,
  request,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  const visitor = await apiAs(playwright, customer)
  try {
    await withWorkflows([rule(customer.email, 'ticket.created')], async ([onTicket]) => {
      const chat = await startPortalConversation(
        visitor,
        customer,
        'Please investigate this order.'
      )
      const ticket = await fnOk<{ id: string }>(admin, 'createTicketFn', {
        type: 'customer',
        title: marker,
        conversationId: chat.id,
        requesterPrincipalId: customer.principalId,
      })
      await jobFor(ticket.id, 'pending')
      await app.crash()
      await app.start(request)
      await jobFor(ticket.id, 'running')
      await fnOk(admin, 'linkTicketToConversationFn', {
        ticketId: ticket.id,
        conversationId: chat.id,
      })
      await jobFor(ticket.id, 'succeeded')
      await waitForRun(chat.id, onTicket, 'done')
      expect(await runsFor(chat.id, onTicket)).toHaveLength(1)
    })
  } finally {
    await visitor.dispose()
  }
})
