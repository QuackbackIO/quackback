import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { unique, importPlan, uuid } from './common.mjs'

export async function bulk({ cli, check, boardId, read, file, sql }) {
  const requests = (length) =>
    Array.from({ length }, (_, i) => {
      // Two new posts by the same author in batch two, and a third in batch three.
      const author = [502, 1001].includes(i) ? 501 : i
      return [
        i,
        'Request ' + i,
        'Company ' + i,
        'Person ' + author,
        'person-' + author + '@example.test',
        i % 4,
        '2024-03-01T00:00:00Z',
      ].join(',')
    })
  const rows = requests(501)
  const header = 'source_id,title,content,author_name,author_email,vote_count,created_at'
  await file('requests.csv', [header, ...rows].join('\n'))
  const inspect = ['import', 'inspect', 'requests.csv']
  await cli([...inspect, '--write-map', 'template.json'], { key: null })
  await file('map.json', {
    ...(await read('template.json')),
    source: 'csv:large',
    targetBoardId: boardId,
  })
  const plan = (out) => importPlan('requests.csv', 'map.json', out)
  await check('501 records require a split before any connection', async () => {
    const failure = await cli(plan('too-many.json'), { code: 1, key: null })
    assert.equal(failure.error.code, 'unsupported_selection')
    assert.match(failure.error.message, /500/)
  })
  let id
  await check('Maximum 500-record plan completes and reconciles', async () => {
    await file('requests.csv', [header, ...rows.slice(0, 500)].join('\n'))
    const review = await cli(plan('max.json'))
    assert.equal(review.data.totals.create, 500)
    id = review.data.planId
    const applied = await cli(['import', 'apply', 'max.json', '--yes'])
    assert.equal(applied.data.runId, id)
    assert.equal((await cli(['import', 'verify', id])).meta.matched, 500)
  })
  await check('Subsequent overlapping batch creates only the unseen record', async () => {
    await file('requests.csv', [header, ...rows.slice(497)].join('\n'))
    const { data } = await cli(plan('overlap.json'))
    assert.deepEqual(data.totals, { rows: 4, create: 1, unchanged: 3 })
    await cli(['import', 'apply', 'overlap.json', '--yes'])
    assert.equal((await cli(['import', 'verify', data.planId])).meta.matched, 4)
    assert.equal((await sql`select count(*)::int n from posts`)[0].n, 501)
  })
  await check(
    'Sorted enumeration agrees with stored votes across 501 tied timestamps',
    async () => {
      const listed = await cli([
        'posts',
        'list',
        '--sort',
        'votes',
        '--all',
        '--limit',
        '100',
        '--fields',
        'id,title,voteCount',
      ])
      assert.equal(listed.meta.pagination.pages, 6)
      assert.equal(unique(listed.data), 501)
      const stored =
        await sql`select title,vote_count from posts order by vote_count desc,created_at desc,id desc`
      assert.deepEqual(
        listed.data.map((r) => [r.title, r.voteCount]),
        stored.map((r) => [r.title, r.vote_count])
      )
    }
  )
  await check(
    'One 1,201-post export stages in three batches and reuses the 501 imported IDs',
    async () => {
      await file('requests.csv', [header, ...requests(1201)].join('\n'))
      const report = await cli([...inspect, '--map', 'map.json'], { key: null })
      const { batches } = report.meta.planning
      assert.deepEqual(
        batches.map((b) => b.records),
        [500, 500, 201]
      )
      const matched = new Map()
      for (const batch of batches) {
        const name = 'posts-' + batch.number + '.json'
        const staged = await cli([...plan(name), '--batch', batch.id])
        assert.deepEqual(staged.meta.batch, batch)
        assert.equal(staged.data.totals.unchanged, [500, 1, 0][batch.number - 1])
        const run = await cli(['import', 'apply', name, '--yes'])
        const verified = await cli(['import', 'verify', run.data.runId])
        assert.equal(verified.meta.matched, batch.records)
        for (const row of verified.data.records) {
          const index = batch.firstRecord + row.record - 2
          assert.equal(row.action, index < 501 ? 'unchanged' : 'created')
          matched.set(uuid(row.targetId), index)
        }
      }
      assert.equal(matched.size, 1201)
      const stored = await sql`select id, title, vote_count from posts`
      assert.equal(stored.length, 1201)
      assert.equal(new Set(stored.map((r) => r.title)).size, 1201)
      for (const row of stored) {
        const index = matched.get(row.id.replaceAll('-', ''))
        assert.equal(row.title, 'Request ' + index)
        assert.equal(row.vote_count, index % 4)
      }
      const authors = await sql`
        select p.title, a.id, a.user_id, a.type, a.display_name
        from posts p join principal a on a.id = p.principal_id
        where p.title in ('Request 501', 'Request 502', 'Request 1001')`
      assert.equal(authors.length, 3)
      for (const author of authors) {
        assert.equal(author.display_name, 'Person 501')
        assert.equal(author.type, 'anonymous')
        assert.equal(author.user_id, null)
      }
      const authorId = (n) => authors.find((r) => r.title === 'Request ' + n).id
      assert.equal(authorId(501), authorId(502))
      assert.notEqual(authorId(501), authorId(1001))
      const changed = requests(1201)
      changed[500] = changed[500].replace('Request 500', 'Changed request')
      await file('requests.csv', [header, ...changed].join('\n'))
      const revised = await cli([...inspect, '--map', 'map.json'], { key: null })
      const second = revised.meta.planning.batches[1]
      const failed = await cli([...plan('conflict.json'), '--batch', second.id], { code: 1 })
      assert.equal(failed.error.code, 'import_source_changed')
      assert.equal(failed.error.record, 501)
    }
  )
}

