// Run via Bun in the development checkout. No API or provider is involved.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { inspect } from '../../../../../packages/cli/src/import/inspect'
import { selection } from '../../../../../packages/cli/src/import/prepare'
import { zip } from '../../../../../packages/cli/tests/zip.mjs'
import { counter, formats, random, rows, table, timing } from './generate.mjs'

const {
  values: { start, rounds, report },
} = parseArgs({
  options: {
    start: { type: 'string', default: '1' },
    rounds: { type: 'string', default: '100' },
    report: { type: 'string' },
  },
})
assert.ok(Number.isSafeInteger(+start) && +start > 0 && +start < 1e9)
assert.ok(Number.isSafeInteger(+rounds) && +rounds >= 1 && +rounds <= 10000)
const source = 'feedback:sample'
const map = {
  version: 1,
  source,
  columns: {},
  votes: 'counts_only',
  visibility: 'private',
  targetBoardId: 'board_01h455vb4pex5vsknk084sn02q',
}
const hash = (data) => createHash('sha256').update(data).digest('hex')
const bad = [
  ['title', '', 'missing_title'],
  ['title', 'x'.repeat(201), 'title_too_long'],
  ['content', 'a'.repeat(10001), 'content_too_long'],
  ['source_id', 'n'.repeat(257), 'invalid_source_id'],
  ['created_at', '2025-02-29', 'invalid_date'],
  ['created_at', '2024-02-31', 'invalid_date'],
  ['created_at', '2024-01-01T12:30', 'invalid_date'],
  ['vote_count', -1, 'invalid_votes'],
  ['vote_count', 0.125, 'invalid_votes'],
  ['vote_count', 2147483648, 'invalid_votes'],
  ['author_email', 'someone@', 'invalid_email'],
  ['author_name', 'x'.repeat(201), 'author_too_long'],
  ['source_id', null, 'duplicate_source_id'],
]
// Expected values deliberately come from source fields, never from the reader.
const target = (record) => ({
  id: hash(record.source_id),
  title: record.title,
  content: record.content,
  authorName: record.author_name,
  authorKey: hash(JSON.stringify([source, record.author_email])),
  status: record.status,
  tags: [],
  voteCount: record.vote_count,
  createdAt: new Date(record.created_at).toISOString(),
})
const summary = {
  start: +start,
  rounds: +rounds,
  formats: {},
  checks: 0,
  passed: 0,
  rowsRead: 0,
  validRowsCompared: 0,
  zips: 0,
  invalidByType: {},
  errors: {},
  examples: [],
}
const times = []
const dir = await mkdtemp(join(tmpdir(), 'qb-format-cases-'))
const fingerprint = createHash('sha256')
async function exercise(seed, type, records, index, issue) {
  const { text, filename, from } = table(seed, type, records)
  const zipped = (seed + formats.indexOf(type) + Number(!!issue)) % 2 === 0
  const path = join(dir, zipped ? 'input.zip' : filename)
  const bytes = zipped ? zip({ [filename]: text }) : Buffer.from(text)
  fingerprint.update(hash(bytes))
  await writeFile(path, bytes, { mode: 0o600 })
  counter(summary.formats, type)
  summary.checks++
  if (zipped) summary.zips++
  try {
    const t = performance.now()
    const scan = await inspect(path, { from }, map)
    times.push(performance.now() - t)
    assert.equal(scan.inventory.posts, records.length, 'row count')
    summary.rowsRead += records.length
    if (issue) {
      assert.equal(scan.exit, 1, 'invalid row exit')
      assert.equal(scan.readiness.blocked, 1, 'one blocked row')
      assert.equal(scan.readiness.ready, records.length - 1, 'other rows ready')
      assert.equal(scan.counts[issue], 1, 'issue code')
      assert.equal(scan.errors, 1, 'error count')
      assert.equal(
        scan.issues.find((x) => x.code === issue)?.row,
        index + (['csv', 'tsv', 'pipe', 'semicolon'].includes(type) ? 2 : 1),
        'source line'
      )
      counter(summary.invalidByType, issue)
    } else {
      assert.equal(scan.exit, 0, 'valid input exit')
      assert.equal(scan.readiness.ready, records.length, 'ready count')
      assert.equal(
        scan.inventory.historicalVotes,
        records.reduce((n, row) => n + row.vote_count, 0),
        'vote total'
      )
      const { inputs: staged, batch, batches } = selection(scan, map, { from })
      assert.ok(staged && !batch && !batches, 'small input must fit one plan')
      assert.equal(staged.kind, 'post', 'feedback plan')
      assert.equal(staged.boardId, map.targetBoardId, 'target board')
      assert.equal(staged.visibility, 'private', 'post visibility')
      assert.equal(staged.excluded.voteTotals, 0, 'vote exclusions')
      assert.equal(staged.excluded.authorEmails, records.length, 'email exclusions')
      assert.deepEqual(staged.records, records.map(target), 'normalized records')
      summary.validRowsCompared += records.length
    }
    summary.passed++
  } catch (e) {
    const category =
      e.name === 'AssertionError' ? e.message.split('\n')[0].slice(0, 64) : (e.code ?? e.name)
    counter(summary.errors, category)
    if (summary.examples.length < 20) summary.examples.push({ seed, type, zipped, issue, category })
  }
}
try {
  for (let seed = +start; seed < +start + +rounds; seed++) {
    const r = random(seed)
    const valid = rows(seed, 2 + r.int(48))
    const invalid = structuredClone(valid)
    const index = 1 + r.int(valid.length - 1)
    const [field, value, issue] = bad[seed % bad.length]
    invalid[index][field] = value ?? valid[0].source_id
    for (const type of formats) {
      await exercise(seed, type, valid)
      await exercise(seed, type, invalid, index, issue)
    }
  }
} finally {
  await rm(dir, { force: true, recursive: true })
}
summary.inputSha256 = fingerprint.digest('hex')
summary.inspection = timing(times)
const content = JSON.stringify(summary, null, 2) + '\n'
if (report) await writeFile(report, content, { mode: 0o600, flag: 'wx' })
console.log(content)
if (summary.checks !== summary.passed) process.exitCode = 1
