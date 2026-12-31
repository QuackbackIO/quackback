// The API process is replaced at two durable handoff points. The database,
// origin, workspace, input and CLI evidence all survive both restarts.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { formats, rows, table } from './generate.mjs'
import { uuid } from '../common.mjs'

export async function restartWorkflow(ctx) {
  const { cli, seed, boardId, categoryId, authorId, workspaceId, dir, sql, file, phase } = ctx
  const n = [2, 17, 42, 100, 101, 250, 500][(seed - 1) % 7]
  const marker = 'Team-only context ' + seed
  const title = 'Feedback from support ' + seed
  const summary = 'Add a shortcut for the board filter.'
  const dual = async (...args) => (await cli(args, { key: 'dual' })).data
  const internal = await dual('conversations', 'list')
  const thread = internal[0].id
  await dual('conversations', 'note', thread, '--content', marker, '--yes')

  const counts = async () =>
    (
      await sql`SELECT (SELECT count(*)::int FROM posts) AS posts,
                      (SELECT count(*)::int FROM kb_articles) AS articles`
    )[0]
  const before = await counts()
  phase('mixed import plans')
  const records = rows(seed, n)
  const input = table(seed, formats[(seed - 1) % formats.length], records)
  await file(input.filename, input.text)
  await file('feedback-map.json', {
    version: 1,
    source: 'feedback:handoff',
    columns: {},
    targetBoardId: boardId,
    visibility: 'private',
    votes: 'counts_only',
  })
  await file('docs-map.json', {
    version: 1,
    source: 'docs:handoff',
    columns: {},
    targetCategoryId: categoryId,
    authorId,
  })
  await mkdir(join(dir, 'guides'), { mode: 0o700 })
  const heading = (i) => 'Guide ' + seed + '-' + i
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n
    const body = [
      '---',
      'title: ' + heading(i),
      'locale: en',
      '---',
      '',
      '## Try it',
      '',
      '[Next page](entry-' + next + '.md#try-it)',
      '',
    ].join('\n')
    await file('guides/entry-' + i + '.md', body)
  }
  const staged = []
  for (const [name, path, from] of [
    ['docs', 'guides', 'markdown'],
    ['feedback', input.filename, input.from],
  ]) {
    const out = name + '-review.json'
    const plan = (
      await cli(['import', 'plan', path, '--from', from, '--map', name + '-map.json', '--out', out])
    ).data
    assert.deepEqual(plan.totals, { rows: n, create: n, unchanged: 0 }, 'plan is entirely new')
    staged.push({ name, out, id: plan.planId })
  }
  assert.deepEqual(await counts(), before, 'planning does not write content')
  const restart = async () => {
    await ctx.restart()
    const { data } = await cli(['auth', 'status'])
    assert.equal(data.identity.workspaceId, workspaceId, 'workspace identity after restart')
  }
  const apply = async ({ out, id }) => {
    const receipt = await cli(['import', 'apply', out, '--yes'])
    assert.equal(receipt.data.runId, id, 'original review identity')
  }
  phase('server restart with pending reviews')
  await restart()
  assert.deepEqual(await counts(), before, 'pending reviews stay pending across restart')
  const outcomes = await Promise.allSettled(staged.map(apply))
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason
  phase('link a conversation to separately written feedback')
  const created = await dual(
    'conversations',
    'create-post',
    thread,
    '--board',
    boardId,
    '--title',
    title,
    '--content',
    summary,
    '--yes'
  )
  assert.equal(created.created, true)
  const final = { posts: before.posts + n + 1, articles: before.articles + n }
  assert.deepEqual(await counts(), final, 'single commit per import')

  phase('server restart with committed reviews')
  await restart()
  assert.deepEqual(await counts(), final, 'committed content survives restart')
  for (const item of staged.reverse()) {
    const check = async () => {
      const result = await cli(['import', 'verify', item.id])
      assert.equal(result.meta.complete, true, 'completed review')
      assert.equal(result.meta.matched, n, 'all matches after restart')
      return result.data.records.map((r) => uuid(r.targetId)).sort()
    }
    const ids = await check()
    await apply(item)
    assert.deepEqual(await check(), ids, 'same targets after retry')
    const saved =
      item.name === 'docs'
        ? await sql`SELECT id,title,published_at FROM kb_articles WHERE category_id=${uuid(categoryId)}`
        : await sql`SELECT id,title FROM posts WHERE board_id=${uuid(boardId)}`
    const titles =
      item.name === 'docs'
        ? Array.from({ length: n }, (_, i) => heading(i))
        : records.map((r) => r.title)
    const byTitle = new Map(saved.map((r) => [r.title, r]))
    const actual = titles.map((key) => {
      const row = byTitle.get(key)
      assert.ok(row, 'exact imported title')
      if (item.name === 'docs') assert.equal(row.published_at, null, 'draft stays private')
      return row.id.replaceAll('-', '')
    })
    assert.deepEqual(actual.sort(), ids, 'matching stored IDs across restarts')
  }
  assert.deepEqual(await counts(), final, 'no duplicate imports')
  phase('support link after restart')
  const getNotes = async (include) =>
    JSON.stringify(
      await dual('conversations', 'messages', thread, '--include-internal', String(include))
    )
  assert.ok((await getNotes(true)).includes(marker), 'internal context persisted')
  assert.ok(!(await getNotes(false)).includes(marker), 'internal context filtered')
  const linked = await dual('posts', 'get', created.postId)
  assert.equal(linked.title, title)
  assert.ok(linked.content.includes(summary), 'explicit summary retained')
  assert.ok(!JSON.stringify(linked).includes(marker), 'internal context excluded from feedback')
  const refs = await dual('conversations', 'posts', thread)
  assert.deepEqual(
    refs.map((r) => r.postId),
    [created.postId],
    'link intact after restart'
  )
  return {
    restarts: 2,
    pending: staged.length,
    retries: staged.length,
    imports: n * 2,
    privateNotes: 1,
    links: 1,
  }
}
