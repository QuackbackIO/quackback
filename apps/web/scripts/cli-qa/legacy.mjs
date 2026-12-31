import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const source = fileURLToPath(new URL('../../../../scripts/import/', import.meta.url))
const table = (name) =>
  fileURLToPath(new URL('./fixtures/intermediate/' + name + '.csv', import.meta.url))
const offline = fileURLToPath(new URL('./offline.mjs', import.meta.url))
const comments = `id,parent_id,post_id,body,is_private,created_at
second,first,0007,Another shortcut,false,2024-03-04T12:01:00Z
first,,0007,Try this,false,2024-03-04T12:00:00Z
,,0007,Same instant,false,2024-03-04T12:00:00Z
,,0007,Same instant,true,2024-03-04T12:00:00Z
`
async function prepare({ dir, env, keys, origin, sql }) {
  // The old script loads ../../.env relative to its own file. Keep the private
  // copy inside the temporary workspace so it cannot read a developer's .env.
  const dest = join(dir, 'legacy', 'scripts', 'import')
  await mkdir(dest, { recursive: true })
  const bun = process.env.CLI_QA_LEGACY_BUN ? resolve(process.env.CLI_QA_LEGACY_BUN) : 'bun'
  const info = await exec(
    bun,
    [
      '--no-env-file',
      '-e',
      'console.log(JSON.stringify([process.platform,process.arch,Bun.version]))',
    ],
    { cwd: dir, env, timeout: 60000 }
  )
  const [platform, arch, version] = JSON.parse(info.stdout)
  assert.match(version, /^\d+\.\d+\.\d+/)
  const bundled = platform === 'win32' && process.platform !== 'win32'
  const entry = join(dest, bundled ? 'import.mjs' : 'cli.ts')
  const preload = join(dest, 'offline.mjs')
  await cp(offline, preload)
  if (bundled) {
    // Under Wine Bun can read the entry file but reports EBADFD while
    // resolving package directories on the mapped Unix volume. Bind the
    // same installed dependencies on the host, then run the bundle in Bun.
    await exec(
      'bun',
      ['--no-env-file', 'build', join(source, 'cli.ts'), '--target=bun', '--outfile=' + entry],
      { cwd: dir, env, timeout: 60000 }
    )
  } else {
    for (const name of ['cli.ts', 'schema', 'core', 'package.json'])
      await cp(join(source, name), join(dest, name), { recursive: true })
    await symlink(join(source, 'node_modules'), join(dest, 'node_modules'), 'junction')
  }
  const stats = { legacyCalls: 0, legacyRuntime: { platform, arch, version, bundled } }
  async function invoke(args, expected = 0, credentials = true) {
    stats.legacyCalls++
    const opts = [
      '--no-env-file',
      '--preload',
      preload,
      entry,
      'intermediate',
      '--verbose',
      ...args,
    ]
    const report = await exec(bun, opts, {
      cwd: dir,
      timeout: 180000,
      env: credentials ? { ...env, QUACKBACK_URL: origin, QUACKBACK_API_KEY: keys.admin } : env,
    }).then(
      (v) => ({ ...v, code: 0 }),
      (e) => e
    )
    const text = report.stdout + ' ' + report.stderr
    assert.ok(!text.includes(keys.admin), 'Legacy output included a credential')
    assert.equal(report.code, expected, text.slice(-370))
    return text
  }
  const counts = async () =>
    (
      await sql`select (select count(*)::int from posts) posts,(select count(*)::int from post_comments) comments,(select count(*)::int from post_votes) votes`
    )[0]
  return { invoke, counts, stats }
}

