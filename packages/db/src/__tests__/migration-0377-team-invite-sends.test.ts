import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const migration = readFileSync(join(__dirname, '../../drizzle/0377_team_invite_sends.sql'), 'utf8')

it('creates the team invitation send log, backfills the last day and keeps its rows on replay', async () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path TO pg_temp`
      await tx`CREATE TEMP TABLE invitation (
        id uuid PRIMARY KEY, kind text NOT NULL, last_sent_at timestamptz
      ) ON COMMIT DROP`
      const sentToday = '0b5d6c1e-3f52-4a59-9d0f-6d3a52f6b1b1'
      await tx`INSERT INTO invitation (id, kind, last_sent_at) VALUES
        (${sentToday}, 'team', now() - interval '1 hour'),
        (gen_random_uuid(), 'team', now() - interval '25 hours'),
        (gen_random_uuid(), 'team', NULL),
        (gen_random_uuid(), 'portal', now() - interval '1 hour')`
      // Stand in for the real table for the length of this transaction.
      await tx.unsafe(migration.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE'))

      // Only the team invitation sent in the last day keeps its place.
      expect(await tx`SELECT invitation_id FROM team_invite_sends`).toEqual([
        { invitation_id: sentToday },
      ])

      const invitation = '0b5d6c1e-3f52-4a59-9d0f-6d3a52f6b1a1'
      await tx`INSERT INTO team_invite_sends (invitation_id, sent_at) VALUES
        (${invitation}, '2026-01-01T10:00:00Z'), (${invitation}, '2026-01-01T11:00:00Z')`
      // One invitation may be sent many times, but not twice in one instant.
      await expect(
        tx.savepoint(
          (sp) => sp`INSERT INTO team_invite_sends (invitation_id, sent_at)
            VALUES (${invitation}, '2026-01-01T10:00:00Z')`
        )
      ).rejects.toMatchObject({ code: '23505' })

      await tx.unsafe(migration)
      expect(await tx`SELECT count(*)::int AS sends FROM team_invite_sends`).toEqual([{ sends: 3 }])
      expect(
        await tx`SELECT indexname FROM pg_indexes WHERE tablename = 'team_invite_sends' AND schemaname LIKE 'pg_temp%'
          ORDER BY indexname`
      ).toEqual([
        { indexname: 'team_invite_sends_pk' },
        { indexname: 'team_invite_sends_sent_at_idx' },
      ])
    })
  } finally {
    await sql.end()
  }
})
