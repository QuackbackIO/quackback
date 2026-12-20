import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'bun:test'
import { QuackbackClient } from './quackback-client'
import { runApiImport } from './api-importer'

async function local(handle, check) {
  const calls = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const u = new URL(req.url)
      calls.push([req.method, u.pathname, u.searchParams])
      return handle(req, u, calls.length)
    },
  })
  const baseUrl = server.url.origin,
    apiKey = 'test-only'
  try {
    await check(new QuackbackClient({ baseUrl, apiKey, delayMs: 0 }), calls, baseUrl)
  } finally {
    server.stop(true)
  }
}
const empty = { comments: [], notes: [], votes: [], users: [], changelogs: [] }
const post = {
  id: '42',
  board: 'team',
  title: 'Lost reply',
  body: 'See thread',
  createdAt: '2024-01-31T12:34:56Z',
}
const getList = (url, overrides = {}) =>
  Response.json({
    data: {
      boards: [{ id: 'abc', slug: 'team', name: 'Team' }],
      statuses: [],
      members: [],
      tags: [],
      posts: [],
      ...overrides,
    }[url.pathname.split('/').at(-1)],
  })

test('A transient read failure can be retried', async () => {
  await local(
    (req, u, n) => (n === 1 ? new Response(null, { status: 503 }) : Response.json({ data: 1 })),
    async (client, calls) => {
      assert.equal((await client.get('/api/v1/posts')).data, 1)
      assert.equal(calls.length, 2)
    }
  )
}, 12000)

test('A rejected write can proceed after a 429', async () => {
  await local(
    (req, u, n) =>
      n === 1
        ? new Response(null, { status: 429, headers: { 'Retry-After': '0' } })
        : Response.json({ data: 2 }),
    async (client, calls) => {
      assert.equal((await client.post('/api/v1/posts')).data, 2)
      assert.equal(calls.length, 2)
    }
  )
}, 12000)

test('An uncertain write is never replayed after the server returns 503', async () => {
  await local(
    (req, u, n) => (n === 1 ? new Response(null, { status: 503 }) : Response.json({ data: 2 })),
    async (client, calls) => {
      await assert.rejects(client.post('/api/v1/posts'), /503.*check|check.*503/i)
      assert.equal(calls.length, 1)
    }
  )
}, 12000)

test('Follow both cursor shapes while keeping the original filter', async () => {
  await local(
    (req, u, n) => {
      const pagination = { cursor: n < 3 ? 'page ' + n : null, hasMore: n < 3 }
      return Response.json({ data: [n], ...(n === 1 ? { meta: { pagination } } : { pagination }) })
    },
    async (client, calls) => {
      assert.deepEqual(await client.listAll('/api/v1/posts', { showDeleted: 'true' }), [1, 2, 3])
      assert.equal(calls.length, 3)
      for (const [index, [, , params]] of calls.entries()) {
        assert.equal(params.get('showDeleted'), 'true')
        assert.equal(params.get('cursor'), index ? 'page ' + index : null)
        assert.equal(params.get('strictCursor'), index ? 'true' : null)
      }
    }
  )
})
for (const [condition, data, cursor] of [
  ['repeated', [1], 'page'],
  ['empty', [], 'page'],
  ['missing cursor', [1], null],
]) {
  test('A ' + condition + ' page cannot produce a partial destination list', async () => {
    await local(
      () => Response.json({ data, pagination: { hasMore: true, cursor } }),
      async (client, calls) => {
        await assert.rejects(client.listAll('/api/v1/posts'), /Incomplete list/)
        assert.ok(calls.length <= 2)
      }
    )
  })
}

test('A failed identity lookup cannot silently attribute a post to the key owner', async () => {
  await local(
    (req, u) =>
      req.method === 'GET'
        ? getList(u)
        : u.pathname.endsWith('/identify')
          ? new Response(null, { status: 422 })
          : Response.json({ data: { id: 'oops' } }),
    async (client, calls, url) => {
      const result = await runApiImport({
        quackbackUrl: url,
        quackbackKey: 'test-only',
        data: { ...empty, posts: [{ ...post, authorEmail: 'a@example.test' }] },
      })
      assert.equal(result.posts.errors, 1)
      assert.equal(result.posts.imported, 0)
      assert.ok(!calls.some(([verb, path]) => verb === 'POST' && path === '/api/v1/posts'))
    }
  )
})

