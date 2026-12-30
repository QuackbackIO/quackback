import {
  conversationMessages,
  conversations,
  assistantInvolvements,
  eq,
  principal,
  sql,
} from '@/lib/server/db'
import { publishConversationOnlyEventAsync } from '@/lib/server/realtime/conversation-channels'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { mayPreview } from '../assistant.turn-state'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createId } from '@quackback/ids'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  testDb,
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
  const old = { team: [], handoffs: 0, requestId: randomUUID(), startedAt: '1772355600000001' }
  const fresh = { team: [], handoffs: 0, requestId: randomUUID(), startedAt: '1772355600000002' }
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

async function withOpenChat(
  run: (
    fixture: ReturnType<typeof scenario> & {
      send: (internal: boolean, broadcast?: boolean) => Promise<void>
    }
  ) => Promise<void>
) {
  await withRealWorkspace(first, async () => {
    const db = testDb()
    const data = scenario()
    const [who] = await db
      .insert(principal)
      .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
      .returning()
    const p = who!.id
    const chat = data.chat
    try {
      await db
        .insert(conversations)
        .values({ id: chat, visitorPrincipalId: p, channel: 'messenger', status: 'open' })
      const send = async (internal: boolean, broadcast = false) => {
        await db.insert(conversationMessages).values({
          conversationId: chat,
          principalId: p,
          senderType: 'agent',
          content: 'Reply',
          isInternal: internal,
          ...(broadcast ? { metadata: { statusIncidentLinkId: 'unrelated' } } : {}),
        })
      }
      await run({ ...data, send })
    } finally {
      await db.delete(assistantInvolvements).where(eq(assistantInvolvements.conversationId, chat))
      await db.delete(conversationMessages).where(eq(conversationMessages.conversationId, chat))
      await db.delete(conversations).where(eq(conversations.id, chat))
      await db.delete(principal).where(eq(principal.id, p))
    }
  })
}

describe('activity during a takeover', () => {
  it.each(['reply', 'handoff'] as const)('does not replay a stale status after a %s', (kind) =>
    withOpenChat(async ({ chat, event, old, send }) => {
      await writeActivitySnapshot(chat, event, old)
      await send(true)
      await send(false, true)
      expect(await readActivitySnapshot(chat)).toEqual(event)
      if (kind === 'reply') await send(false)
      else
        await testDb().insert(assistantInvolvements).values({
          conversationId: chat,
          triggeredBy: 'first_touch',
          status: 'handed_off',
          handoffReason: 'explicit_request',
          endedAt: new Date(),
        })
      const retraction = {
        kind: 'assistant_delta' as const,
        conversationId: chat,
        text: '',
        at: event.at,
      }
      expect(
        await publishConversationOnlyEventAsync(chat, retraction, mayPreview(chat, null, old))
      ).toBe(false)
      // The older writer catches up after the takeover.
      await writeActivitySnapshot(chat, event, old)
      expect(await readActivitySnapshot(chat)).toBeNull()
    })
  )

  it.each(['reply', 'unrelated change'])('checks again after waiting behind a %s', (change) =>
    withOpenChat(async ({ chat, event, old }) => {
      const db = testDb()
      let publishing!: ReturnType<typeof publishConversationOnlyEventAsync>
      await db.transaction(async (tx) => {
        const [locked] = await tx
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, chat))
          .returning({
            pid: sql<number>`pg_backend_pid()`,
            person: conversations.visitorPrincipalId,
          })
        publishing = publishConversationOnlyEventAsync(chat, event, mayPreview(chat, null, old))
        await expect
          .poll(
            async () => {
              const rows = await testSql()`SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND ${locked.pid}::int = ANY(pg_blocking_pids(pid))`
              return rows.length
            },
            { timeout: 3000 }
          )
          .toBeGreaterThan(0)
        if (change === 'reply') {
          await tx.insert(conversationMessages).values({
            conversationId: chat,
            principalId: locked.person,
            senderType: 'agent',
            content: 'I can help',
          })
        }
      })
      expect(await publishing).toBe(change === 'unrelated change')
    })
  )

  it('does not commit a preview after a reply that overtook its check', () =>
    withOpenChat(async ({ chat, event, old }) => {
      // Stop inside the guarded NOTIFY after PostgreSQL has taken its snapshot.
      const db = testDb()
      const gate = sql`pg_advisory_xact_lock(hashtextextended(${chat}::text, 0))`
      const allowed = mayPreview(chat, null, old)
      let publishing!: ReturnType<typeof publishConversationOnlyEventAsync>
      const overtake = await db.transaction(async (tx) => {
        const [{ pid }] = getExecuteRows<{ pid: number }>(
          await tx.execute(sql`select pg_backend_pid() as pid, ${gate}`)
        )
        publishing = publishConversationOnlyEventAsync(
          chat,
          event,
          sql`(${allowed}) and exists(select 1 from ${gate})`
        )
        await expect
          .poll(
            async () => {
              const rows = await testSql()`SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))`
              return rows.length
            },
            { timeout: 3000 }
          )
          .toBeGreaterThan(0)
        // A teammate saving under the usual conversation lock must either
        // follow the preview or make it ineligible.
        const [row] = await tx
          .select()
          .from(conversations)
          .where(eq(conversations.id, chat))
          .for('no key update', { skipLocked: true })
        if (!row) return false
        await tx.insert(conversationMessages).values({
          conversationId: chat,
          principalId: row.visitorPrincipalId,
          senderType: 'agent',
          content: 'I can help',
        })
        return true
      })
      const sent = await publishing
      expect({ overtake, sent }).not.toEqual({ overtake: true, sent: true })
      expect(sent).toBe(!overtake)
    }))
})
