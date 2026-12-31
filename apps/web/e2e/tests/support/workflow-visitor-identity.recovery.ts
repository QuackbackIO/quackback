import { toUuid, type ConversationId } from '@quackback/ids'
import type { APIRequestContext } from '@playwright/test'
import { runsFor, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { test, expect } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'
import { createTeam } from '../../support/teammates'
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

async function signInDuringDispatch(job: string, identify: () => Promise<string>) {
  const sql = supportDb()
  let signingIn: Promise<string> | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='65s'`
      const [gate] = await tx`SELECT pg_backend_pid() AS pid`
      // The identity change repoints the conversation, messages, runs and
      // history before it reaches requester subscriptions. Stop it here
      // while the old guest still exists and the new identity is uncommitted.
      await tx`LOCK TABLE ticket_subscriptions IN SHARE MODE`
      signingIn = identify()
      const merging = await pollFor(
        'sign-in to reach subscriptions',
        async () => {
          const [row] = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
          AND query ILIKE '%delete from "ticket_subscriptions"%'`
          return row
        },
        { timeoutMs: 24000 }
      )
      expect(
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending' RETURNING id`
      ).toHaveLength(1)
      await pollFor(
        'the worker to reach the same conversation',
        async () => {
          const [row] = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${merging.pid}=ANY(pg_blocking_pids(pid))
          AND wait_event_type='Lock'
          AND (query ILIKE '%update "conversations" set%priority%'
            OR query ILIKE '%select%visitor_principal_id%'
            OR query ILIKE '%select%conversation_messages%'
            OR query ILIKE '%insert into "workflow_runs"%')`
          return row
        },
        { timeoutMs: 24000 }
      )
    })
  } catch (error) {
    await signingIn?.catch(() => undefined)
    throw error
  }
  if (!signingIn) throw new Error('The visitor did not start signing in')
  return signingIn
}

for (const triggerType of ['message.created', 'conversation.created'] as const) {
  for (const ordering of [
    'before dispatch',
    'during dispatch',
    'during dispatch with a team wait',
    'after dispatch',
    'during webhook',
    'after webhook',
    'during webhook before wait',
  ] as const) {
    test(
      'a visitor signs in around a queued start (' + triggerType + ', ' + ordering + ')',
      async ({ request, marker, customerEmail }) => {
        test.setTimeout(130000)
        const sql = supportDb()
        const webhook = ordering.includes('webhook')
        const park = ordering === 'during webhook before wait'
        const rule: WorkflowSpec = {
          name: 'Prioritise support requests',
          class: 'background',
          live: true,
          triggerType,
          triggerSettings: { frequencyCap: { type: 'once' } },
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              ...(webhook
                ? [
                    {
                      id: 'lookup',
                      type: 'action' as const,
                      action: { type: 'send_webhook' as const, url: sink.url(marker) },
                    },
                  ]
                : []),
              {
                id: 'priority',
                type: 'action',
                action: { type: 'set_priority', priority: 'urgent' },
              },
              ...(park
                ? [
                    { id: 'pause', type: 'wait' as const, seconds: 3600 },
                    {
                      id: 'later',
                      type: 'action' as const,
                      action: { type: 'set_priority' as const, priority: 'low' as const },
                    },
                  ]
                : []),
            ],
            edges: [
              ...(webhook
                ? [
                    { from: 'start', to: 'lookup' },
                    { from: 'lookup', to: 'priority' },
                  ]
                : [{ from: 'start', to: 'priority' }]),
              ...(park
                ? [
                    { from: 'priority', to: 'pause' },
                    { from: 'pause', to: 'later' },
                  ]
                : []),
            ],
          },
        }
        const watchTeam = ordering === 'during dispatch with a team wait'
        if (watchTeam) {
          // A later team assignment needs a conversation lock when the run
          // starts. Sign-in takes that lock before updating the messages.
          const team = await createTeam(marker)
          rule.graph.nodes.push(
            { id: 'later', type: 'wait', seconds: 3600 },
            { id: 'route', type: 'action', action: { type: 'assign_team', teamId: team.id } }
          )
          rule.graph.edges.push({ from: 'priority', to: 'later' }, { from: 'later', to: 'route' })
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
          let signedIn = ordering === 'before dispatch' ? await identify() : null
          const overlap = ordering === 'during dispatch' || watchTeam
          if (overlap)
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${job} AND status='pending' RETURNING id`
            ).toHaveLength(1)
          if (webhook) {
            // Exercise the final attempt. A fresh attempt could reload the
            // subject from the run and hide a failed transition.
            expect(
              await sql`UPDATE job_queue SET attempts=max_attempts-1
              WHERE job_id=${job} AND status='pending' RETURNING id`
            ).toHaveLength(1)
            if (ordering !== 'after webhook') await sink.respondWith(marker, 'hold')
          }
          await app.crash()
          await app.start(request)
          if (overlap) signedIn = await signInDuringDispatch(job, identify)
          if (webhook && ordering !== 'after webhook') {
            try {
              const [sent] = await sink.waitForDeliveries(marker)
              expect(sent.status).toBeNull()
              signedIn = await identify()
            } finally {
              await sink.respondWith(marker, 200)
            }
          }
          const delivery = await pollFor(
            'the held dispatch to finish',
            async () => {
              const [row] = await sql`SELECT status, attempts FROM job_queue WHERE job_id=${job}`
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
        WHERE r.conversation_id=${uuid} AND r.id=${runs[0]?.id ?? null} ORDER BY e.kind`
          expect(owner.identified).toBe(true)
          if (webhook) expect((await sink.deliveries(marker)).map((d) => d.status)).toEqual([200])
          expect.soft(delivery.status).toBe('succeeded')
          expect.soft(owner.priority).toBe('urgent')
          expect.soft(runs.map((r) => r.state)).toEqual([watchTeam || park ? 'waiting' : 'done'])
          if (watchTeam) {
            expect(delivery.attempts).toBe(1)
            expect(runs[0]?.cursor).toMatchObject({
              waitKind: 'timer',
              teamVersion: expect.any(String),
            })
          }
          expect.soft(runs[0]?.subject_principal_id).toBe(owner.principal_id)
          expect
            .soft(events)
            .toEqual(
              ['started', watchTeam || park ? 'waiting' : 'completed']
                .sort()
                .map((kind) => ({ kind, attributed: true }))
            )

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
