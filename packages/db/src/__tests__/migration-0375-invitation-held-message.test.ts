import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const migration = readFileSync(
  join(__dirname, '../../drizzle/0375_invitation_held_message.sql'),
  'utf8'
)

it('adds a nullable held message to invitations and keeps it on replay', async () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path TO pg_temp`
      await tx`CREATE TEMP TABLE invitation (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL,
        status text NOT NULL DEFAULT 'pending'
      ) ON COMMIT DROP`
      await tx`INSERT INTO invitation (email) VALUES ('you@example.com')`

      await tx.unsafe(migration)
      expect(await tx`SELECT email, status, held_message FROM invitation`).toEqual([
        { email: 'you@example.com', status: 'pending', held_message: null },
      ])

      await tx`INSERT INTO invitation (email, status, held_message)
        VALUES ('held@example.com', 'held', 'See you there')`
      await tx.unsafe(migration)
      expect(await tx`SELECT email, held_message FROM invitation ORDER BY email`).toEqual([
        { email: 'held@example.com', held_message: 'See you there' },
        { email: 'you@example.com', held_message: null },
      ])
    })
  } finally {
    await sql.end()
  }
})
