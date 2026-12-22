// Guide-only trackers. Exercise the generic readers with two reviewed mappings
// and check that an unreviewed selection cannot plan a transfer.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importPlan } from './common.mjs'
import { transfer } from './platforms.mjs'

const root = fileURLToPath(new URL('./recipes/', import.meta.url))
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const linear = {
  unmapped: true,
  rows: [
    [
      'Sort by size, then date',
      'Keep the original order.\nPreserve "ties".',
      'Rory',
      0,
      '2024-02-29T01:02:03.000Z',
      'planned',
      true,
    ],
    ['Search across teams', 'Find a café 🦆', 'Ren', 0, '2024-03-01T00:00:00.000Z', 'open', false],
  ],
}
const github = {
  rows: [
    [
      'Keyboard navigation',
      'Press ⏎ to submit',
      'sam',
      0,
      '2024-03-01T00:00:00.000Z',
      'open',
      false,
    ],
    [
      'Remember filters',
      'Save the date range.\nReuse each Monday.',
      'sam',
      0,
      '2024-03-04T00:00:00.000Z',
      'open',
      false,
    ],
  ],
}

async function tracker(w, name, type, spec) {
  const { cli, check, sql, file } = w
  const csv = type === 'csv'
  const provider = csv ? 'linear' : 'github-issues'
  const input = name + '.' + type
  const dir = join(w.dir, 'selection')
  const source = await readFile(join(root, input), 'utf8')
  const template = await readFile(join(root, name + '.map.json'), 'utf8')
  const proof = { provider, type, inputSha256: digest(source), templateSha256: digest(template) }
  const map = JSON.parse(template)
  assert.equal(map.source, type + ':replace-me')
  assert.equal(map.targetBoardId, null)
  const reviewed = { ...map, source: type + ':' + name + '-demo', targetBoardId: w.boardId }
  await mkdir(dir)
  await file('selection/' + input, source)
  await file('reviewed.json', reviewed)
  const flags = ['--from', type, '--map', 'reviewed.json']
  await check(
    'The tracker remains guide-only and the generic reader requires attribution',
    async () => {
      const raw = await cli(['import', 'inspect', dir, '--from', provider], { key: null, code: 2 })
      assert.equal(raw.error.code, 'invalid_usage')
      const columns = { ...map.columns, [csv ? 'Creator' : 'authorName']: 'ignore' }
      await file('missing.json', { ...reviewed, columns })
      const missing = await cli(
        ['import', 'inspect', dir, '--from', type, '--map', 'missing.json'],
        { key: null, code: 1 }
      )
      assert.equal(missing.data.issueCounts.missing_author, 2)
      assert.equal(missing.meta.planning.status, 'blocked')
      proof.missingAuthor = 2
    }
  )
  await check(
    csv
      ? 'An archived timestamp still blocks an ignored column'
      : 'Nested author records require an explicit conversion',
    async () => {
      const rejected = csv ? 'archived.csv' : join(root, 'github.raw.json')
      if (csv) {
        await file(
          rejected,
          source.replace('2024-03-01T10:00:00Z,,,,', '2024-03-01T10:00:00Z,,,,2024-04-01T00:00:00Z')
        )
      }
      const scan = await cli(['import', 'inspect', rejected, ...flags], {
        key: null,
        code: csv ? 0 : 1,
      })
      assert.equal(scan.meta.planning.status, csv ? 'needs_review' : 'blocked')
      assert.equal(scan.data.issueCounts[csv ? 'restricted_record' : 'malformed_row'], csv ? 1 : 4)
      const stopped = await cli(
        [...importPlan(rejected, 'reviewed.json', 'never.json'), '--from', type],
        { key: null, code: 1 }
      )
      assert.equal(stopped.error.code, csv ? 'unsupported_selection' : 'validation_failed')
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
      proof.stopped = stopped.error.code
    }
  )
  await transfer(w, type, spec, dir, proof, reviewed)
  return proof
}

export const recipes = {
  sourcelinear: (w) => tracker(w, 'linear', 'csv', linear),
  sourcegithub: (w) => tracker(w, 'github', 'json', github),
}
