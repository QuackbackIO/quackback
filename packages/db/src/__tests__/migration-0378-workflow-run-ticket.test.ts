import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const migration = readFileSync(
  join(__dirname, '../../drizzle/0378_workflow_run_ticket.sql'),
  'utf8'
)

it('links runs to tickets without touching existing rows, for old and new servers', async () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path TO pg_temp`
      await tx`CREATE TEMP TABLE tickets (id uuid PRIMARY KEY) ON COMMIT DROP`
      await tx`CREATE TEMP TABLE workflow_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid
      ) ON COMMIT DROP`
      await tx`INSERT INTO workflow_runs (conversation_id)
        SELECT gen_random_uuid() FROM generate_series(1, 500)`
      const file = async () =>
        (await tx`SELECT pg_relation_filenode('workflow_runs')::text AS node`)[0]!.node
      const before = await file()

      await tx.unsafe(migration)
      // Replaying it changes nothing.
      await tx.unsafe(migration)

      expect(await file()).toBe(before)
      expect(
        await tx`SELECT count(*)::int AS runs, count(ticket_id)::int AS linked FROM workflow_runs`
      ).toEqual([{ runs: 500, linked: 0 }])
      expect(
        await tx`SELECT convalidated, confdeltype::text AS rule FROM pg_constraint
          WHERE conrelid = 'workflow_runs'::regclass AND contype = 'f'`
      ).toEqual([{ convalidated: true, rule: 'c' }])

      // An older server does not know the column.
      await tx`INSERT INTO workflow_runs (conversation_id) VALUES (gen_random_uuid())`
      const ticket = '0b5d6c1e-3f52-4a59-9d0f-6d3a52f6b1a1'
      await tx`INSERT INTO tickets VALUES (${ticket})`
      await tx`INSERT INTO workflow_runs (ticket_id) VALUES (${ticket})`
      await expect(
        tx.savepoint((sp) => sp`INSERT INTO workflow_runs (ticket_id) VALUES (gen_random_uuid())`)
      ).rejects.toMatchObject({ code: '23503' })
      await tx`DELETE FROM tickets`
      expect(await tx`SELECT count(*)::int AS runs FROM workflow_runs`).toEqual([{ runs: 501 }])
    })
  } finally {
    await sql.end()
  }
})