test('Ambiguous existing post matches never receive replies', async () => {
  await local(
    (req, u) =>
      getList(u, {
        posts: u.searchParams.get('showDeleted')
          ? []
          : [
              { ...post, id: 'a', boardId: 'abc' },
              { ...post, id: 'b', boardId: 'abc' },
            ],
      }),
    async (client, calls, url) => {
      await assert.rejects(
        runApiImport({
          quackbackUrl: url,
          quackbackKey: 'test-only',
          incremental: true,
          data: {
            ...empty,
            posts: [post],
            comments: [{ postId: post.id, body: 'reply', createdAt: post.createdAt }],
          },
        }),
        /Ambiguous/
      )
      assert.ok(calls.every(([verb]) => verb === 'GET'))
    }
  )
})

test('A voter lookup sends no name override, even when the email has a local part', async () => {
  const identities = []
  await local(
    async (req, u) => {
      if (req.method === 'GET') return getList(u)
      if (u.pathname.endsWith('/identify')) {
        identities.push(await req.json())
        return Response.json({ data: { principalId: 'member' } })
      }
      return Response.json({ data: { id: 'p1', createdAt: post.createdAt } })
    },
    async (client, calls, url) => {
      const result = await runApiImport({
        quackbackUrl: url,
        quackbackKey: 'test-only',
        data: {
          ...empty,
          posts: [post],
          votes: [{ postId: post.id, voterEmail: 'voter@example.org' }],
        },
      })
      assert.equal(result.votes.imported, 1)
      assert.deepEqual(identities, [{ email: 'voter@example.org' }])
    }
  )
})

test('Ambiguous incoming comments or notes fail an incremental dry run', async () => {
  const comment = { postId: post.id, body: 'Two names', createdAt: post.createdAt, isPrivate: true }
  for (const item of [
    {
      comments: [
        comment,
        { ...comment, body: ' two    NAMES ', createdAt: '2024-01-31T12:34:01Z' },
      ],
    },
    {
      comments: [comment],
      notes: [{ postId: post.id, body: comment.body, createdAt: comment.createdAt }],
    },
  ]) {
    await assert.rejects(
      runApiImport({
        quackbackUrl: '',
        quackbackKey: '',
        incremental: true,
        dryRun: true,
        data: { ...empty, posts: [post], ...item },
      }),
      /Ambiguous incremental/
    )
  }
})

test('An ambiguous existing parent cannot receive a reply', async () => {
  const existing = { content: 'Same text', createdAt: post.createdAt }
  await local(
    (req, u) =>
      u.pathname.endsWith('/comments')
        ? Response.json({
            data: [
              { id: 'a', ...existing },
              { id: 'b', ...existing },
            ],
          })
        : getList(u, {
            posts: u.searchParams.get('showDeleted') ? [] : [{ ...post, id: 'p', boardId: 'abc' }],
          }),
    async (client, calls, url) => {
      const result = await runApiImport({
        quackbackUrl: url,
        quackbackKey: 'test-only',
        incremental: true,
        data: {
          ...empty,
          posts: [post],
          comments: [
            { id: 'original', postId: post.id, body: existing.content, createdAt: post.createdAt },
            { parentId: 'original', postId: post.id, body: 'Reply', createdAt: post.createdAt },
          ],
        },
      })
      assert.equal(result.comments.errors, 1)
      assert.equal(result.comments.skipped, 1)
      assert.ok(calls.every(([verb]) => verb === 'GET'))
    }
  )
})

test('Missing membership metadata cannot silently reassign private notes', async () => {
  await local(
    (req, u) =>
      u.pathname.endsWith('/members') ? new Response(null, { status: 403 }) : getList(u),
    async (client, calls, url) => {
      await assert.rejects(
        runApiImport({
          quackbackUrl: url,
          quackbackKey: 'test-only',
          data: {
            ...empty,
            posts: [post],
            notes: [{ postId: post.id, body: 'Internal', authorEmail: 'admin@example.org' }],
          },
        }),
        /403/
      )
      assert.ok(calls.every(([verb]) => verb === 'GET'))
    }
  )
})

