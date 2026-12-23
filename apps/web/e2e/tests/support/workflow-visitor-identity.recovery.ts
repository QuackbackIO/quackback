import { toUuid, type ConversationId } from '@quackback/ids'
import type { APIRequestContext } from '@playwright/test'
import { runsFor, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { test, expect } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  mintVisitor,
  resetIdentifyBudget,
  signSsoToken,
  visitorSend,
  widgetSecret,
} from '../../support/widget-portal'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

async function signIn(request: APIRequestContext, previousToken: string, ssoToken: string) {
  const response = await request.post('/api/widget/identify', {
    data: { ssoToken, previousToken },
    headers: { authorization: 'Bearer ' + previousToken },
  })
  expect(response.status()).toBe(200)
  const { sessionToken } = (await response.json()) as { sessionToken: string }
  expect(sessionToken).toBeTruthy()
  return sessionToken
}

for (const triggerType of ['message.created', 'conversation.created'] as const) {
  for (const ordering of ['before dispatch', 'after dispatch'] as const) {
    test(
      'a visitor signs in around a queued start (' + triggerType + ', ' + ordering + ')',
      async ({ request, marker, customerEmail }) => {
        test.setTimeout(130000)
        const sql = supportDb()
        const rule: WorkflowSpec = {
          name: 'Prioritise support requests',
          class: 'background',
          live: true,
          triggerType,
          triggerSettings: { frequencyCap: { type: 'once' } },
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              {
                id: 'priority',
                type: 'action',
                action: { type: 'set_priority', priority: 'urgent' },
              },
            ],
            edges: [{ from: 'start', to: 'priority' }],
          },
        }
        const visitor = await mintVisitor()
        await resetIdentifyBudget()
        const identity = signSsoToken(
          { id: 'billing-' + marker, email: customerEmail, name: 'Mina Patel' },
          await widgetSecret(request)
        )
        await withWorkflows([rule], async ([workflow]) => {
          const {
            conversation: { id: chat },
          } = await visitorSend(request, visitor.token, 'Please check my invoice. ' + marker)
          const uuid = toUuid(chat as ConversationId)
          const job = await pollFor(
            'the opening event to queue',
            async () => {
              const [row] =
                await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='pending'
          AND payload#>>'{event,type}'=${triggerType} AND payload#>>'{event,data,conversation,id}'=${chat}`
              return row?.job_id as string | undefined
            },
            { timeoutMs: 25000 }
          )
          const identify = () => signIn(request, visitor.token, identity)
          const signedIn = ordering === 'before dispatch' ? await identify() : null
          await app.crash()
          await app.start(request)
          const delivery = await pollFor(
            'the held dispatch to finish',
            async () => {
              const [row] = await sql`SELECT status FROM job_queue WHERE job_id=${job}`
              return ['succeeded', 'failed'].includes(row?.status) ? row : null
            },
            { timeoutMs: 50000 }
          )
          const token = signedIn ?? (await identify())
          const [owner] =
            await sql`SELECT u.email=${customerEmail} AS identified,c.priority,c.visitor_principal_id AS principal_id
        FROM conversations c JOIN principal p ON c.visitor_principal_id=p.id JOIN "user" u ON u.id=p.user_id
        WHERE c.id=${uuid}`
          const runs = await runsFor(chat, workflow)
          const events =
            await sql`SELECT e.kind,e.subject_principal_id=c.visitor_principal_id AS attributed
        FROM workflow_runs r JOIN workflow_run_events e ON r.id=e.run_id JOIN conversations c ON c.id=r.conversation_id
        WHERE r.conversation_id=${uuid} AND e.kind='started'`
          expect(owner.identified).toBe(true)
          expect(delivery.status).toBe('succeeded')
          expect.soft(owner.priority).toBe('urgent')
          expect.soft(runs.map((r) => r.state)).toEqual(['done'])
          expect.soft(runs[0]?.subject_principal_id).toBe(owner.principal_id)
          expect.soft(events).toEqual([{ kind: 'started', attributed: true }])

          // A later chat belongs to the same person and must not spend a second slot.
          const {
            conversation: { id: again },
          } = await visitorSend(request, token, 'Can we check the same bill again?')
          expect(again).not.toBe(chat)
          await pollFor(
            'the signed-in start to be considered',
            async () => {
              const [row] =
                await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
          AND payload#>>'{event,type}'=${triggerType} AND payload#>>'{event,data,conversation,id}'=${again}`
              return row?.job_id as string | undefined
            },
            { timeoutMs: 30000 }
          )
          expect(await runsFor(again, workflow)).toHaveLength(0)
        })
      }
    )
  }
}
