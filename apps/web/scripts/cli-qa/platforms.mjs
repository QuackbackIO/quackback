import assert from 'node:assert/strict'
import { cp, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packedFixture } from './packed-fixture.mjs'
import { editor } from './editor.mjs'
import { projectRoots } from './project-roots.mjs'
import { bulk } from './bulk.mjs'
import { guides, posts, inventories } from './source-contracts.mjs'
import { sites } from './sites.mjs'
import { legacy, legacyvalidation, legacypages } from './legacy.mjs'
import { throttle, limits } from './limits.mjs'
import { archives } from './migrations.mjs'
import { importPlan } from './common.mjs'

const root = fileURLToPath(new URL('./fixtures/', import.meta.url))
const offline = { key: null }
const specs = { ...posts, ...guides, ...inventories }

function matches(record, expectations) {
  for (const [key, expected] of Object.entries(expectations ?? {}))
    assert.deepEqual(record[key], expected, key)
}

// A controlled conversion of the two local fixture articles. Confluence
// exports HTML. The production CLI requires a separate conversion to Markdown.
async function converted(w) {
  const path = join(w.dir, 'converted')
  await mkdir(path)
  for (const name of ['Start_407', 'Details_408']) {
    const raw = await readFile(join(root, 'confluence', name + '.html'), 'utf8')
    const parts = raw.match(
      /<h1>([^<]+)<\/h1><p>([^<]+)<a href="([A-Za-z_0-9]+)\.html">([^<]+)<\/a>\.<\/p>/
    )
    assert.ok(parts)
    await w.file(
      'converted/' + name + '.md',
      `# ${parts[1]}\n\n${parts[2]}[${parts[4]}](${parts[3]}.md).\n`
    )
  }
  return path
}

async function verifyStored(w, spec, ids) {
  const { cli, sql } = w
  if (spec.rows) {
    const records =
      await sql`select p.title,p.content,a.display_name,p.vote_count,p.created_at,s.slug,
       (t.post_id is not null) as tagged,a.type,a.user_id
       from posts p join principal a on a.id=p.principal_id join post_statuses s on s.id=p.status_id
       left join post_tag_assignments t on t.post_id=p.id order by p.created_at`
    assert.deepEqual(
      records.map((r) => [
        r.title,
        r.content,
        r.display_name,
        r.vote_count,
        r.created_at.toISOString(),
        r.slug,
        r.tagged,
      ]),
      spec.rows
    )
    assert.ok(records.every((r) => r.type === 'anonymous' && r.user_id === null))
    const listed = (await cli(['posts', 'list', '--all'])).data
    assert.deepEqual(listed.map((row) => row.id).sort(), [...ids].sort())
    for (const id of ids) {
      const { data } = await cli(['posts', 'get', id])
      const row = spec.rows.find(([title]) => title === data.title)
      assert.ok(row)
      assert.equal(data.content, row[1])
      assert.equal(data.voteCount, row[3])
    }
    return
  }
  const drafts = (await cli(['articles', 'list', '--status', 'draft'])).data
  assert.deepEqual(drafts.map((row) => row.id).sort(), [...ids].sort())
  assert.deepEqual((await cli(['articles', 'list', '--status', 'published'])).data, [])
  const expected = [spec.name + ' start', spec.name + ' details']
  const rows = await sql`select title,position,published_at from kb_articles order by position`
  assert.deepEqual(rows.map((r) => r.title).sort(), [...expected].sort())
  assert.deepEqual(
    rows.map((r) => r.position),
    [0, 1]
  )
  if (spec.listed)
    assert.deepEqual(
      rows.map((r) => r.title),
      expected
    )
  for (const id of ids) {
    const { data } = await cli(['articles', 'get', id])
    assert.equal(data.publishedAt, null)
    const other = drafts.find((row) => row.id !== id)
    assert.ok(data.content.includes('/hc/en/articles/') && data.content.includes(other.slug))
    assert.ok(!data.content.includes('.md)'))
  }
}