test('Validation rejects non-origin workspace URLs and off-site write paths', async () => {
  for (const baseUrl of [
    'http://remote.example.org',
    'https://user:pw@example.org',
    'https://example.org/path',
    'https://example.org?query=1',
    'https://example.org/#anchor',
  ]) {
    assert.throws(() => new QuackbackClient({ baseUrl, apiKey: 'test-only' }), /origin/)
  }
  const client = new QuackbackClient({ baseUrl: 'https://example.org/', apiKey: 'test-only' })
  await assert.rejects(client.post('https://other.example.org/items'), /path/)
})

test('A rejected request reports status without echoing submitted fields or a response body', async () => {
  await local(
    () => new Response('private body', { status: 400 }),
    async (client) => {
      await assert.rejects(
        client.post('/api/v1/posts', { title: 'private title' }),
        (e) => e.message.includes('400') && !e.message.includes('private')
      )
    }
  )
})

test('A malformed pagination contract fails before an incomplete inventory can be used', async () => {
  await local(
    () => Response.json({ data: [{ id: 'one' }], meta: { pagination: { cursor: 'next' } } }),
    async (client) => {
      await assert.rejects(client.listAll('/api/v1/posts'), /Incomplete list/)
    }
  )
})

async function checkCsv(posts, comments) {
  const directory = await mkdtemp(join(tmpdir(), 'feedback-csv-'))
  try {
    await writeFile(join(directory, 'posts.csv'), posts)
    await writeFile(join(directory, 'comments.csv'), comments)
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        join(import.meta.dir, '../cli.ts'),
        'intermediate',
        '--posts',
        'posts.csv',
        '--comments',
        'comments.csv',
        '--board',
        'team',
        '--dry-run',
        '--verbose',
      ],
      {
        cwd: directory,
        // A dry run must not even resolve a destination, including one
        // inherited from a repository .env file.
        env: { QUACKBACK_URL: 'unconfigured', QUACKBACK_API_KEY: '' },
        stdout: 'pipe',
        stderr: 'pipe',
      }
    )
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    return { code, log: out + err }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const samplePosts = 'id,title,body\n1,CSV,"Private fixture, two lines\nof text"\n'
const sampleComments =
  'id,post_id,parent_id,body,is_private\n2,1,1,Reply,true\n1,1,,Original,true\n'

test('The CSV command validates replies listed before their parents without a destination', async () => {
  const { code, log } = await checkCsv(samplePosts, sampleComments)
  assert.equal(code, 0, log)
  assert.match(log, /2 comments parsed/)
  assert.doesNotMatch(log, /Private fixture/)
})

for (const [scenario, posts, comments, reason] of [
  [
    'duplicate columns',
    'id,title,body,Author Email,author_email\n1,CSV,Body,,\n',
    sampleComments,
    /Duplicate header after normalization/,
  ],
  [
    'unclear privacy',
    samplePosts,
    sampleComments.replace('Reply,true', 'Reply,maybe'),
    /validation errors/,
  ],
  [
    'public child of a private comment',
    samplePosts,
    sampleComments.replace('Reply,true', 'Reply,false'),
    /public reply/,
  ],
  [
    'cyclic thread',
    samplePosts,
    sampleComments.replace(',,Original', ',2,Original'),
    /Cyclic comment/,
  ],
  [
    'nonexistent date',
    'id,title,body,created_at\n1,CSV,Body,2025-02-29\n',
    sampleComments,
    /validation errors/,
  ],
]) {
  test('The CSV command stops on ' + scenario, async () => {
    const { code, log } = await checkCsv(posts, comments)
    assert.equal(code, 1)
    assert.match(log, reason)
    assert.doesNotMatch(log, /Private fixture/)
  })
}

