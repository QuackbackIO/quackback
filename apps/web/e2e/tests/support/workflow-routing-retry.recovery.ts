/** A retry at the first assignment must keep the original meaning of that step. */
import { setTimeout as delay } from 'node:timers/promises'
import postgres from 'postgres'
import { toUuid, type TeamId, type ConversationId, type WorkflowId } from '@quackback/ids'
import {
  conversationRow,
  emailConversation,
  fireWaitJobsNow,
  runEventKinds,
  runsFor,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  assignmentNotices,
  clearAllPresence,
  goOnline,
  conversationState,
} from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async () => {
  await app.setup()
  await clearAllPresence()
})
test.afterEach(() => app.teardown())

function route(
  marker: string,
  kind: WorkflowSpec['class'],
  teamId: string,
  delayed: boolean
): WorkflowSpec {
  const start = { id: 'start', type: 'trigger' }
  const wait = { id: 'pause', type: 'wait', seconds: 3600 }
  const follow = {
    id: 'priority',
    type: 'action',
    action: { type: 'set_priority', priority: 'high' },
  }
  const end = { from: 'route', to: 'priority' }
  const assign = {
    id: 'route',
    type: 'action',
    action: { type: 'assign_team', teamId },
  }
  return {
    name: marker,
    class: kind,
    triggerType: 'conversation.created',
    live: true,
    triggerSettings: {
      channels: ['email'],
      audience: { field: 'conversation.inbound_address', op: 'is_set' },
    },
    graph: {
      nodes: delayed ? [start, wait, assign, follow] : [start, assign, follow],
      edges: delayed
        ? [{ from: 'start', to: 'pause' }, { from: 'pause', to: 'route' }, end]
        : [{ from: 'start', to: 'route' }, end],
    },
  }
}

