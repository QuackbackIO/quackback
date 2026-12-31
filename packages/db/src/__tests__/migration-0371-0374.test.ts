import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fromUuid } from '@quackback/ids'
import postgres from 'postgres'
import { expect, it } from 'vitest'

const statements = [
  '0371_reviewed_imports',
  '0372_changelog_releases',
  '0373_export_checksum',
  '0374_notification_target_id',
].flatMap((name) =>
  readFileSync(join(__dirname, '../../drizzle', name + '.sql'), 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
)

it('upgrades existing rows and preserves new receipts and checksums on replay', async () => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const schema = 'receipts_' + randomUUID().replaceAll('-', '')
  try {
    await sql.begin(async (tx) => {
      await tx`CREATE SCHEMA ${tx(schema)}`
      await tx`SET LOCAL search_path TO ${tx(schema)}`
      await tx`CREATE TABLE import_runs (id uuid PRIMARY KEY)`
      await tx`CREATE TABLE export_runs (id int PRIMARY KEY)`
      const id = randomUUID()
      await tx`INSERT INTO import_runs VALUES (${id})`
      await tx`INSERT INTO export_runs VALUES (1), (2)`
      for (const statement of statements) await tx.unsafe(statement)
      await tx`INSERT INTO import_run_reviews VALUES (${id}, '{}', '[]')`
      await tx`INSERT INTO import_record_links VALUES ('source', 'post', 'target', 'input', 'digest')`
      await tx`INSERT INTO changelog_releases VALUES ('key', 'payload', ${id}, now())`
      await tx`UPDATE export_runs SET sha256 = 'verified' WHERE id = 2`
      for (const statement of statements) await tx.unsafe(statement)

      expect(await tx`SELECT sha256 FROM export_runs ORDER BY id`).toEqual([
        { sha256: null },
        { sha256: 'verified' },
      ])
      expect(await tx`SELECT items FROM import_run_reviews`).toEqual([{ items: [] }])
      await tx`DELETE FROM import_runs`
      expect(await tx`SELECT * FROM import_run_reviews`).toHaveLength(0)
      expect(await tx`SELECT target_id FROM import_record_links`).toEqual([{ target_id: 'target' }])
      expect(await tx`SELECT entry_id FROM changelog_releases`).toEqual([{ entry_id: id }])

      for (const uuid of [
        id,
        '00000000-0000-0000-0000-000000000000',
        'ffffffff-ffff-ffff-ffff-ffffffffffff',
      ]) {
        const label = fromUuid('ticket', uuid)
        const [decoded] = await tx`
          SELECT qb_notification_target_id(${label}, 'ticket')::text AS uuid,
                 qb_notification_target_id(${label}, 'conversation') AS crossed,
                 qb_notification_target_id('ticket_8'||repeat('0',25), 'ticket') AS overflow,
                 qb_notification_target_id('ticket_'||repeat('i',26), 'ticket') AS malformed`
        expect(decoded).toEqual({ uuid, crossed: null, overflow: null, malformed: null })
      }
      await tx`DROP SCHEMA ${tx(schema)} CASCADE`
    })
  } finally {
    await sql.end()
  }
})
