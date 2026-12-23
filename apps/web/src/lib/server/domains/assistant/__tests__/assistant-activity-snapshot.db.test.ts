import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createId } from '@quackback/ids'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  testSql,
  withRealWorkspace,
  workspacePair,
} from '@/lib/server/kv/__tests__/harness'
import {
  clearActivitySnapshot,
  readActivitySnapshot,
  writeActivitySnapshot,
} from '../assistant-activity-snapshot'

const [first, second] = workspacePair()
beforeAll(ensureKvSchema)
afterAll(async () => {
  await cleanupWorkspaces(first, second)
  await closeHarness()
})

function scenario() {
  const chat = createId('conversation')
  const event = {
    kind: 'assistant_activity' as const,
    conversationId: chat,
    status: 'thinking' as const,
    at: '2026-03-01T09:00:00.000Z',
  }
  const old = { requestId: randomUUID(), startedAt: '1772355600000001' }
  const fresh = { requestId: randomUUID(), startedAt: '1772355600000002' }
  return { chat, event, old, fresh }
}

describe('an in-flight answer during reconnect', () => {
  it('keeps the new request even when the frames are identical', () =>
    withRealWorkspace(first, async () => {
      const { chat, event, old, fresh } = scenario()
      await writeActivitySnapshot(chat, event, old)
      await writeActivitySnapshot(chat, event, fresh)
      await clearActivitySnapshot(chat, old.requestId)
      expect(await readActivitySnapshot(chat)).toEqual(event)
      await clearActivitySnapshot(chat, fresh.requestId)
      expect(await readActivitySnapshot(chat)).toBeNull()
    }))

  it('refuses a late write and accepts a refresh from the same request', () =>
    withRealWorkspace(first, async () => {
      const { chat, event, old, fresh } = scenario()
      const next = { ...event, status: 'searching_kb' as const }
      await writeActivitySnapshot(chat, event, fresh)
      await writeActivitySnapshot(chat, next, fresh)
      await writeActivitySnapshot(chat, event, old)
      await clearActivitySnapshot(chat, old.requestId)
      expect(await readActivitySnapshot(chat)).toEqual(next)
      await clearActivitySnapshot(chat, fresh.requestId)
      await clearActivitySnapshot(chat, old.requestId)
      expect(await readActivitySnapshot(chat)).toBeNull()
    }))

  it.each(['write', 'clear'] as const)(
    'checks the new owner after an older %s waits for a lock',
    async (operation) =>
      withRealWorkspace(first, async () => {
        const { chat, event, old, fresh } = scenario()
        const sql = testSql()
        await writeActivitySnapshot(chat, event, old)
        let delayed!: Promise<void>
        await sql.begin(async (tx) => {
          // Hold the replacement open until the older request blocks on it.
          const rows = await tx`UPDATE kv_store SET value = value ||
          jsonb_build_object('requestId', ${fresh.requestId}::text,
                             'startedAt', ${fresh.startedAt}::text)
          WHERE workspace_key=${first} AND value->>'requestId'=${old.requestId}
          RETURNING pg_backend_pid() AS pid`
          expect(rows).toHaveLength(1)
          delayed =
            operation === 'write'
              ? writeActivitySnapshot(chat, { ...event, status: 'searching_kb' }, old)
              : clearActivitySnapshot(chat, old.requestId)
          await expect
            .poll(
              async () => {
                const [row] = await sql`SELECT EXISTS(
            SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
              AND ${rows[0].pid}::int = ANY(pg_blocking_pids(pid))
          ) AS blocked`
                return row.blocked
              },
              { timeout: 3000 }
            )
            .toBe(true)
        })
        await delayed
        expect(await readActivitySnapshot(chat)).toEqual(event)
        await clearActivitySnapshot(chat, fresh.requestId)
        expect(await readActivitySnapshot(chat)).toBeNull()
      })
  )

  it('can replace an expired entry and honour the new owner', () =>
    withRealWorkspace(first, async () => {
      const { chat, event, old, fresh } = scenario()
      await writeActivitySnapshot(chat, event, fresh)
      const rows = await testSql()`UPDATE kv_store SET expires_at=now()-interval '1 second'
      WHERE workspace_key=${first} AND value->>'requestId'=${fresh.requestId} RETURNING key`
      expect(rows).toHaveLength(1)
      expect(await readActivitySnapshot(chat)).toBeNull()
      await writeActivitySnapshot(chat, event, old)
      await clearActivitySnapshot(chat, fresh.requestId)
      expect(await readActivitySnapshot(chat)).toEqual(event)
    }))

  it('keeps the same conversation and request IDs separate across workspaces', async () => {
    const { chat, event, fresh } = scenario()
    const other = { ...event, status: 'reviewing_conversation' as const }
    await withRealWorkspace(first, () => writeActivitySnapshot(chat, event, fresh))
    await withRealWorkspace(second, () => writeActivitySnapshot(chat, other, fresh))
    expect(await withRealWorkspace(first, () => readActivitySnapshot(chat))).toEqual(event)
    await withRealWorkspace(first, () => clearActivitySnapshot(chat, fresh.requestId))
    expect(await withRealWorkspace(second, () => readActivitySnapshot(chat))).toEqual(other)
    expect(await withRealWorkspace(first, () => readActivitySnapshot(chat))).toBeNull()
  })
})
