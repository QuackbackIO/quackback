import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers.mjs'
import { zip } from './zip.mjs'

async function inspect(t, input, fileName = 'ideas.csv') {
  const { file, cli } = await sandbox(t)
  await file(fileName, input)
  return cli(['import', 'inspect', fileName, '--from', 'csv'], { code: 1 })
}

test('a one-column CSV identifies the missing fields just like TSV', async (t) => {
  const content = 'title\nCalendar sync\n'
  const csv = await inspect(t, content)
  const tsv = await inspect(t, content, 'ideas.tsv')
  assert.equal(csv.error.code, 'validation_failed')
  assert.deepEqual(csv.data.issueCounts, { missing_author: 1, missing_source_ids: 1 })
  assert.deepEqual(csv.data.issueCounts, tsv.data.issueCounts)
  assert.deepEqual(csv.data.readiness, tsv.data.readiness)
  assert.equal(csv.data.readiness.blocked, 1)
  assert.equal(csv.meta.uploaded, false)
})

test('quoted commas, escaped quotes and newlines remain in the same record', async (t) => {
  const r = await inspect(
    t,
    '\uFEFF"title"\r\n"Sort by name, then date"\r\n"Use ""now""\r\nhere"\r\n'
  )
  assert.equal(r.data.inventory.posts, 2)
  assert.equal(r.data.readiness.blocked, 2)
  assert.deepEqual(r.data.issueCounts, { missing_author: 2, missing_source_ids: 2 })
})

test('a header alone is an empty table', async (t) => {
  const r = await inspect(t, 'title\r\n')
  assert.equal(r.error.code, 'validation_failed')
  assert.equal(r.data.issueCounts.empty_table, 1)
})

test('one-column legacy entities still use the manifest and inventory checks', async (t) => {
  const { file, cli } = await sandbox(t)
  const files = { 'conversations.jsonl': '', 'posts.csv': 'title\n"First, idea"\n' }
  const entities = { posts: 1, conversations: 0 }
  for (const key of [
    'boards',
    'statuses',
    'tags',
    'post_comments',
    'post_votes',
    'users',
    'companies',
    'changelog_entries',
    'changelog_entry_translations',
    'kb_articles',
  ]) {
    const name = key
      .replace(/^changelog_entries$/, 'changelog')
      .replace(/^changelog_entry_translations$/, 'changelog_translations')
    files[name + '.csv'] = 'id\n'
    entities[key] = 0
  }
  files['manifest.json'] = JSON.stringify({ generator: 'quackback', format_version: 1, entities })
  await file('source.zip', zip(files))
  const r = await cli(['import', 'inspect', 'source.zip', '--from', 'quackback'])
  assert.equal(r.data.inventory.posts, 1)
  assert.equal(r.data.readiness.ready, 12)
  assert.equal(r.data.coverage.restore, 'inventory only')
  assert.equal(r.meta.uploaded, false)
})

test('unterminated quotes in a header still fail CSV parsing', async (t) => {
  const r = await inspect(t, '"title\nbroken')
  assert.equal(r.error.code, 'invalid_csv')
})

test('unterminated quotes in a record still block that record', async (t) => {
  const r = await inspect(t, 'title\n"broken\n')
  assert.equal(r.data.issueCounts.malformed_row, 1)
  assert.equal(r.data.readiness.blocked, 1)
})

test('extra unquoted fields are counted as malformed rows', async (t) => {
  const r = await inspect(t, 'title\nOne,Two\n')
  assert.equal(r.data.issueCounts.malformed_row, 1)
  assert.equal(r.data.readiness.blocked, 1)
})

test('a delimiter can still be detected on a complete feedback table', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('ideas.csv', 'title;source_id;author_name\n"Fast, simple";a;Sam\n')
  const result = await cli(['import', 'inspect', 'ideas.csv', '--from', 'csv'])
  assert.equal(result.data.readiness.ready, 1)
  assert.equal(result.data.inventory.posts, 1)
  assert.deepEqual(result.data.issueCounts, {})
})