export async function legacy(w) {
  const { cli, check, sql, file } = w
  const { invoke, counts, stats } = await prepare(w)
  const run = (extra = [], expected = 0, csv = 'comments.csv', posts = table('posts')) =>
    invoke(
      [
        '--posts',
        posts,
        '--comments',
        csv,
        '--votes',
        table('votes'),
        '--notes',
        table('notes'),
        ...extra,
      ],
      expected
    )
  await file('comments.csv', comments)
  await check(
    'All four intermediate tables parse without optional email columns or writes',
    async () => {
      const text = await run(['--dry-run'], 0, table('comments'))
      for (const [name, n] of [
        ['posts', 2],
        ['comments', 1],
        ['votes', 1],
        ['notes', 1],
      ])
        assert.ok(text.includes(n + ' ' + name + ' parsed'), name)
      assert.deepEqual(await counts(), { posts: 0, comments: 0, votes: 0 })
    }
  )
  await check('Bad input fails before any writes or partial success', async () => {
    const variants = [
      [comments.replace('second,first', 'second,absent'), /parent comment/],
      [comments.replace('first,,', 'first,second,'), /Cyclic/],
      [comments.replace('second,first,0007', 'second,first,0008'), /parent comment/],
      [comments.replace('first,,0007', 'second,,0007'), /Duplicate comment/],
      [comments.replace('true,', 'unclear,'), /validation error/],
      [comments.replace('is_private', 'private'), /validation error/],
      [comments.replace('Try this,false', 'Try this,true'), /private comment/],
    ]
    for (const [data, reason] of variants) {
      await file('invalid.csv', data)
      assert.match(await run([], 1, 'invalid.csv'), reason)
      assert.deepEqual(await counts(), { posts: 0, comments: 0, votes: 0 })
    }
  })
  async function verify() {
    assert.deepEqual(await counts(), { posts: 2, comments: 5, votes: 3 })
    const [original] =
      await sql`select s.slug,g.name tag from posts p join post_statuses s on p.status_id=s.id left join post_tag_assignments t on t.post_id=p.id left join post_tags g on g.id=t.tag_id where p.title='More shortcuts'`
    assert.equal(original.slug, 'planned')
    assert.equal(original.tag, 'Priority')
    const rows =
      await sql`select c.content,c.is_private,p.content parent from post_comments c left join post_comments p on c.parent_id=p.id`
    assert.equal(rows.find((r) => r.content === 'Another shortcut')?.parent, 'Try this')
    assert.equal(rows.filter((r) => r.is_private).length, 2)
    assert.equal(rows.find((r) => r.content === 'Keep this private')?.is_private, true)
    assert.equal(rows.filter((r) => r.content === 'Same instant').length, 2)
    const { data } = await cli(['posts', 'list', '--all'])
    assert.deepEqual(data.map((r) => r.title).sort(), ['Export threads', 'More shortcuts'])
    // REST creates an author vote for each post. The named vote belongs only to 0008.
    assert.equal(data.find((row) => row.title === 'Export threads').voteCount, 2)
    assert.equal(data.find((row) => row.title === 'More shortcuts').voteCount, 1)
  }
  await check(
    'Import a child first, coincident comments, a private note and a named vote',
    async () => {
      await run()
      await verify()
    }
  )
  await check('Incremental replay preserves thread parents, votes and visibility', async () => {
    // The voter is also an existing customer. A proxy vote must never
    // replace either profile name with the local part of the email.
    const [person] =
      await sql`update "user" set name='Devon Example' where email='devon@example.test' returning id`
    assert.ok(person)
    await sql`update principal set display_name='Devon Example' where user_id=${person.id}`
    await run(['--incremental'])
    await verify()
    const [profile] =
      await sql`select name,display_name from "user" join principal on principal.user_id="user".id where "user".id=${person.id}`
    assert.deepEqual({ ...profile }, { name: 'Devon Example', display_name: 'Devon Example' })
  })
  await check('New replies attach to a previously imported parent and survive replay', async () => {
    await file(
      'extra.csv',
      comments + 'third,first,0007,Additional reply,false,2024-03-04T14:02:00Z\n'
    )
    for (let i = 0; i < 2; i++) {
      await run(['--incremental'], 0, 'extra.csv')
      assert.deepEqual(await counts(), { posts: 2, comments: 6, votes: 3 })
      const [reply] =
        await sql`select p.content parent from post_comments c join post_comments p on c.parent_id=p.id where c.content='Additional reply'`
      assert.equal(reply?.parent, 'Try this')
    }
  })
  await check('A second board keeps a separate post with the same title and day', async () => {
    await file(
      'other.csv',
      'id,title,body,created_at\no1,More shortcuts,On another board,2024-02-29T00:01:00Z\n'
    )
    for (let i = 0; i < 2; i++)
      await invoke(['--board', 'other', '--posts', 'other.csv', '--incremental'])
    assert.deepEqual(await counts(), { posts: 3, comments: 6, votes: 4 })
    const [post] =
      await sql`select b.slug from posts p join boards b on b.id=p.board_id where p.content='On another board'`
    assert.equal(post?.slug, 'other')
  })
  await check(
    'Deleted targets stay deleted and receive no new rows or duplicate posts',
    async () => {
      await sql`update posts set deleted_at=now() where board_id=(select id from boards where slug='team') and title='More shortcuts'`
      await file(
        'last.csv',
        comments + 'last,first,0007,Do not recreate,false,2024-03-05T10:12:00Z\n'
      )
      await run(['--incremental'], 0, 'last.csv')
      assert.deepEqual(await counts(), { posts: 3, comments: 6, votes: 4 })
      assert.equal(
        (await sql`select count(*)::int n from posts where deleted_at is not null`)[0].n,
        1
      )
    }
  )
  return stats
}