export async function transfer(w, type, spec, dir, proof, reviewed) {
  const { cli, read, file, boardId, authorId, categoryId, check, sql } = w
  const input = type === 'confluence' ? await converted(w) : dir
  const archive = 'review.zip'
  await packedFixture(input, join(w.dir, archive))
  const flags = ['--from', type]
  const post = !!spec.rows
  const inspect = ['import', 'inspect', input, ...flags]
  const draft = await cli([...inspect, '--write-map', 'template.json'], {
    ...offline,
    code: spec.unmapped ? 1 : 0,
  })
  if (spec.unmapped) assert.equal(draft.meta.planning.status, 'blocked')
  const template = await read('template.json')
  matches(template.columns, spec.headers)
  const overrides = post
    ? {
        targetBoardId: boardId,
        visibility: 'private',
        statuses: spec.statuses ?? {},
        boards: Object.fromEntries((spec.boards ?? []).map((name) => [name, boardId])),
        columns: { ...template.columns, ...spec.columns },
        votes: spec.rows.some((row) => row[3]) ? 'counts_only' : 'none',
      }
    : { authorId, targetCategoryId: categoryId }
  await file('map.json', reviewed ?? { ...template, source: type + ':contract', ...overrides })
  if (spec.related) {
    const blocked = await cli([...inspect, '--map', 'map.json'], offline)
    assert.equal(blocked.meta.planning.status, 'needs_review')
    flags.push('--posts-only')
  }
  const ready = await cli(['import', 'inspect', input, ...flags, '--map', 'map.json'], offline)
  assert.equal(ready.meta.planning.status, 'ready', ready.meta.planning.message)
  assert.equal(ready.data.inventory[post ? 'posts' : 'articles'], 2)
  const plan = (input, out) => [...importPlan(input, 'map.json', out), ...flags]
  let ids
  await check('Server review, apply, status and verify with a private report', async () => {
    const { data } = await cli(plan(input, 'approved.json'))
    assert.equal(data.kind, post ? 'post' : 'article')
    assert.equal(data.destination.visibility, post ? 'private' : 'draft')
    assert.deepEqual(data.totals, { rows: 2, create: 2, unchanged: 0 })
    if (post) {
      assert.equal(
        data.historicalVotes,
        spec.rows.reduce((sum, row) => sum + row[3], 0)
      )
      assert.equal(data.excluded.authorEmails, spec.emails ?? 0)
      assert.equal(data.excluded.relatedRecords, spec.related ?? 0)
    }
    const { data: applied } = await cli(['import', 'apply', 'approved.json', '--yes'])
    assert.equal(applied.runId, data.planId)
    assert.equal((await cli(['import', 'status', data.planId])).data.status, 'completed')
    const result = await cli(['import', 'verify', data.planId, '--report', 'verified.json'])
    assert.equal(result.meta.matched, 2)
    assert.deepEqual((await read('verified.json')).data, result.data)
    ids = result.data.records.map((r) => r.targetId)
    assert.equal(new Set(ids).size, 2)
    proof.verified = 2
  })
  if (!ids) return
  await check(
    'Reapplying the receipt and replanning from ZIP preserve both target IDs',
    async () => {
      assert.equal(
        (await cli(['import', 'apply', 'approved.json', '--yes'])).data.status,
        'completed'
      )
      const { data } = await cli(plan(archive, 'same.json'))
      assert.deepEqual(data.totals, { rows: 2, create: 0, unchanged: 2 })
      await cli(['import', 'apply', 'same.json', '--yes'])
      const rows = (await cli(['import', 'verify', data.planId])).data.records
      assert.ok(rows.every((r) => r.action === 'unchanged' && r.match === 'matched'))
      assert.deepEqual(
        rows.map((r) => r.targetId),
        ids
      )
      assert.equal((await sql`select count(*)::int n from import_record_links`)[0].n, 2)
      proof.unchanged = 2
    }
  )
  if (['mintlify', 'docusaurus', 'fern', 'readme', 'gitbook', 'mkdocs'].includes(type))
    await check(
      'Replaying a nested project excludes repository notes and preserves both IDs',
      async () => {
        const repo = join(w.dir, 'repository')
        await cp(input, join(repo, 'manual'), { recursive: true })
        await file('repository/staff.md', '# Staff notes\n\nEXCLUDED_BODY\n')
        await mkdir(join(repo, '.github', 'workflows'), { recursive: true })
        await file('repository/.github/workflows/docs.yml', 'name: Example\n')
        await packedFixture(repo, join(w.dir, 'nested.zip'))
        const result = await cli(['import', 'inspect', 'nested.zip'], offline)
        assert.equal(result.data.source.type, type)
        assert.equal(result.data.inventory.excludedPages, 1)
        assert.equal(result.data.inventory.articles, 2)
        const { data } = await cli(plan('nested.zip', 'nested.json'))
        assert.deepEqual(data.totals, { rows: 2, create: 0, unchanged: 2 })
        await cli(['import', 'apply', 'nested.json', '--yes'])
        const replay = await cli(['import', 'verify', data.planId])
        assert.equal(replay.meta.matched, 2)
        assert.deepEqual(
          replay.data.records.map((r) => r.targetId),
          ids
        )
        proof.nested = { excluded: 1, unchanged: 2 }
      }
    )
  await check(
    post
      ? 'Stored text, author, status, date, votes and tags match the source'
      : 'Stored titles, order, draft state and both rewritten links match',
    async () => {
      await verifyStored(w, spec, ids)
      proof.reconciled = 2
    }
  )
  return { ids, sourceSha256: draft.data.source.sha256 }
}

