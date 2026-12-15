import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fromUuid } from '@quackback/ids'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const migration = readFileSync(
  join(__dirname, '../../drizzle/0369_changelog_notify_on_publish.sql'),
  'utf8'
)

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
        'olderByOneSecond',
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
                  ${status}, now() - ${name === 'edited' ? 86400 : name === 'olderByOneSecond' ? 1 : 0} * interval '1 second',
                  now() + ${name === 'stale' ? 2 : 1} * interval '1 day')`
      }

      await tx.unsafe(migration)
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
        // Clock skew and a superseded job on the same schedule look alike.
        olderByOneSecond: null,
        unrelated: null,
        done: null,
      })

      await tx`UPDATE changelog_entries SET notify_on_publish = false WHERE title = 'normal'`
      // A late job may now look valid. Replaying the migration must never turn
      // an unresolved release into an automatic send or undo a publisher's edit.
      await tx`UPDATE job_queue SET payload = jsonb_set(payload, '{config,notify}', 'true')
        WHERE payload #> '{config,notify}' IS NULL`
      await tx.unsafe(migration)
      const after = await tx`SELECT title, notify_on_publish FROM changelog_entries
        WHERE title IN ('normal', 'noFlag')`
      expect(Object.fromEntries(after.map((r) => [r.title, r.notify_on_publish]))).toEqual({
        normal: false,
        noFlag: null,
      })
    })
  } finally {
    await sql.end()
  }
})