export async function feedback({ cli, check, read, file, boardId, tagId, sql }) {
  const input = 'posts.csv'
  const text =
    '\ufeffPost ID,Post Title,Post Detail,Post Author,Post Status,Score (Total Votes),Date Created,Tags\n00042,"L’été, 新機能 🦆","One,\ntwo",James,Prioritised,23,2025-12-10,Priority\n'
  await file(input, text)
  const inspect = ['import', 'inspect', input]
  const plan = (out) => importPlan(input, 'map.json', out)
  const { data } = await cli([...inspect, '--write-map', 'initial.json'], { key: null })
  const template = await read('initial.json')
  const map = {
    ...template,
    source: 'canny:existing',
    targetBoardId: boardId,
    statuses: { Prioritised: 'planned' },
  }
  await check('Canny BOM, multiline details, Unicode and stable IDs survive mapping', async () => {
    assert.equal(data.source.type, 'canny')
    assert.equal(data.inventory.historicalVotes, 23)
    assert.equal(map.columns.Tags, 'tags')
    await file('map.json', map)
    const mapped = await cli([...inspect, '--map', 'map.json'], { key: null })
    assert.equal(mapped.data.readiness.ready, 1)
  })
  await check('Status and tag errors point to the affected row and a lookup command', async () => {
    for (const [bad, code, lookup] of [
      [text.replace('Prioritised', 'Unmapped'), 'import_status', 'statuses list'],
      [text.replace('Priority', 'Missing'), 'import_tag', 'tags list'],
    ]) {
      await file(input, bad)
      const result = await cli(plan('bad.json'), { code: 1 })
      assert.equal(result.error.code, code)
      assert.equal(result.error.record, 1)
      assert.ok(result.error.hint.includes(lookup))
    }
  })
  await file(input, text)
  await check(
    'Apply respects the tag, mapped status, historical timestamp and vote count',
    async () => {
      await cli(plan('canny.json'))
      await cli(['import', 'apply', 'canny.json', '--yes'])
      const list = await cli([
        'posts',
        'list',
        '--status',
        'planned',
        '--tags',
        tagId,
        '--from',
        '2025-12-10',
        '--fields',
        'id,title,voteCount,createdAt,content',
      ])
      assert.equal(list.data.length, 1)
      assert.equal(list.data[0].title, 'L’été, 新機能 🦆')
      assert.match(list.data[0].content, /One,\s+two/)
      assert.equal(list.data[0].voteCount, 23)
      assert.equal(list.data[0].createdAt, '2025-12-10T00:00:00.000Z')
    }
  )
  await check('A changed upstream row cannot silently replace an earlier selection', async () => {
    await file(input, text.replace('One,', 'Updated,'))
    assert.equal((await cli(plan('changed.json'), { code: 1 })).error.code, 'import_source_changed')
    assert.equal((await sql`select count(*)::int n from posts`)[0].n, 4)
  })
}