export async function legacyvalidation(w) {
  const { check, file, sql } = w
  const { invoke, counts, stats } = await prepare(w)
  const posts = await readFile(table('posts'), 'utf8')
  const args = ['--posts', 'posts.csv']
  await check('Offline dry run needs no destination credentials', async () => {
    await file('posts.csv', posts)
    const log = await invoke([...args, '--dry-run'], 0, false)
    assert.match(log, /2 posts parsed/)
    assert.match(log, /Skipping Quackback API calls/)
  })
  await check('Files that reference posts must include their posts table', async () => {
    assert.match(
      await invoke(['--comments', table('comments'), '--dry-run'], 1),
      /--posts is required/
    )
  })
  await check('A misspelled dry run or duplicate input flag cannot write data', async () => {
    assert.match(await invoke([...args, '--dryrun'], 1), /Unknown option/)
    assert.match(await invoke([...args, ...args], 1), /only once/)
    assert.deepEqual(await counts(), { posts: 0, comments: 0, votes: 0 })
  })
  for (const [title, content, pattern] of [
    ['duplicate post IDs', posts.replace('0008', '0007'), /Duplicate post/],
    ['missing post ID', posts.replace('0008', ''), /validation errors/],
    ['invalid email', posts.replace('avi@example.test', 'avi at example'), /validation errors/],
    ['an unpublished post', posts.replace('published', 'pending'), /moderation state/],
    ['an overlong title', posts.replace('Export threads', 'x'.repeat(201)), /validation errors/],
    [
      'a post body beyond the REST limit',
      posts.replace('Include public replies', 'x'.repeat(10001)),
      /validation errors/,
    ],
    [
      'a malformed timestamp',
      posts.replace('2024-03-01T00:00:00Z', 'yesterday'),
      /validation errors|timestamp/,
    ],
    [
      'an impossible date',
      posts.replace('2024-03-01', '2024-02-31'),
      /validation errors|timestamp/,
    ],
    [
      'duplicate headers',
      posts.replace('body,author_email', 'body,body'),
      /duplicate|validation errors/i,
    ],
    ['a missing board', posts.replace('team,open', ',open'), /board/i],
    ['an empty table', posts.split('\n')[0] + '\n', /No posts|empty/i],
  ]) {
    await check('Dry run refuses ' + title, async () => {
      await file('posts.csv', content)
      assert.match(await invoke([...args, '--dry-run'], 1), pattern)
    })
  }
  for (const kind of ['comments', 'notes']) {
    await check('Dry run refuses oversized ' + kind, async () => {
      await file('long.csv', 'post_id,body\n0007,' + 'x'.repeat(5001) + '\n')
      assert.match(
        await invoke(['--posts', table('posts'), '--' + kind, 'long.csv', '--dry-run'], 1),
        /validation errors/
      )
    })
  }
  for (const [title, kind, contents] of [
    ['orphaned comment', 'comments', 'post_id,body\nother,Test\n'],
    ['orphaned note', 'notes', 'post_id,body\nother,Test\n'],
    ['orphaned vote', 'votes', 'post_id,voter_email\nother,one@example.test\n'],
  ]) {
    await check('Dry run refuses an ' + title, async () => {
      await file('orphan.csv', contents)
      assert.match(
        await invoke(['--posts', table('posts'), '--' + kind, 'orphan.csv', '--dry-run'], 1),
        /Unknown post/
      )
    })
  }
  for (const [kind, input] of [
    ['posts', ['--posts', 'missing.csv']],
    ['comments', ['--posts', table('posts'), '--comments', 'missing.csv']],
    ['notes', ['--posts', table('posts'), '--notes', 'missing.csv']],
  ]) {
    await check('Incremental ' + kind + ' require dates for a repeatable match', async () => {
      await file(
        'missing.csv',
        kind === 'posts' ? posts.replace('2024-02-29T01:02:03Z', '') : 'post_id,body\n0007,Sample\n'
      )
      assert.match(await invoke([...input, '--incremental', '--dry-run'], 1), /created_at/)
    })
  }
  for (const [name, content, pattern] of [
    ['unknown board', posts.replace('team,open', 'missing,open'), /board/i],
    ['unknown status', posts.replace('team,open', 'team,unmapped'), /status/i],
    ['unknown tag', posts.replace('published,,7', 'published,Unknown,7'), /tag/i],
    [
      'ambiguous post match',
      posts.replace('Export threads', 'More shortcuts').replace('2024-03-01', '2024-02-29'),
      /ambiguous/i,
    ],
  ]) {
    await check('Server preflight refuses ' + name + ' before the first write', async () => {
      await file('posts.csv', content)
      assert.match(await invoke([...args, '--incremental'], 1), pattern)
      assert.deepEqual(await counts(), { posts: 0, comments: 0, votes: 0 })
      assert.equal((await sql`select count(*)::int n from principal where type='user'`)[0].n, 1)
    })
  }
  return stats
}

