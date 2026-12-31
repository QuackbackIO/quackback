/** Match the same customer twice, then a different one served by the same teammate.
 * Wait for a successful queue acknowledgement even where the rule should skip. */
import { toUuid, type WorkflowId } from '@quackback/ids'
import { withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { test, expect } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  apiAs,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
  ticketConversationUuid,
  ticketStatusId,
  uuidOf,
} from '../../support/sla-csat'

const app = new RecoveryApp()
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function limited(marker: string, triggerType: string): WorkflowSpec {
  return {
    name: triggerType + ' ' + marker,
    class: 'background',
    triggerType,
    live: true,
    triggerSettings: {
      audience: { field: 'person.email', op: 'contains', value: marker },
      frequencyCap: { type: 'once' },
    },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        {
          id: 'note',
          type: 'action',
          action: { type: 'add_note', body: 'Follow up on ' + triggerType },
        },
      ],
      edges: [{ from: 'trigger', to: 'note' }],
    },
  }
}

async function delivered(trigger: string, subject: string) {
  await pollFor(
    trigger + ' to finish dispatching',
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
      AND status='succeeded' AND payload->'event'->>'type'=${trigger}
      AND (payload->'event'->'data'->'conversation'->>'id'=${subject}
        OR payload->'event'->'data'->'ticket'->>'id'=${subject})`
      return job?.job_id as string | undefined
    },
    { timeoutMs: 20000 }
  )
}

async function verifyStarts(
  ids: string[],
  triggers: string[],
  customers: string[],
  chats: string[]
) {
  for (const [index, id] of ids.entries()) {
    const starts = await supportDb()`SELECT r.conversation_id, r.subject_principal_id, r.state
      FROM workflow_runs r JOIN workflow_run_events e ON e.run_id=r.id AND e.kind='started'
      WHERE r.workflow_id=${toUuid(id as WorkflowId)} ORDER BY r.started_at,r.id`
    expect.soft(Array.from(starts), triggers[index]).toEqual([
      { conversation_id: chats[0], subject_principal_id: customers[0], state: 'done' },
      { conversation_id: chats[2], subject_principal_id: customers[1], state: 'done' },
    ])
  }
}

for (const kind of ['conversation', 'ticket'] as const) {
  test(`once per user across ${kind} status and customer events`, async ({
    playwright,
    marker,
    newTeammate,
  }) => {
    const mate = await newTeammate({ roleKey: 'admin' })
    const admin = await mate.api(playwright)
    const customers = await Promise.all(
      ['one', 'two'].map((tag) => seedPerson(marker, 'customer', { tag }))
    )
    const triggers =
      kind === 'ticket'
        ? ['ticket.created', 'ticket.status_changed']
        : [
            'conversation.created',
            'conversation.status_changed',
            'conversation.csat_submitted',
            'conversation.csat_changed',
            'conversation.assigned',
            'conversation.priority_changed',
          ]
    try {
      await withWorkflows(
        triggers.map((trigger) => limited(marker, trigger)),
        async (ids) => {
          const chats: string[] = []
          for (const [index, customer] of [customers[0], customers[0], customers[1]].entries()) {
            const visitor = await apiAs(playwright, customer)
            const title = `Invoice ${index} ${marker}`
            try {
              if (kind === 'ticket') {
                const ticket = await fnOk<{ id: string }>(visitor, 'createMyTicketFn', {
                  title,
                  description: 'Can you resend this invoice?',
                })
                const chat = await ticketConversationUuid(uuidOf(ticket.id))
                chats.push(chat)
                await delivered('ticket.created', ticket.id)
                await fnOk(admin, 'setTicketStatusFn', {
                  ticketId: ticket.id,
                  statusId: await ticketStatusId('closed'),
                })
                await delivered('ticket.status_changed', ticket.id)
              } else {
                const { id: conversationId, uuid } = await startPortalConversation(
                  visitor,
                  customer,
                  title
                )
                chats.push(uuid)
                await fnOk(admin, 'assignConversationFn', { conversationId, assignTo: 'me' })
                await fnOk(admin, 'setConversationPriorityFn', { conversationId, priority: 'high' })
                await fnOk(admin, 'sendAgentMessageFn', {
                  conversationId,
                  content: 'Your invoice is ready.',
                })
                await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'closed' })
                await fnOk(visitor, 'submitCsatFn', { conversationId, rating: 3 })
                const changed = await fnOk<{ success: boolean }>(visitor, 'recordCsatViaTokenFn', {
                  token: mintCsatToken(conversationId, customer.principalId),
                  rating: 5,
                })
                expect(changed.success).toBe(true)
                await Promise.all(triggers.map((type) => delivered(type, conversationId)))
              }
            } finally {
              await visitor.dispose()
            }
          }
          expect(new Set(chats).size).toBe(3)
          await verifyStarts(
            ids,
            triggers,
            customers.map((c) => c.principalUuid),
            chats
          )
        }
      )
    } finally {
      await admin.dispose()
    }
  })
}

// A public status incident has no conversation or customer. Even a stored
// person limit should never charge the admin who posts two different incidents.
test('two public incidents by one teammate are independent of a person cap', async ({
  playwright,
  marker,
  newTeammate,
}) => {
  const author = await newTeammate({ roleKey: 'admin' })
  const admin = await author.api(playwright)
  const clean: Array<[string, string]> = []
  try {
    const monitor = await fnOk<{ id: string }>(admin, 'createStatusComponentFn', {
      name: 'Storage ' + marker,
    })
    clean.push(['deleteStatusComponentFn', monitor.id])
    const workflow = await fnOk<{ id: string }>(admin, 'createWorkflowFn', {
      name: marker,
      class: 'background',
      triggerType: 'status.incident_posted',
      triggerSettings: { status: { monitorIds: [monitor.id] }, frequencyCap: { type: 'once' } },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'bell',
            type: 'action',
            action: { type: 'notify_team', principalIds: [author.principalId] },
          },
        ],
        edges: [{ from: 'trigger', to: 'bell' }],
      },
    })
    clean.push(['deleteWorkflowFn', workflow.id])
    await fnOk(admin, 'setWorkflowStatusFn', { id: workflow.id, status: 'live' })
    for (const problem of ['Uploads', 'Downloads']) {
      const incident = await fnOk<{ id: string }>(admin, 'createStatusIncidentFn', {
        title: problem + ' ' + marker,
        kind: 'incident',
        status: 'investigating',
        body: problem + ' are delayed.',
        notifySubscribers: false,
        affectedComponents: [{ componentId: monitor.id, componentStatus: 'major_outage' }],
      })
      clean.push(['deleteStatusIncidentFn', incident.id])
      await pollFor(
        'status dispatch to acknowledge ' + problem,
        async () => {
          const [job] =
            await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload->'event'->>'type'='status.incident_created'
            AND payload->'event'->'data'->'incident'->>'id'=${incident.id}`
          return job?.job_id as string | undefined
        },
        { timeoutMs: 20000 }
      )
    }
    const runs =
      await supportDb()`SELECT state,conversation_id,subject_principal_id FROM workflow_runs
      WHERE workflow_id=${toUuid(workflow.id as WorkflowId)}`
    expect(Array.from(runs)).toEqual(
      Array(2).fill({ state: 'done', conversation_id: null, subject_principal_id: null })
    )
  } finally {
    try {
      for (const [fn, id] of clean.reverse()) await fnOk(admin, fn, { id })
    } finally {
      await admin.dispose()
    }
  }
})