export async function related({ check, cli, boardId, dir, file, read, sql }) {
  await mkdir(join(dir, 'activity'))
  await file(
    'activity/posts.csv',
    'id,title,body,author_email\n001,Better filters,"one,\ntwo",person@example.test\n'
  )
  await file('activity/comments.csv', 'id,post_id,parent_id,body\n2,001,1,Reply\n1,001,,First\n')
  await file('activity/votes.csv', 'post_id,voter_id\n001,x\n')
  const initial = ['import', 'inspect', 'activity']
  const mapped = [...initial, '--map', 'map.json']
  const plan = importPlan('activity', 'map.json', 'plan.json')
  await check('Comments and named voters cannot disappear from a plan by default', async () => {
    const { data } = await cli([...initial, '--write-map', 'base.json'], { key: null })
    assert.equal(data.inventory.replies, 1)
    assert.equal(data.inventory.comments, 2)
    assert.equal(data.coverage.namedVotes, 1)
    await file('map.json', {
      ...(await read('base.json')),
      source: 'intermediate:feedback',
      targetBoardId: boardId,
      votes: 'none',
    })
    const blocked = await cli(mapped, { key: null })
    assert.equal(blocked.meta.planning.status, 'needs_review')
    assert.equal((await cli(plan, { key: null, code: 1 })).error.code, 'unsupported_selection')
  })
  await check(
    'Explicit posts-only run records exclusions and creates no voters or logins',
    async () => {
      assert.equal(
        (await cli([...mapped, '--posts-only'], { key: null })).meta.planning.status,
        'ready'
      )
      const before = await sql`select count(*)::int as n from "user"`
      const staged = await cli([...plan, '--posts-only'])
      assert.equal(staged.data.excluded.tables, 2)
      assert.equal(staged.data.excluded.relatedRecords, 3)
      assert.equal(staged.data.excluded.authorEmails, 1)
      assert.doesNotMatch(JSON.stringify(staged), /person@example|Better filters/)
      const { data } = await cli(['import', 'apply', 'plan.json', '--yes'])
      assert.deepEqual(data.summary.excluded, staged.data.excluded)
      const posts = await cli(['posts', 'list', '--fields', 'commentCount,voteCount'])
      assert.deepEqual(posts.data, [{ commentCount: 0, voteCount: 0 }])
      assert.deepEqual(await sql`select count(*)::int as n from "user"`, before)
    }
  )
}

export async function changes({ cli, check, boardId, sql, lab, read, file }) {
  const folder = join(lab.examples, 'feedback')
  await cli(['import', 'inspect', folder, '--write-map', 'sample.json'], { key: null })
  await file('map.json', {
    ...(await read('sample.json')),
    source: 'csv:retry',
    targetBoardId: boardId,
  })
  const plan = (out) => importPlan(folder, 'map.json', out)
  const apply = (name) => ['import', 'apply', name, '--yes']
  const count = async () => (await sql`select count(*)::int as n from posts`)[0].n
  await check(
    'A changed destination invalidates the review without partially writing',
    async () => {
      await cli(plan('old.json'))
      await sql`update boards set name='Team after rename',updated_at=now() where slug='team'`
      const result = await cli(apply('old.json'), { code: 1 })
      assert.equal(result.error.code, 'stale_plan')
      assert.equal(await count(), 0)
    }
  )
  await check('Overlapping reviews have to be refreshed after another import wins', async () => {
    await cli(plan('first.json'))
    await cli(plan('second.json'))
    const first = await cli(apply('first.json'))
    const stale = await cli(apply('second.json'), { code: 1 })
    assert.equal(stale.error.code, 'stale_plan')
    assert.equal((await cli(apply('first.json'))).data.runId, first.data.runId)
    assert.equal((await cli(plan('new.json'))).data.totals.unchanged, 2)
    assert.equal(await count(), 2)
  })
}
