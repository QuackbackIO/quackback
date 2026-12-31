import assert from 'node:assert/strict'
import { unique } from './common.mjs'

export async function blank({ cli, check }) {
  for (const noun of [
    'boards',
    'posts',
    'tickets',
    'articles',
    'categories',
    'changelog',
    'tags',
  ]) {
    await check(noun + ' has an empty list', async () =>
      assert.deepEqual((await cli([noun, 'list'])).data, [])
    )
  }
  await check('Seeded statuses are still discoverable', async () =>
    assert.ok((await cli(['statuses', 'list'])).data.some((s) => s.isDefault))
  )
  await check('No results is understandable on a terminal', async () => {
    const { stdout } = await cli(['posts', 'list'], { human: true })
    assert.match(stdout, /no (posts|results|records)|0 posts|no matching/i)
  })
}

export async function mixed({ cli, check, authorId, boardId }) {
  await check('Doctor and identity', async () =>
    assert.equal((await cli(['doctor'])).meta.verified, true)
  )
  await check('Team lookup returns human IDs', async () => {
    const team = await cli(['members', 'list'])
    assert.ok(team.data.some((member) => member.id === authorId))
  })
  await check('Board count agrees with feedback', async () => {
    const board = (await cli(['boards', 'list'])).data.find((b) => b.id === boardId)
    assert.equal(board.postCount, 3)
  })
  for (const [noun, expected] of Object.entries({
    posts: 3,
    tickets: 2,
    articles: 3,
    changelog: 3,
  })) {
    await check(noun + ' list, detail, field projection', async () => {
      const { data } = await cli([noun, 'list', '--fields', 'id,title'])
      assert.equal(data.length, expected)
      const one = await cli([noun, 'get', data[0].id, '--fields', 'id,title'])
      assert.deepEqual(data[0], one.data)
      assert.equal(typeof one.data.title, 'string')
    })
  }
  for (const noun of [
    'posts',
    'articles',
    'tickets',
    'changelog',
    'members',
    'tags',
    'statuses',
    'boards',
    'categories',
  ]) {
    await check('Discover and select the advertised ' + noun + ' fields', async () => {
      const describe = async (verb) =>
        (await cli(['commands', noun, verb], { key: null })).data.output.fields
      const fields = await describe('list')
      const rows = (await cli([noun, 'list', '--fields', fields.join(',')])).data
      assert.ok(rows.length)
      const missing = fields.filter((f) => !rows.some((row) => Object.hasOwn(row, f)))
      assert.deepEqual(missing, [], noun + ' list')
      if (!['posts', 'articles', 'tickets', 'changelog'].includes(noun)) return
      const detail = await describe('get')
      const article = noun === 'articles'
      const { data } = await cli([
        noun,
        'get',
        rows[0].id,
        '--fields',
        detail.join(','),
        ...(article ? ['--locale', 'fr'] : []),
      ])
      assert.deepEqual(
        detail.filter((f) => !Object.hasOwn(data, f)),
        [],
        noun + ' get'
      )
    })
  }
  await check('Roadmaps read corresponds to dry run', async () => {
    assert.equal(
      (await cli(['api', 'get', '/roadmaps', '--dry-run'], { key: null })).meta.sent,
      false
    )
    assert.ok(Array.isArray((await cli(['api', 'get', '/roadmaps'])).data))
  })
  await check('Settings list and all individual areas', async () => {
    const { data } = await cli(['settings', 'list'])
    assert.ok(data.some((s) => s.id === 'messenger'))
    for (const { id, revision } of data)
      assert.equal((await cli(['settings', 'get', id])).data.revision, revision)
  })
}

export async function filters({ cli, check, sql, tagId, boardId }) {
  await sql`UPDATE posts SET created_at='2024-02-29 23:59:59.999700+00' WHERE title='filters feedback 11'`
  await sql`UPDATE posts SET created_at='2024-03-01 00:00:00+00' WHERE title='filters feedback 3'`
  const cases = [
    ['Board', ['--board', boardId], 12],
    ['Tag', ['--tags', tagId], 4],
    ['Status and tag', ['--tags', tagId, '--status', 'planned'], 2],
    ['Unknown status', ['--status', 'no-match'], 0],
    ['Word search', ['--search', 'shortcuts'], 6],
    ['Leap day through the last microsecond', ['--from', '2024-02-29', '--to', '2024-02-29'], 2],
    [
      'Exact microsecond',
      ['--from', '2024-03-01T00:59:59.999700+01:00', '--to', '2024-02-29T23:59:59.999700Z'],
      1,
    ],
    [
      'Excludes final microsecond',
      ['--from', '2024-02-29T23:59:59.999701Z', '--to', '2024-02-29'],
      0,
    ],
    ['Next midnight', ['--from', '2024-03-01', '--to', '2024-03-01T00:00Z'], 1],
    [
      'Exact offset',
      ['--from', '2024-02-29T12:00:00+01:00', '--to', '2024-02-29T06:00:00-05:00'],
      1,
    ],
  ]
  for (const [label, args, count] of cases)
    await check(label, async () => {
      const data = (await cli(['posts', 'list', '--limit', '3', '--all', ...args])).data
      assert.equal(data.length, count)
      assert.equal(unique(data), count)
    })
  await check('Invalid ranges fail locally', async () => {
    await cli(['posts', 'list', '--from', '2024-03-01', '--to', '2024-02-29'], {
      code: 2,
      key: null,
    })
    await cli(['posts', 'list', '--from', '2025-02-29'], { code: 2, key: null })
  })
}

