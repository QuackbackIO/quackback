/**
 * What becomes of work that waits in idle workspaces when a worker starts, on real
 * Postgres: the real worker, queue, schedule and clock lane, as a pooled process
 * serving several workspaces with a database each.
 *
 * Idle workspaces are parked unopened at a start, so each kind of waiting work has
 * to be found afterwards, run once, and run in its own workspace.
 */
import postgres from 'postgres'
// The lint rule reserves @quackback/db/client for db.ts; test fixtures that need
// connections of their own are sanctioned callers, same as the harness here.
// oxlint-disable-next-line no-restricted-imports
import { createDbFromSql, type Database } from '@quackback/db/client'
import { createId } from '@quackback/ids'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { OWN_DATABASE_TIMEOUT_MS, createOwnDatabase, dropOwnDatabase } from './own-database'

const own = await vi.hoisted(async () => {
  if (!process.env.BASE_URL?.startsWith('http')) process.env.BASE_URL = 'http://localhost:3000'
  process.env.SECRET_KEY ??= 'test-secret-key-for-worker-start-0123456789'
  process.env.QUACKBACK_TENANCY = 'pooled'
  process.env.JOB_POLL_INTERVAL_MS = '50'
  const { claimOwnDatabase } = await import('./own-database')
  return claimOwnDatabase('worker_start')
})

const ACTIVE = 'ws_active'
/** One idle workspace for each kind of work that can wait in it. */
const IDLE = [
  'ws_overdue',
  'ws_soon',
  'ws_snooze',
  'ws_deadline',
  'ws_warning',
  'ws_later',
  'ws_empty',
] as const
const ALL = [...IDLE, ACTIVE]

const opened = vi.hoisted(() => [] as string[])

vi.mock('@/lib/server/config', async (importOriginal) => {
  const { config } = await importOriginal<typeof import('@/lib/server/config')>()
  const fixed: Record<PropertyKey, unknown> = {
    isPooledTenancy: true,
    workspaceDormantAfterHours: 168,
  }
  return {
    config: new Proxy(config, {
      get: (target, prop) => (prop in fixed ? fixed[prop] : Reflect.get(target, prop, target)),
    }),
  }
})
vi.mock('@/lib/server/workspaces/resolver', () => ({
  // Idle ones first: the one in use must not wait behind them.
  listServedWorkspaces: async () => ({
    workspaces: ALL.map((key) => ({
      ...makeWorkspaceDescriptor(key),
      lastActiveAt: key === ACTIVE ? new Date() : new Date(0),
    })),
    refused: [],
  }),
  readWorkspaceById: async (key: string) => ({
    kind: 'ok',
    workspace: makeWorkspaceDescriptor(key),
  }),
}))
vi.mock('@/lib/server/workspaces/fleet', () => ({
  withWorkspaceScopeById: (key: string, _origin: string, body: () => Promise<unknown>) => {
    opened.push(key)
    return runWithWorkspaceScope(
      createWorkspaceScope({
        workspace: makeWorkspaceDescriptor(key),
        secrets: makeWorkspaceSecrets(key),
        db: databases.get(key)!.db,
        sql: databases.get(key)!.sql,
        origin: 'test',
      }),
      body
    )
  },
}))
// A visit would open workspaces as well; what one does is in `parked-visits.db.test.ts`.
vi.mock('../parked-visits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../parked-visits')>()),
  visitParkedWorkspace: async () => ({ settled: true }),
}))

import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
} from '@/lib/server/__tests__/workspace-scope'
import {
  createWorkspaceScope,
  getCurrentWorkspace,
  runWithWorkspaceScope,
} from '@/lib/server/workspaces/workspace-context'
import { conversations, principal, workflows } from '@/lib/server/db'
import { JOB_DEFINITIONS, __setJobDefinitionsForTests } from '../definitions'
import { getJobWorkerStatus, startJobWorker, stopJobWorker } from '../worker'

const MAIL = 'start-mail'
const databases = new Map<string, { name: string; sql: postgres.Sql; db: Database }>()
/** Every mail job that ran: the workspace it ran in, the one that queued it, and when. */
const ran: Array<{ in: string; from: unknown; at: number }> = []

const sqlOf = (key: string) => databases.get(key)!.sql

async function queueMail(key: string, runAt: Date): Promise<void> {
  await sqlOf(key)`
    INSERT INTO job_queue (job_id, queue, workspace_key, payload, status, max_attempts, run_at)
    VALUES (${`job_${key}`}, ${MAIL}, ${key}, ${JSON.stringify({ from: key })}::text::jsonb,
            'pending', 3, ${runAt.toISOString()})
  `
}

const mailStatus = async (key: string) =>
  (
    await sqlOf(key)<{ status: string }[]>`
    SELECT status FROM job_queue WHERE queue = ${MAIL}`
  ).map((row) => row.status)

const conversationStatus = async (key: string) =>
  (await sqlOf(key)<{ status: string }[]>`SELECT status FROM conversations`).map((r) => r.status)

async function addConversation(
  key: string,
  values: Partial<typeof conversations.$inferInsert>
): Promise<void> {
  const { db } = databases.get(key)!
  const visitorPrincipalId = createId('principal')
  await db.insert(principal).values({
    id: visitorPrincipalId,
    role: 'user',
    type: 'anonymous',
    displayName: 'Visitor',
    createdAt: new Date(),
  })
  await db.insert(conversations).values({ visitorPrincipalId, channel: 'messenger', ...values })
}

const warnings = async (key: string) =>
  (await sqlOf(key)`SELECT 1 FROM events WHERE type = 'sla.approaching_breach'`).length