async function exercise(w, type) {
  const { cli, check, sql, file } = w
  const dir = join(root, type)
  const spec = specs[type]
  const inventory = Object.hasOwn(inventories, type)
  const proof = { type, kind: inventory ? 'inventory' : spec.rows ? 'posts' : 'drafts' }
  const inspect = ['import', 'inspect', dir, '--from', type]
  const code = spec.unmapped ? 1 : 0
  const local = { ...offline, code }
  await check('Raw files and compressed ZIP agree on fields, counts and readiness', async () => {
    const { data, meta } = await cli(inspect, local)
    assert.equal(data.source.type, type)
    assert.ok(meta.offline && !meta.uploaded)
    matches(data.inventory, inventory ? spec : spec.inventory)
    if (spec.issue) assert.ok(data.issueCounts[spec.issue])
    if (spec.listed) assert.equal(data.inventory.listedPages, 2)
    if (type === 'uservoice') assert.equal(data.coverage.uniqueIdeaUserPairs, 3)
    if (type === 'people') assert.equal(data.coverage.uniqueMemberships, 3)
    if (type === 'confluence') {
      assert.equal(data.issueCounts.html_conversion, 3)
      assert.equal(meta.planning.status, 'needs_review')
      proof.conversion = 'HTML inspected, then a separate fixture conversion to Markdown'
    }
    if (inventory) assert.equal(meta.planning.status, 'inventory_only')
    const archive = 'raw.zip'
    await packedFixture(dir, join(w.dir, archive))
    const zipped = await cli(['import', 'inspect', archive, '--from', type], local)
    for (const field of ['source', 'mappings', 'inventory', 'readiness', 'issueCounts'])
      assert.deepEqual(zipped.data[field], data[field])
    assert.equal(zipped.data.coverage.archive, true)
    Object.assign(proof, {
      sourceSha256: data.source.sha256,
      inventory: data.inventory,
      issues: data.issueCounts,
      unmappedStatus: meta.planning.status,
    })
  })
  if (!['intercom', 'zendesk', 'helpscout', 'crisp'].includes(type))
    await check('Auto detection identifies the format or its generic reader', async () => {
      const detected = await cli(['import', 'inspect', dir], local)
      assert.equal(detected.data.source.type, spec.auto ?? type)
      proof.auto = detected.data.source.type
    })
  if (inventory || type === 'confluence') {
    await check('Raw selection cannot stage a transfer or create records', async () => {
      if (inventory) await cli([...inspect, '--write-map', 'refused.json'], { ...offline, code: 2 })
      await file('test.json', {
        version: 1,
        source: type + ':inventory',
        columns: {},
        authorId: w.authorId,
        targetCategoryId: w.categoryId,
      })
      const fail = await cli([...importPlan(dir, 'test.json', 'never.json'), '--from', type], {
        ...offline,
        code: 1,
      })
      assert.equal(fail.error.code, 'unsupported_selection')
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
      proof.refused = true
    })
  }
  if (!inventory) await transfer(w, type, spec, dir, proof)
  return proof
}

