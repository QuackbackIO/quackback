// Rehearse the additive migrations on workspaces that already contain
// data. The disposable template uses the real journal through 0366. Only
// the parent runner can invoke the migrator on a database it created.
import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const cutoff = '0366_status_legacy_manual_writes'
const history = 'legacy-feedback.csv'
const receipts = ['import_run_reviews', 'import_record_links', 'changelog_releases']

export async function previousSchema(packages, tmp) {
  const source = join(packages, 'db', 'drizzle')
  const path = join(tmp, 'before-receipts')
  const meta = join('meta', '_journal.json')
  const journal = JSON.parse(await readFile(join(source, meta), 'utf8'))
  const end = journal.entries.findIndex((entry) => entry.tag === cutoff) + 1
  assert.ok(
    end && journal.entries.slice(end).some((entry) => entry.tag === '0371_reviewed_imports')
  )
  const earlier = journal.entries.slice(0, end)
  await mkdir(join(path, 'meta'), { recursive: true })
  await writeFile(join(path, meta), JSON.stringify({ ...journal, entries: earlier }))
  for (const { tag } of earlier)
    await copyFile(join(source, tag + '.sql'), join(path, tag + '.sql'))
  return { path, earlier, latest: journal.entries }
}

async function verifySchema(sql, entries, current) {
  const stamps = await sql`select created_at from drizzle.__drizzle_migrations order by created_at`
  assert.deepEqual(
    stamps.map((r) => Number(r.created_at)),
    entries.map((e) => e.when).sort((a, b) => a - b),
    'Unexpected migration history'
  )
  const [{ delivery }] = await sql`select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'changelog_entries'
      and column_name = 'notify_on_publish' and data_type = 'boolean' and is_nullable = 'YES'
  ) as delivery`
  assert.equal(delivery, current, 'Changelog delivery preference')
  const [{ checksum }] = await sql`select exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='export_runs' and column_name='sha256'
      and data_type='text' and is_nullable='YES'
  ) as checksum`
  assert.equal(checksum, current, 'Archive checksum')
  for (const table of receipts) {
    const [{ present }] = await sql`select to_regclass(${'public.' + table}) is not null as present`
    assert.equal(present, current, table)
  }
}

async function snapshot(sql) {
  const result = {}
  for (const key of ['settings', 'principal', 'boards', 'posts', 'kb_articles', 'import_runs']) {
    const [row] = await sql`
      select count(*)::int n,
             md5(string_agg(md5(row_to_json(t)::text), '' order by t.id)) digest
      from ${sql(key)} t`
    result[key] = row
  }
  // Compare every pre-existing field, including the notification timestamp.
  // Check the notification backfill separately for scheduled entries and drafts.
  const [changes] = await sql`
    select count(*)::int n,
           md5(string_agg(md5((to_jsonb(t) - 'notify_on_publish')::text), '' order by t.id)) digest
    from changelog_entries t`
  result.changelog_entries = changes
  return result
}

export async function upgradeWorkspace(name, sql, schema, migrate) {
  await verifySchema(sql, schema.earlier, false)
  if (name === 'docs') {
    await sql`
      insert into import_runs (id, source, file_name, initiated_by_principal_id, status, totals, finished_at)
      select gen_random_uuid(), 'csv', ${history}, id, 'completed', '{"posts": 3}', now()
      from principal order by id limit 1`
  }
  const before = await snapshot(sql)
  assert.ok(before.settings.n && before.principal.n)
  if (name === 'docs') assert.equal(before.import_runs.n, 1)
  // Run the same entry point again to catch a failed restart after upgrading.
  for (let attempt = 0; attempt < 2; attempt++) {
    await migrate()
    await verifySchema(sql, schema.latest, true)
    const [legacy] = await sql`
      select count(*)::int n from changelog_entries
      where notify_on_publish is distinct from
        case when published_at is null and notified_at is null then true else null::boolean end`
    assert.equal(
      legacy.n,
      0,
      'Unknown schedules must stay on hold. Only unscheduled drafts get the default.'
    )
    assert.deepEqual(await snapshot(sql), before, 'Seeded records changed during migration')
  }
  return {
    name,
    from: cutoff,
    to: schema.latest.at(-1).tag,
    starts: 2,
    preserved: Object.fromEntries(Object.entries(before).map(([k, r]) => [k, r.n])),
  }
}

export async function verifyPriorImport(sql) {
  const [entry] = await sql`select status, totals from import_runs where file_name = ${history}`
  assert.deepEqual(entry, { status: 'completed', totals: { posts: 3 } })
}