export async function volume({ cli, check }) {
  for (const sort of ['newest', 'oldest', 'votes']) {
    await check('213 posts across tied pages ordered by ' + sort, async () => {
      const { data, meta } = await cli([
        'posts',
        'list',
        '--all',
        '--sort',
        sort,
        '--limit',
        '37',
        '--fields',
        'id,voteCount',
      ])
      assert.equal(data.length, 213)
      assert.equal(unique(data), 213)
      assert.equal(meta.pagination.pages, 6)
      assert.equal(meta.pagination.hasMore, false)
      if (sort === 'votes')
        assert.ok(data.every((row, i) => !i || row.voteCount <= data[i - 1].voteCount))
    })
  }
  await check('Resume after reaching the page budget', async () => {
    const first = await cli(['posts', 'list', '--all', '--max-pages', '2', '--limit', '50'], {
      code: 11,
    })
    assert.equal(first.meta.complete, false)
    const last = await cli([
      'posts',
      'list',
      '--cursor',
      first.meta.pagination.cursor,
      '--limit',
      '100',
      '--all',
    ])
    assert.equal(unique([...first.data, ...last.data]), 213)
  })
  for (const noun of ['articles', 'changelog'])
    await check('Tied ' + noun + ' timestamps', async () => {
      const { data } = await cli([noun, 'list', '--all', '--limit', '7'])
      assert.equal(unique(data), 43)
      assert.equal(data.length, 43)
    })
}

export async function tickets({ cli, check }) {
  const key = 'chat'
  for (const [limit, count, expected] of [
    [1, 1, true],
    [20, 20, true],
    [23, 23, false],
    [100, 23, false],
  ])
    await check('Ticket availability at limit ' + limit, async () => {
      const { data, meta } = await cli(['tickets', 'list', '--limit', String(limit)], { key })
      assert.equal(data.length, count)
      assert.equal(meta.pagination.mode, 'cursor')
      assert.equal(meta.pagination.cursor, expected ? data.at(-1).id : null)
      assert.equal(meta.pagination.hasMore, expected)
    })
  await check('Every ticket is available once with --all and on resume', async () => {
    const args = ['tickets', 'list', '--limit', '3']
    const all = await cli([...args, '--all'], { key })
    assert.equal(unique(all.data), 23)
    assert.equal(all.data.length, 23)
    const first = await cli(args, { key })
    const rest = await cli([...args, '--all', '--cursor', first.meta.pagination.cursor], { key })
    assert.deepEqual(all.data, [...first.data, ...rest.data])
    const human = await cli(args, { key, human: true })
    assert.match(human.stdout, /Next cursor: ticket_/)
  })
}

export async function resume({ cli, check }) {
  // A real cursor can outlive its row (e.g. a purged draft or a restored backup).
  for (const [noun, kind] of Object.entries({
    posts: 'post',
    tickets: 'ticket',
    articles: 'article',
    changelog: 'changelog',
  })) {
    await check('Missing ' + noun + ' cursor cannot silently restart the first page', async () => {
      const cursor = kind + '_01h455vb4pex5vsknk084sn02q'
      const reply = await cli([noun, 'list', '--cursor', cursor], { code: 1 })
      assert.equal(reply.error.code, 'invalid_cursor')
      assert.equal(reply.data, null)
    })
  }
}

export async function rest({ check, api, boardId, tagId }) {
  await check('Missing credentials and valid filters have distinct outcomes', async () => {
    await api('posts', { key: null, status: 401 })
    assert.equal((await api('posts?boardId=' + boardId + '&tagIds=' + tagId)).data.length, 1)
    assert.equal((await api('posts?dateFrom=2025-01-01&dateTo=2025-01-01')).data.length, 3)
  })
  for (const field of [
    'boardId=missing',
    'tagIds=missing',
    'tagIds=' + tagId + ',missing',
    'sort=missing',
    'cursor=' + tagId + '&strictCursor=true',
    'limit=0',
  ]) {
    await check(
      'Reject an invalid ' + field.split('=')[0] + ' filter without widening the result',
      async () => {
        await api('posts?' + field, { status: 400 })
      }
    )
  }
  await check(
    'Legacy REST callers can ignore an unreadable date and keep a valid lower bound',
    async () => {
      const filtered = await api('posts?dateFrom=2025-01-01')
      const withInvalidEnd = await api('posts?dateFrom=2025-01-01&dateTo=yesterday')
      assert.ok(filtered.data.length > 0)
      assert.deepEqual(
        withInvalidEnd.data.map((post) => post.id),
        filtered.data.map((post) => post.id)
      )
    }
  )
  await check('Reversed legacy REST bounds return an empty page', async () => {
    const reversed = await api('posts?dateFrom=2025-01-02&dateTo=2025-01-01')
    assert.deepEqual(reversed.data, [])
  })
  await check('Both article ID spellings resume at the same position', async () => {
    const first = await api('help-center/articles?limit=1')
    const cursor = first.meta.pagination.cursor
    const path = 'help-center/articles?cursor='
    const a = await api(path + cursor)
    const b = await api(path + cursor.replace(/^article_/, 'kb_article_'))
    assert.equal(a.data.length, 2)
    assert.deepEqual(a.data, b.data)
    assert.ok(a.data.every((r) => r.id !== cursor))
  })
}
