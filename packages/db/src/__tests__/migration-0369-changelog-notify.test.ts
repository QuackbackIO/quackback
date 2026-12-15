import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fromUuid } from '@quackback/ids'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const migration = readFileSync(
  join(__dirname, '../../drizzle/0369_changelog_notify_on_publish.sql'),
  'utf8'
).split('--> statement-breakpoint')

it('recovers only explicit choices from matching active schedules, once', async () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path TO pg_temp`
      await tx`CREATE TEMP TABLE changelog_entries (
        id uuid PRIMARY KEY, title text, updated_at timestamptz DEFAULT now(),
        published_at timestamptz, notified_at timestamptz
      ) ON COMMIT DROP`
      await tx`CREATE TEMP TABLE job_queue (
        queue text DEFAULT 'events', dedupe_key text, status text DEFAULT 'pending',
        payload jsonb, run_at timestamptz, created_at timestamptz DEFAULT now()
      ) ON COMMIT DROP`

      for (const name of [
        'draft',
        'quiet',
        'normal',
        'running',
        'failed',
        'missing',
        'noFlag',
        'invalid',
        'stale',
        'edited',
        'unrelated',
        'done',
      ]) {
        const id = randomUUID()
        const entry = fromUuid('changelog', id)
        await tx`INSERT INTO changelog_entries (id, title, published_at, notified_at)
          VALUES (${id}, ${name}, ${name === 'draft' ? null : tx`now() + interval '1 day'`},
                  ${name === 'done' ? tx`now()` : null})`
        if (name === 'draft' || name === 'missing') continue
        const config = {
          changelogId: name === 'unrelated' ? fromUuid('changelog', randomUUID()) : entry,
          ...(name !== 'noFlag' && { notify: name === 'invalid' ? 'true' : name !== 'quiet' }),
        }
        const status = name === 'running' || name === 'failed' ? name : 'pending'
        await tx`INSERT INTO job_queue (dedupe_key, payload, status, created_at, run_at)
          VALUES (${`changelog-publish--${entry}`},
                  ${tx.json({ hookType: '__changelog_publish__', config })},
                  ${status}, now() - ${name === 'edited' ? 1 : 0} * interval '1 day',
                  now() + ${name === 'stale' ? 2 : 1} * interval '1 day')`
      }

      const migrate = async () => {
        for (const statement of migration) await tx.unsafe(statement)
      }
      await migrate()
      const rows = await tx`SELECT title, notify_on_publish FROM changelog_entries`
      expect(Object.fromEntries(rows.map((r) => [r.title, r.notify_on_publish]))).toEqual({
        draft: true,
        quiet: false,
        normal: true,
        running: true,
        failed: null,
        missing: null,
        noFlag: null,
        invalid: null,
        stale: null,
        edited: null,
        unrelated: null,
        done: null,
      })

      await tx`UPDATE changelog_entries SET notify_on_publish = false WHERE title = 'normal'`
      await migrate()
      const [edited] =
        await tx`SELECT notify_on_publish FROM changelog_entries WHERE title = 'normal'`
      expect(edited.notify_on_publish).toBe(false)
    })
  } finally {
    await sql.end()
  }
})
