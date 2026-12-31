import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  assistantInvolvements,
  conversations,
  eq,
  sql,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

const schema = 'workflow_expiry_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 3,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema + ',public' },
})
const db = createDbFromSql(pool)
let resume: typeof import('../workflow.engine').resumeWorkflowRun

beforeAll(async () => {
  // The expiry must commit while a second connection holds the chat, so the
  // single-transaction fixture cannot be used.
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'conversations',
    'workflows',
    'workflow_runs',
    'workflow_run_events',
    'assistant_involvements',
  ])
    await pool`create table ${pool(schema + '.' + table)} (like public.${pool(table)} including all)`
  vi.doMock('@/lib/server/db', async () => ({
    ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
    db,
  }))
  vi.doMock('../action.executor', () => ({
    applyAction: vi.fn().mockResolvedValue({ label: 'ok' }),
  }))
  vi.doMock('@/lib/server/domains/settings/settings.office-hours', () => ({
    getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
  }))
  resume = (await import('../workflow.engine')).resumeWorkflowRun
})

afterAll(async () => {
  for (const path of [
    '@/lib/server/db',
    '../action.executor',
    '@/lib/server/domains/settings/settings.office-hours',
  ])
    vi.doUnmock(path)
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

/** A run waiting on its AI answer, `waitSeq` waits in. */
async function waitingRun(waitSeq: number, startedAt = new Date(Date.now() - 60_000)) {
  const [chat] = await db
    .insert(conversations)
    .values({ visitorPrincipalId: createId('principal'), channel: 'messenger' })
    .returning()
  const graph = {
    nodes: [
      { id: 'start', type: 'trigger' },
      { id: 'ask', type: 'let_assistant_answer' },
      { id: 'human', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
    ],
    edges: [
      { from: 'start', to: 'ask' },
      { from: 'ask', to: 'human', branch: 'escalated' },
    ],
  }
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Check a refund',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph,
    } as never)
    .returning()
  const waitStartedAt = new Date(startedAt.getTime() + 30_000)
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow!.id,
      conversationId: chat!.id,
      customerFacing: true,
      state: 'waiting',
      graph,
      startedAt,
      cursor: {
        waitKind: 'assistant',
        resumeNodeId: 'ask',
        visitedNodeIds: ['start', 'ask'],
        waitSeq,
        waitStartedAt: waitStartedAt.toISOString(),
        expiresAt: null,
      },
    } as never)
    .returning()
  return { chat: chat!, run: run!, waitStartedAt }
}

const transferred = (conversationId: typeof conversations.$inferSelect.id, endedAt: Date) =>
  db.insert(assistantInvolvements).values({
    conversationId,
    triggeredBy: 'first_touch',
    status: 'handed_off',
    handoffReason: 'explicit_request',
    endedAt,
  })

const expire = (id: typeof workflowRuns.$inferSelect.id, waitSeq: number) =>
  resume(id, {
    assistantOutcome: 'escalated',
    expectedWaitSeq: waitSeq,
    claimEvent: 'swept_assistant_expired',
  })

const guarded = async (id: typeof workflowRuns.$inferSelect.id) => {
  const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, id))
  return 'resumedHandoff' in (run!.cursor as object)
}

it('waits for a sign-in that already holds the conversation', async () => {
  const { chat, run } = await waitingRun(1)
  await transferred(chat.id, new Date())
  let expiry: ReturnType<typeof expire> | undefined
  await db.transaction(async (tx) => {
    // Sign-in moves the conversation first and its runs last.
    await tx.update(conversations).set({ subject: 'moved' }).where(eq(conversations.id, chat.id))
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    expiry = expire(run.id, 1)
    await vi.waitFor(async () => {
      const blocked = await pool`select 1 from pg_stat_activity
        where ${me!.pid} = any(pg_blocking_pids(pid))`
      expect(blocked).toHaveLength(1)
    })
    await tx.execute(sql`set local lock_timeout='500ms'`)
    await tx.execute(
      sql`update workflow_runs set subject_principal_id=null where id=${toUuid(run.id)}`
    )
  })
  expect((await expiry)?.state).toBe('done')
  expect(await guarded(run.id)).toBe(true)
})

it.each([
  ['during the wait', 1, 31_000, true],
  ['before the first wait was saved', 1, 29_000, true],
  ['before the run started', 1, -1_000, false],
  ['before a later wait was saved', 2, 29_000, false],
] as const)('matches a transfer %s', async (_, waitSeq, after, matched) => {
  const { chat, run } = await waitingRun(waitSeq)
  await transferred(chat.id, new Date(run.startedAt.getTime() + after))
  expect((await expire(run.id, waitSeq))?.state).toBe('done')
  expect(await guarded(run.id)).toBe(matched)
})
