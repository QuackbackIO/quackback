import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { toUuid, type ConversationId, type WorkflowRunId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { conversations, eq, principal, sql, workflowRuns, workflows } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { makeConditionContext } from './workflow-test-utils'

const schema = 'workflow_survey_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 3,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema + ',public' },
})
const db = createDbFromSql(pool)
const applyAction = vi.fn()
let engine: typeof import('../workflow.engine')
let sweep: typeof import('../workflow-sweep')

const mocks: Record<string, () => object | Promise<object>> = {
  '@/lib/server/db': async () => ({
    ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
    db,
  }),
  '../action.executor': () => ({ applyAction }),
  '@/lib/server/domains/settings/settings.office-hours': () => ({
    getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
  }),
  '@/lib/server/domains/settings/settings.workflows': () => ({
    getWorkflowAbandonedAutoCloseSettings: async () => ({
      enabled: true,
      waitMinutes: 5,
      keepIfEmailCaptured: true,
    }),
  }),
}

beforeAll(async () => {
  // The survey must commit while a second connection holds the chat, so
  // the single-transaction fixture cannot be used.
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'principal',
    'conversations',
    'workflows',
    'workflow_runs',
    'workflow_run_events',
  ])
    await pool`create table ${pool(schema + '.' + table)} (like public.${pool(table)} including all)`
  for (const [path, factory] of Object.entries(mocks)) vi.doMock(path, factory)
  engine = await import('../workflow.engine')
  sweep = await import('../workflow-sweep')
})
beforeEach(() => applyAction.mockReset())

afterAll(async () => {
  for (const path of Object.keys(mocks)) vi.doUnmock(path)
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

const graph = {
  nodes: [
    { id: 'start', type: 'trigger' as const },
    {
      id: 'ask',
      type: 'request_csat' as const,
      body: { type: 'doc' as const, content: [{ type: 'text' as const, text: 'How was it?' }] },
      allowTypingInterrupt: false,
    },
  ],
  edges: [{ from: 'start', to: 'ask' }],
}

/** A closed chat with no rating, and a live survey workflow. */
async function closedChat() {
  const [visitor] = await db
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  const [chat] = await db
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor!.id,
      channel: 'messenger',
      status: 'closed',
      resolvedAt: new Date(),
    })
    .returning()
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Ask for a rating',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph,
    })
    .returning()
  return { chat: chat!.id, workflow: workflow! }
}

/** Sign-in moves the conversation first and its runs last. */
async function signInDuring(
  chat: ConversationId,
  runId: () => Promise<WorkflowRunId>,
  survey: () => unknown
) {
  await db.transaction(async (tx) => {
    await tx.update(conversations).set({ subject: 'moved' }).where(eq(conversations.id, chat))
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    survey()
    await vi.waitFor(async () => {
      const blocked = await pool`select 1 from pg_stat_activity
        where ${me!.pid} = any(pg_blocking_pids(pid))`
      expect(blocked).toHaveLength(1)
    })
    await tx.execute(sql`set local lock_timeout='500ms'`)
    await tx.execute(
      sql`update workflow_runs set subject_principal_id=null where id=${toUuid(await runId())}`
    )
  })
}

it('expires a survey while a customer signs in', async () => {
  const { chat, workflow } = await closedChat()
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat,
      customerFacing: true,
      state: 'waiting',
      graph,
      cursor: {
        waitKind: 'input',
        blockKind: 'csat',
        resumeNodeId: 'ask',
        blockMessageId: 'conversation_message_survey',
        waitSeq: 1,
        waitStartedAt: new Date(Date.now() - 600_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    })
    .returning()
  let swept: Promise<number> | undefined
  await signInDuring(
    chat,
    async () => run!.id,
    () => (swept = sweep.sweepExpiredInputWaits(new Date()))
  )
  expect(await swept).toBe(1)
  const [after] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id))
  expect(after!.state).toBe('interrupted')
})

it('waits for a rating asked elsewhere while a customer signs in', async () => {
  const { chat, workflow } = await closedChat()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const asked = new Promise<void>((resolve) =>
    applyAction.mockImplementationOnce(async () => {
      resolve()
      await held
      return { label: 'The closing message already asked', blockSkipped: true }
    })
  )
  const running = engine.runWorkflow(workflow, makeConditionContext(), { conversationId: chat })
  await asked
  await signInDuring(
    chat,
    async () => {
      const [row] = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(eq(workflowRuns.conversationId, chat))
      return row!.id
    },
    release
  )
  const run = await running
  expect(run?.state).toBe('waiting')
  expect(run?.cursor).toMatchObject({ watchesRating: true })
})