async function catalog({ cli, check }) {
  const { data } = await cli(['import', 'sources'], offline)
  const ids = (kind) =>
    data
      .filter((x) => x.support === kind)
      .map((x) => x.id)
      .sort()
  const guides = ids('guide')
  await check('Catalogue matches the executable platform matrix', async () => {
    assert.deepEqual(ids('inspect'), [...Object.keys(specs), 'quackback'].sort())
    assert.deepEqual(ids('container'), ['zip'])
    assert.deepEqual(ids('plan'), ['website'])
    assert.deepEqual(
      data
        .filter((s) => s.website)
        .map((s) => s.id)
        .sort(),
      ['docusaurus', 'mintlify', 'website']
    )
    assert.equal(guides.length, 63)
  })
  for (const name of guides)
    await check(name + ' offers instructions and declines local inspection', async () => {
      const result = await cli(['guide', 'import', name], offline)
      assert.equal(result.data.support, 'guide')
      assert.equal(result.data.transfer, null)
      assert.ok(result.data.check && result.data.request)
      const fail = await cli(['import', 'inspect', join(root, 'csv'), '--from', name], {
        ...offline,
        code: 2,
      })
      assert.equal(fail.error.code, 'invalid_usage')
    })
  return { guides }
}

export const platforms = {
  ...Object.fromEntries(
    Object.keys(specs).map((type) => [
      'source' + type.replaceAll('-', ''),
      (w) => exercise(w, type),
    ])
  ),
  ...sites,
  ...bulk,
  editor,
  ...projectRoots,
  archives,
  legacy,
  legacyvalidation,
  legacypages,
  limits,
  throttle,
  catalog,
}

// Keep the reviewed map and source namespace. The same records should match
// despite reordered columns, different quoting, delimiters and a byte order mark.
export function spreadsheets(directory) {
  return Object.fromEntries(
    Object.entries(posts)
      .filter(([type]) => type !== 'json')
      .map(([type, spec]) => [
        'sourcesheet' + type.replaceAll('-', ''),
        async (w) => {
          const { cli, check, sql } = w
          const checked = JSON.parse(await readFile(join(directory, 'checked.json'), 'utf8'))
          const proof = {
            type,
            libreOffice: checked.libreOffice,
            cells: checked.inputs[type].cells,
            exports: {},
          }
          const original = await transfer(w, type, spec, join(root, type), proof)
          if (!original) return proof
          proof.sourceSha256 = original.sourceSha256
          assert.equal(proof.sourceSha256, checked.inputs[type].sha256)
          const flags = spec.related ? ['--posts-only'] : []
          for (const [ext, name] of [
            ['xlsx', 'semicolon'],
            ['ods', 'tab'],
          ]) {
            await check(
              'Reuse the map and both IDs after ' +
                ext.toUpperCase() +
                ' to ' +
                name +
                '-delimited CSV',
              async () => {
                const file = join(directory, ext, type)
                const scan = await cli(
                  ['import', 'inspect', file, '--map', 'map.json', ...flags],
                  offline
                )
                assert.equal(scan.data.source.type, type)
                assert.equal(scan.data.source.sha256, checked.exports[ext][type])
                assert.notEqual(scan.data.source.sha256, original.sourceSha256)
                assert.equal(scan.meta.planning.status, 'ready')
                assert.equal(scan.data.inventory.posts, 2)
                matches(scan.data.inventory, spec.inventory)
                const receipt = ext + '.json'
                const { data } = await cli([...importPlan(file, 'map.json', receipt), ...flags])
                assert.deepEqual(data.totals, { rows: 2, create: 0, unchanged: 2 })
                assert.equal(
                  data.historicalVotes,
                  spec.rows.reduce((n, row) => n + row[3], 0)
                )
                assert.equal(data.excluded.relatedRecords, spec.related ?? 0)
                const applied = await cli(['import', 'apply', receipt, '--yes'])
                const replay = await cli(['import', 'verify', applied.data.runId])
                assert.equal(replay.meta.matched, 2)
                assert.ok(replay.data.records.every((r) => r.action === 'unchanged'))
                assert.deepEqual(
                  replay.data.records.map((r) => r.targetId),
                  original.ids
                )
                proof.exports[ext] = { sha256: scan.data.source.sha256, unchanged: 2 }
              }
            )
          }
          await check(
            'Recheck the two stored posts and receipt links after both spreadsheet exports',
            async () => {
              assert.equal((await sql`select count(*)::int n from import_record_links`)[0].n, 2)
              await verifyStored(w, spec, original.ids)
              proof.checkedAfter = 2
            }
          )
          return proof
        },
      ])
  )
}