beforeAll(async () => {
  await createOwnDatabase(own)
  const admin = postgres(own.shared, { max: 1, onnotice: () => {} })
  try {
    for (const [i, key] of ALL.entries()) {
      const name = `${own.name}_${i}`
      await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${own.name}`)
      const url = new URL(own.url)
      url.pathname = `/${name}`
      const sql = postgres(url.toString(), { max: 4, onnotice: () => {} })
      databases.set(key, { name, sql, db: createDbFromSql(sql) })
    }
  } finally {
    await admin.end({ timeout: 5 })
  }
}, OWN_DATABASE_TIMEOUT_MS)

afterEach(async () => {
  await stopJobWorker()
  vi.useRealTimers()
  __setJobDefinitionsForTests(null)
})

afterAll(async () => {
  delete process.env.QUACKBACK_TENANCY
  const admin = postgres(own.shared, { max: 1, onnotice: () => {} })
  try {
    for (const { name, sql } of databases.values()) {
      await sql.end({ timeout: 5 }).catch(() => {})
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
    }
  } finally {
    await admin.end({ timeout: 5 })
  }
  await dropOwnDatabase(own)
}, OWN_DATABASE_TIMEOUT_MS)

it('runs the work waiting in each idle workspace once, in its own database, across two starts', async () => {
  __setJobDefinitionsForTests([
    ...JOB_DEFINITIONS.filter((d) =>
      ['snooze-sweep', 'sla-breach-sweep', 'workflow-sweep'].includes(d.name)
    ),
    {
      name: MAIL,
      handler: async () => async (job) => {
        ran.push({
          in: getCurrentWorkspace()!.workspaceKey,
          from: (job.payload as { from?: string }).from,
          at: Date.now(),
        })
      },
    },
  ])
  const start = Date.now()
  const soon = new Date(start + 6_000)
  await queueMail(ACTIVE, new Date(start - 1_000))
  await queueMail('ws_overdue', new Date(start - 3_600_000))
  await queueMail('ws_soon', soon)
  await queueMail('ws_later', new Date(start + 24 * 3_600_000))
  await addConversation('ws_snooze', {
    status: 'snoozed',
    snoozedUntil: new Date(start - 10 * 60_000),
  })
  // A reply is due in 50 seconds, which can be before the next five-minute slot.
  await addConversation('ws_deadline', {
    status: 'open',
    slaApplied: {
      policyId: createId('sla_policy'),
      policyName: 'Reply',
      appliedAt: new Date(start - 3_600_000).toISOString(),
      firstResponseDueAt: new Date(start + 50_000).toISOString(),
    } as never,
  })

  const warningAt = start + 2 * 60_000
  await databases
    .get('ws_warning')!
    .db.insert(workflows)
    .values({
      name: 'Early reply warning',
      class: 'background',
      status: 'live',
      triggerType: 'sla.approaching_breach',
      triggerSettings: { breachLeadMinutes: 30 },
    })
  await addConversation('ws_warning', {
    status: 'open',
    slaApplied: {
      policyId: createId('sla_policy'),
      appliedAt: new Date(start).toISOString(),
      firstResponseDueAt: new Date(warningAt + 30 * 60_000).toISOString(),
    },
  })

  await startJobWorker()
  // Started without opening an idle workspace, and with the one in use running.
  expect(opened.filter((key) => key !== ACTIVE)).toEqual([])
  expect(getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)).toEqual([ACTIVE])

  const runsOf = (key: string) => ran.filter((r) => r.in === key)
  await vi.waitFor(
    () => {
      for (const key of [ACTIVE, 'ws_overdue', 'ws_soon']) expect(runsOf(key)).toHaveLength(1)
      expect(new Set(opened)).toEqual(new Set(ALL))
      // The snooze ended while no worker ran, so its workspace is awake.
      expect(getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)).toContain('ws_snooze')
    },
    { timeout: 20_000, interval: 50 }
  )
  expect(runsOf('ws_soon')[0]!.at).toBeGreaterThanOrEqual(soon.getTime() - 50)

  // Sent before the deadline, by the first pass of the loop that woke for it.
  await vi.waitFor(async () => expect(await warnings('ws_deadline')).toBe(1), {
    timeout: 10_000,
    interval: 50,
  })
  expect(Date.now()).toBeLessThan(start + 50_000)
  await vi.waitFor(() =>
    expect(getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)).toContain('ws_warning')
  )
  expect(Date.now()).toBeLessThan(warningAt)
  expect(await warnings('ws_warning')).toBe(0)

  // Its next minute reopens the conversation. Only the clock is moved, a minute on, so the test does not wait for it.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
  await vi.waitFor(async () => expect(await conversationStatus('ws_snooze')).toEqual(['open']), {
    timeout: 10_000,
    interval: 50,
  })

  // Nothing due there, so nothing ran and no loop was started.
  const awake = getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)
  expect(awake).not.toContain('ws_later')
  expect(awake).not.toContain('ws_empty')
  expect(await mailStatus('ws_later')).toEqual(['pending'])

  // A second start asks everyone again and repeats nothing.
  await stopJobWorker()
  vi.useRealTimers()
  opened.length = 0
  await startJobWorker()
  await vi.waitFor(() => expect(new Set(opened)).toEqual(new Set(ALL)), {
    timeout: 20_000,
    interval: 50,
  })
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(ran.map((r) => r.in).sort()).toEqual([ACTIVE, 'ws_overdue', 'ws_soon'].sort())
  expect(ran.every((r) => r.in === r.from)).toBe(true)
  expect(await mailStatus('ws_overdue')).toEqual(['succeeded'])
  expect(await warnings('ws_deadline')).toBe(1)
  expect(await mailStatus('ws_later')).toEqual(['pending'])
}, 90_000)