test('A required import that loses admin access stops before sending any more rows', async () => {
  const headers = []
  await local(
    (req, u) => {
      headers.push([req.headers.get('x-import-mode'), req.headers.get('x-require-import-mode')])
      return req.method === 'GET' ? getList(u) : new Response(null, { status: 403 })
    },
    async (_, calls, url) => {
      await assert.rejects(
        runApiImport({
          quackbackUrl: url,
          quackbackKey: 'test-only',
          data: { ...empty, posts: [post, { ...post, id: '43', title: 'Second post' }] },
        }),
        /403.*admin access/
      )
      assert.ok(headers.length > 1)
      for (const pair of headers) assert.deepEqual(pair, ['true', 'true'])
      assert.equal(calls.filter(([method]) => method === 'POST').length, 1)
    }
  )
})

for (const [scenario, kind, change] of [
  ['post date', 'post', { createdAt: '2026-11-01T00:00:00Z' }],
  ['post author', 'post', { authorEmail: 'other@example.org' }],
  ['comment date', 'comment', { createdAt: null }],
  ['comment author', 'comment', { principalId: 'other' }],
  ['note date', 'note', { createdAt: '2026-11-01T00:00:00Z' }],
  ['note author', 'note', { principalId: 'other' }],
  ['note visibility', 'note', { isPrivate: false }],
]) {
  test('Stop before the next write when an older server ignores the ' + scenario, async () => {
    const authorEmail = 'team@example.org'
    const child = {
      postId: post.id,
      body: 'Sensitive fixture',
      authorEmail,
      createdAt: post.createdAt,
    }
    await local(
      (req, u) => {
        if (u.pathname.endsWith('/identify'))
          return Response.json({ data: { principalId: 'original' } })
        if (u.pathname.endsWith('/posts/p1'))
          return Response.json({ data: { authorEmail, ...change } })
        if (req.method === 'GET')
          return getList(u, { members: [{ id: 'original', email: authorEmail }] })
        const isPost = u.pathname === '/api/v1/posts'
        const data = isPost
          ? { id: 'p1', createdAt: post.createdAt }
          : {
              id: 'c1',
              principalId: 'original',
              createdAt: post.createdAt,
              isPrivate: kind === 'note',
            }
        return Response.json({ data: { ...data, ...(isPost === (kind === 'post') ? change : {}) } })
      },
      async (_, calls, url) => {
        const posts =
          kind === 'post'
            ? [
                { ...post, authorEmail },
                { ...post, id: '43', title: 'Second' },
              ]
            : [post]
        const children = [child, { ...child, body: 'Next' }]
        await assert.rejects(
          runApiImport({
            quackbackUrl: url,
            quackbackKey: 'test-only',
            data: {
              ...empty,
              posts,
              comments: kind === 'comment' ? children : [],
              notes: kind === 'note' ? children : [],
            },
          }),
          (err) => {
            assert.match(
              err.message,
              new RegExp('Cannot confirm the imported ' + kind + ' at record 1')
            )
            assert.doesNotMatch(err.message, /example[.]org|Sensitive fixture/)
            return true
          }
        )
        const path = kind === 'post' ? '/api/v1/posts' : '/api/v1/posts/p1/comments'
        assert.equal(calls.filter(([verb, target]) => verb === 'POST' && target === path).length, 1)
      }
    )
  })
}

test('Equivalent timestamps and the same email returned by a post read are accepted', async () => {
  await local(
    (req, u) => {
      if (u.pathname.endsWith('/identify'))
        return Response.json({ data: { principalId: 'teammate' } })
      if (u.pathname.endsWith('/posts/p1'))
        return Response.json({ data: { authorEmail: 'team@example.org' } })
      return req.method === 'GET'
        ? getList(u)
        : Response.json({ data: { id: 'p1', createdAt: '2024-01-31T13:34:56+01:00' } })
    },
    async (_, calls, url) => {
      const result = await runApiImport({
        quackbackUrl: url,
        quackbackKey: 'test-only',
        data: { ...empty, posts: [{ ...post, authorEmail: 'Team@example.org' }] },
      })
      assert.equal(result.posts.imported, 1)
      assert.ok(calls.some(([method, p]) => method === 'GET' && p.endsWith('/posts/p1')))
    }
  )
})