// Hold the start or timer claim open until our second lock is in line. The
// worker then commits its checkpoint but cannot begin the assignment. Both
// the uninterrupted case and the retry see the same stored run at this point.
async function beforeAssignment(
  workflow: string,
  waiting: string | undefined,
  release: () => Promise<string>,
  compete: (chat: string) => Promise<unknown> | undefined,
  inspect: (chat: string) => Promise<void>
) {
  const sql = supportDb()
  // The support pool has two connections. Observe the lock queue on a third.
  const observer = postgres(supportEnv().databaseUrl, {
    max: 1,
    onnotice: () => {},
  })
  const blocked = (pid: number, statement: string) =>
    pollFor(
      'backend ' + pid + ' to block ' + statement,
      async () => {
        const [row] = await observer`SELECT pid FROM pg_stat_activity
     WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))
     AND ltrim(query) ILIKE ${statement}`
        return row?.pid as number | undefined
      },
      { timeoutMs: 5000, intervalMs: 50 }
    )
  const gate = await sql.reserve()
  let held = true
  async function unlock() {
    if (!held) return
    held = false
    try {
      await gate`ROLLBACK`
    } finally {
      gate.release()
    }
  }
  try {
    await gate`BEGIN`
    await gate`SET LOCAL lock_timeout='8s'`
    await gate`SET LOCAL idle_in_transaction_session_timeout='55s'`
    if (waiting) await gate`SELECT id FROM workflow_runs WHERE id=${waiting} FOR UPDATE`
    else await gate`LOCK TABLE workflow_run_events IN SHARE MODE`
    const [first] = await gate`SELECT pg_backend_pid() AS pid`
    const chat = await release()
    const claim = await blocked(
      first.pid,
      waiting ? 'update%workflow_runs%' : 'insert%workflow_run_events%'
    )
    // Queue the teammate behind admission while it still owns the chat.
    const write = compete(chat)
    if (write) {
      await Promise.race([
        blocked(claim, 'select%from%conversations%for no key update%'),
        write.then(() => {
          throw new Error('Teammate write finished without waiting for workflow admission')
        }),
      ])
    }
    return await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout='8s'`
      await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
      const [second] = await tx`SELECT pg_backend_pid() AS pid`
      // Stop at the claim read. By the cursor update the worker owns the chat.
      const pending = tx`LOCK TABLE workflow_runs IN ACCESS EXCLUSIVE MODE`.execute()
      try {
        await blocked(claim, 'LOCK TABLE workflow_runs%')
      } finally {
        await unlock()
        await pending
      }
      const worker = await blocked(second.pid, 'select%id%from%workflow_runs%checkpoint,token%')
      const locks = await observer`SELECT mode FROM pg_locks WHERE pid=${worker}
        AND relation='conversations'::regclass AND granted AND mode='RowShareLock'`
      expect(locks, 'The assignment gate must stop the worker before it locks the chat').toEqual([])
      const [run] = await tx`SELECT id,state, cursor#>>'{checkpoint,next}' AS step,
       cursor#>>'{checkpoint,inFlight}' AS doing,cursor->>'resumeNodeId' AS next_node, cursor ? 'resumedAt' AS resumed,
       cursor#>>'{checkpoint,jobId}' AS job
       FROM workflow_runs WHERE workflow_id=${toUuid(workflow as WorkflowId)}
       AND conversation_id=${toUuid(chat as ConversationId)}`
      expect(run).toMatchObject({
        state: 'running',
        step: '0',
        doing: null,
        next_node: waiting ? 'route' : null,
        resumed: Boolean(waiting),
      })
      const [job] = await observer`SELECT job_id,attempts,status FROM job_queue
       WHERE id=${run.job} AND queue=${waiting ? 'workflow-wait' : 'workflow-dispatch'}`
      expect(job).toMatchObject({ status: 'running', attempts: 1 })
      if (write) {
        await Promise.race([
          write,
          delay(5000, undefined, { ref: false }).then(() => {
            throw new Error('Teammate write blocked while the workflow was waiting to assign')
          }),
        ])
      }
      await inspect(chat)
      return {
        chat,
        job: job.job_id as string,
        worker,
        runId: run.id as string,
      }
    })
  } finally {
    await unlock()
    await observer.end({ timeout: 1 })
  }
}

for (const kind of ['background', 'customer_facing'] as const) {
  for (const [scenario, restart] of [
    ['agent', false],
    ['agent', true],
    ['closed', false],
    ['closed', true],
    ['automatic', false],
    ['automatic', true],
    ['unclaimed', true],
  ] as const) {
    const label = {
      agent: 'preserves an individual owner on arrival',
      closed: 'keeps a closed email out of the team queue',
      automatic: 'assigns a team after a wait without replacing the agent',
      unclaimed: 'handles an unclaimed email',
    }[scenario]
    test(
      kind + ' routing ' + label + ' ' + (restart ? 'with retry' : 'without retry'),
      async ({ request, marker, customerEmail, playwright, newTeammate }) => {
        const sql = supportDb()
        await app.start(request)
        const manager = await newTeammate({ roleKey: 'admin' })
        const admin = await manager.api(playwright)
        const accounts = await createTeam(marker, 'Accounts ' + marker.slice(-10))
        const delayed = scenario === 'automatic'
        const automatic = delayed || scenario === 'unclaimed'
        try {
          await fnOk(admin, 'updateConversationRoutingFn', {
            enabled: automatic,
            strategy: 'auto_assign_active',
          })
          await withWorkflows([route(marker, kind, accounts.id, delayed)], async ([id]) => {
            const candidate = automatic ? await newTeammate({ roleKey: 'support_lead' }) : undefined
            const stream = candidate ? await goOnline(candidate) : undefined
            // The fallback may claim a waiting chat. It must leave an immediate
            // team assignment alone even when the worker restarts.
            const agent = delayed ? candidate : undefined
            try {
              const send = () => emailConversation(request, customerEmail, marker)
              const parked = delayed ? await send() : undefined
              const waiting = parked ? await waitForRun(parked, id, 'waiting') : undefined
              if (agent && parked) {
                await expect
                  .poll(() => conversationState(parked), { timeout: 15000 })
                  .toMatchObject({
                    assignedTeam: null,
                    assignedAgent: agent.principalId,
                  })
              }
              const { chat, job, worker, runId } = await beforeAssignment(
                id,
                waiting?.id,
                async () => {
                  const chat = parked ?? (await send())
                  expect(await conversationState(chat)).toMatchObject({
                    status: 'open',
                    assignedTeam: null,
                    assignedAgent: agent?.principalId ?? null,
                  })
                  if (waiting) expect(await fireWaitJobsNow(waiting.id)).toBe(1)
                  return chat
                },
                (chat) => {
                  if (scenario === 'agent') {
                    return fnOk(admin, 'assignConversationFn', {
                      conversationId: chat,
                      assignTo: 'me',
                    })
                  }
                  if (scenario === 'closed') {
                    return fnOk(admin, 'setConversationStatusFn', {
                      conversationId: chat,
                      status: 'closed',
                    })
                  }
                },
                async (chat) => {
                  if (scenario === 'agent') {
                    expect((await conversationState(chat)).assignedAgent).toBe(manager.principalId)
                  }
                  if (scenario === 'closed') {
                    expect((await conversationState(chat)).status).toBe('closed')
                  }
                  if (restart) await app.crash()
                }
              )
              if (restart) {
                // The blocked backend must have gone away without writing the action claim.
                await pollFor('the stopped worker to disconnect', async () => {
                  const [backend] =
                    await sql`select pid from pg_stat_activity where pid=${worker} and datname=current_database()`
                  return backend ? null : true
                })
                const [stored] = await sql`SELECT state,cursor#>>'{checkpoint,inFlight}' AS doing,
              cursor#>>'{checkpoint,next}' AS step,cursor->>'resumeNodeId' AS next_node
              FROM workflow_runs WHERE id=${runId}`
                expect(stored).toMatchObject({
                  state: 'running',
                  doing: null,
                  step: '0',
                  next_node: delayed ? 'route' : null,
                })
                const expired =
                  await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE job_id=${job} AND status='running' AND attempts=1 RETURNING id`
                expect(expired).toHaveLength(1)
                await app.start(request)
              }
              await expect
                .poll(
                  async () => {
                    const [done] = await sql`SELECT attempts FROM job_queue
             WHERE job_id=${job} AND status='succeeded'`
                    return done?.attempts
                  },
                  { timeout: 25000 }
                )
                .toBe(restart ? 2 : 1)
              expect(await runsFor(chat, id)).toMatchObject([{ id: runId, state: 'done' }])
              expect((await conversationRow(chat)).priority).toBe('high')
              const events = await runEventKinds(runId)
              expect(events.filter((e) => e === 'started')).toHaveLength(1)
              expect(events.filter((e) => e === 'completed')).toHaveLength(1)
              if (!automatic) {
                expect((await assignmentNotices(chat)).map((notice) => notice.kind)).toEqual(
                  scenario === 'agent' ? ['assigned'] : []
                )
              }
              const final = await conversationState(chat)
              expect(final).toMatchObject({
                status: scenario === 'closed' ? 'closed' : 'open',
                assignedTeam: delayed || scenario === 'unclaimed' ? accounts.id : null,
                assignedAgent:
                  scenario === 'agent' ? manager.principalId : (agent?.principalId ?? null),
              })
            } finally {
              stream?.close()
            }
          })
        } finally {
          await admin.dispose()
          await sql`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(accounts.id as TeamId)}`
        }
      }
    )
  }
}