// Both sides of the active/deleted partition cross the 100-row REST page size.
// Tied timestamps ensure the cursor must preserve the secondary ID order.
export async function legacypages(w) {
  const { file, sql, check } = w
  const { invoke, counts, stats } = await prepare(w)
  const expected = { posts: 211, comments: 3, votes: 211 }
  const stamp = '2024-03-01T04:05:06+01:00'
  const header = 'id,title,body,created_at'
  const rows = Array.from(
    { length: 211 },
    (_, i) => `external-${i},Issue ${i},Original ${i},${stamp}`
  )
  const replies = [
    'post_id,body,created_at',
    ...[0, 105, 210].map((i) => `external-${i},Reply ${i},${stamp}`),
  ]
  const args = ['--board', 'team', '--posts', 'pages.csv', '--comments', 'replies.csv']
  await file('pages.csv', '\ufeff' + [header, ...rows].join('\r\n') + '\r\n')
  await file('replies.csv', replies.join('\n') + '\n')
  await check(
    'Create 211 historical posts and three related comments through the older CLI',
    async () => {
      assert.deepEqual(await counts(), { posts: 0, votes: 0, comments: 0 })
      await invoke(args)
      assert.deepEqual(await counts(), expected)
      const [{ n }] =
        await sql`select count(*)::int n from posts where created_at='2024-03-01T03:05:06Z'`
      assert.equal(n, 211)
    }
  )
  await check('Incremental replay traverses three pages of tied posts', async () => {
    await invoke([...args, '--incremental'])
    assert.deepEqual(await counts(), expected)
  })
  await check(
    'Page through 106 active and 105 deleted targets without creating duplicates',
    async () => {
      const deleted =
        await sql`update posts set deleted_at=now() where split_part(title,' ',2)::int<105 returning id`
      assert.equal(deleted.length, 105)
      await file(
        'replies.csv',
        [...replies, 'external-0,Ignore deleted,' + stamp, 'external-105,Follow up,' + stamp].join(
          '\n'
        ) + '\n'
      )
      await invoke([...args, '--incremental'])
      assert.deepEqual(await counts(), { ...expected, comments: 4 })
      const stored =
        await sql`select c.content,p.title from post_comments c join posts p on p.id=c.post_id order by c.content`
      assert.deepEqual(
        stored.map((r) => [r.content, r.title]),
        [
          ['Follow up', 'Issue 105'],
          ['Reply 0', 'Issue 0'],
          ['Reply 105', 'Issue 105'],
          ['Reply 210', 'Issue 210'],
        ]
      )
      Object.assign(stats, { posts: 211, deleted: 105, comments: 4, passes: 3 })
    }
  )
  return stats
}