test('a capped assignment leaves the next customer rule eligible across a restart', async ({
  playwright,
  marker,
  newTeammate,
  request,
}) => {
  const rule = limited(marker, 'conversation.assigned')
  function onAssignment(
    name: string,
    frequencyCap: Record<string, unknown>,
    sortOrder: number,
    kind: WorkflowSpec['class'] = 'background'
  ): WorkflowSpec {
    return {
      ...rule,
      name: name + ' ' + marker,
      class: kind,
      sortOrder,
      triggerSettings: { ...rule.triggerSettings, frequencyCap },
    }
  }
  const rules = [
    onAssignment('Welcome', { type: 'once' }, 10, 'customer_facing'),
    onAssignment('Returning', { type: 'unlimited' }, 20, 'customer_facing'),
    onAssignment('Daily', { type: 'once_per_days', days: 1 }, 30),
    onAssignment('First two', { type: 'n_total', count: 2 }, 40),
  ]
  const mate = await newTeammate({ roleKey: 'admin' })
  const admin = await mate.api(playwright)
  const customer = await seedPerson(marker, 'customer', { tag: 'returning' })
  const visitor = await apiAs(playwright, customer)
  const sql = supportDb()
  try {
    await withWorkflows(rules, async (ids) => {
      const chats: string[] = []
      for (let i = 0; i < 4; i++) {
        if (i === 2) {
          await app.crash()
          // Age just this daily window. Lifetime limits survive the restart.
          const expired = await sql`UPDATE workflow_run_events SET at=at - interval '25 hours'
            WHERE workflow_id=${toUuid(ids[2] as WorkflowId)} AND kind='started' RETURNING run_id`
          expect.soft(expired).toHaveLength(1)
          await app.start(request)
        }
        const chat = await startPortalConversation(visitor, customer, marker + ' ' + i)
        chats.push(chat.uuid)
        await fnOk(admin, 'assignConversationFn', { conversationId: chat.id, assignTo: 'me' })
        await delivered('conversation.assigned', chat.id)
      }
      const expected = [[0], [1, 2, 3], [0, 2], [0, 1]]
      for (const [index, id] of ids.entries()) {
        const rows = await sql`SELECT conversation_id FROM workflow_runs
          WHERE workflow_id=${toUuid(id as WorkflowId)} AND state='done' ORDER BY started_at`
        expect
          .soft(
            rows.map((r) => chats.indexOf(r.conversation_id)),
            rules[index].name
          )
          .toEqual(expected[index])
      }
    })
  } finally {
    await visitor.dispose()
    await admin.dispose()
  }
})
