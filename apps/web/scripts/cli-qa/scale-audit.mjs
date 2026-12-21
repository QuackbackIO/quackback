import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { uuid } from './common.mjs'

export async function auditPosts(sql, count, fixture) {
  const seen = new Set()
  const authors = new Set()
  let votes = 0
  for (let first = 0; first < count; first += 5000) {
    const rows =
      await sql`select p.title,p.content,p.created_at,p.vote_count,s.slug,a.display_name,a.type,a.user_id,a.contact_email,p.principal_id
       from posts p join post_statuses s on p.status_id=s.id join principal a on p.principal_id=a.id
       order by p.id limit 5000 offset ${first}`
    for (const row of rows) {
      const n = Number(row.title.slice(8, 14))
      assert.ok(
        Number.isInteger(n) && n >= 0 && n < count && !seen.has(n),
        'duplicate or unknown title'
      )
      seen.add(n)
      const expected = fixture(n)
      assert.equal(row.title, expected.title)
      assert.equal(row.content, expected.content)
      assert.equal(row.created_at.toISOString(), expected.created_at)
      assert.equal(row.vote_count, expected.vote_count)
      assert.equal(row.slug, expected.status)
      assert.equal(row.display_name, expected.author_name)
      assert.equal(row.type, 'anonymous')
      assert.equal(row.user_id, null)
      assert.equal(row.contact_email, null)
      authors.add(row.principal_id)
      votes += row.vote_count
    }
  }
  assert.equal(seen.size, count)
  return { rows: seen.size, votes, historicalProfiles: authors.size }
}

export async function auditArticles(sql, count, size) {
  const rows =
    await sql`select position,title,published_at,url_id,locale,slug,content,content_json from kb_articles order by position`
  assert.equal(rows.length, count)
  let links = 0
  for (const [i, row] of rows.entries()) {
    assert.equal(row.position, i)
    assert.equal(row.title, 'Handbook ' + String(i).padStart(6, '0'))
    assert.equal(row.published_at, null)
    assert.equal(row.locale, 'en')
    const start = i - (i % size)
    const hrefs = []
    let text = ''
    const bold = []
    function visit(node) {
      text += node.text ?? ''
      for (const mark of node.marks ?? []) {
        if (mark.type === 'link') hrefs.push(mark.attrs.href)
        if (mark.type === 'bold') bold.push(node.text)
      }
      for (const child of node.content ?? []) visit(child)
    }
    visit(row.content_json)
    assert.equal(text, row.title + 'Look up topic ' + i + ' – café.Next and Previous.')
    assert.deepEqual(bold, ['topic ' + i])
    assert.equal(hrefs.length, 2)
    for (const [index, step] of [1, size - 1].entries()) {
      const target = rows[start + ((i + step) % size)]
      assert.equal(hrefs[index], '/hc/en/articles/' + target.url_id + '-' + target.slug)
      links++
    }
    assert.equal(
      row.content,
      `# ${row.title}\n\nLook up **topic ${i}** – café.\n\n[Next](${hrefs[0]}) and [Previous](${hrefs[1]}).`
    )
  }
  return { drafts: rows.length, links }
}

// Read the first and last receipt destinations for each reader through
// the resource API after every batch, including replays, has completed.
export async function checkDestinations(w, samples, reserve, fixture) {
  const results = []
  const seen = new Set()
  for (const [type, { kind, ids, offset, size }] of samples) {
    const article = kind === 'article'
    await reserve(2 * ids.length)
    for (const id of ids) {
      assert.ok(!seen.has(id))
      seen.add(id)
      const { data } = await w.cli([article ? 'articles' : 'posts', 'get', id])
      assert.equal(data.id, id)
      const match = (article ? /^Handbook (\d{6})$/ : /^Feature (\d{6})/).exec(data.title)
      assert.ok(match)
      const n = Number(match[1])
      assert.ok(n >= offset && n < offset + size, 'Target belongs to a different batch')
      if (article) {
        assert.equal(data.publishedAt, null)
        assert.equal(data.locale, 'en')
        const [row] = await w.sql`select content from kb_articles where position = ${n}`
        assert.equal(data.content, row.content)
      } else {
        const entry = fixture(n)
        assert.equal(data.boardId, w.boardId)
        assert.equal(data.title, entry.title)
        assert.equal(data.content, entry.content)
        assert.equal(data.authorName, entry.author_name)
        assert.equal(data.authorEmail, null)
        assert.equal(data.voteCount, entry.vote_count)
        assert.equal(data.createdAt, entry.created_at)
      }
    }
    results.push({ kind, type, checked: ids.length })
  }
  return results
}

export async function sweep(w, stats, reserve) {
  const { cli, check, sql, boardId, categoryId } = w
  const run = async (label, selection, args, article = false) => {
    await check('Every CLI ID and row matches PostgreSQL in order • ' + label, async () => {
      const expected = await selection()
      assert.ok(expected.length)
      const digest = createHash('sha256')
      const seen = new Set()
      const fields = article ? 'id,title,slug,publishedAt' : 'id,title,voteCount'
      let cursor,
        offset = 0,
        pages = 0,
        segments = 0,
        ms = 0
      do {
        const budget = Math.min(90, Math.ceil((expected.length - offset) / 100))
        await reserve(budget + Number(article))
        const partial = expected.length - offset > budget * 100
        const start = performance.now()
        const result = await cli(
          [
            article ? 'articles' : 'posts',
            'list',
            ...args,
            '--fields',
            fields,
            '--all',
            '--max-pages',
            String(budget),
            '--limit',
            '100',
            ...(cursor ? ['--cursor', cursor] : []),
          ],
          { code: partial ? 11 : 0 }
        )
        ms += Math.round(performance.now() - start)
        const { meta, data, error } = result
        if (partial) assert.equal(error.code, 'incomplete_results')
        assert.equal(meta.pagination.pages, budget)
        assert.equal(meta.pagination.hasMore, partial)
        assert.equal(data.length, Math.min(expected.length - offset, budget * 100))
        cursor = meta.pagination.cursor
        assert.equal(cursor, partial ? data.at(-1).id : null)
        for (const row of data) {
          assert.equal(seen.has(row.id), false)
          seen.add(row.id)
          const e = expected[offset++]
          assert.equal(uuid(row.id), e.id.replaceAll('-', ''))
          assert.equal(row.title, e.title)
          if (article) {
            assert.equal(row.slug, e.slug)
            assert.equal(row.publishedAt, null)
          } else assert.equal(row.voteCount, e.vote_count)
          digest.update(row.title + '\n')
        }
        pages += meta.pagination.pages
        segments++
        await w.checkpoint({ ...stats, reading: { label, offset, pages, segments } })
        console.log('Scale enumeration', label, offset, '/', expected.length)
      } while (cursor)
      assert.equal(seen.size, expected.length)
      stats.sweeps.push({
        label,
        rows: offset,
        pages,
        segments,
        ms,
        titleOrderSha256: digest.digest('hex'),
      })
    })
  }
  await run(
    'votes',
    () =>
      sql`select id,title,vote_count from posts order by vote_count desc,created_at desc,id desc`,
    ['--sort', 'votes']
  )
  await run(
    'newest',
    () => sql`select id,title,vote_count from posts order by created_at desc,id desc`,
    ['--sort', 'newest', '--board', boardId]
  )
  await run('oldest', () => sql`select id,title,vote_count from posts order by created_at,id`, [
    '--sort',
    'oldest',
  ])
  await run(
    'planned in week one',
    () =>
      sql`select p.id,p.title,p.vote_count from posts p join post_statuses s on s.id=p.status_id where s.slug='planned' and p.created_at < '2024-02-08T00:00Z' order by p.created_at desc,p.id desc`,
    ['--status', 'planned', '--from', '2024-02-01', '--to', '2024-02-07']
  )
  await run(
    'drafts',
    () => sql`select id,title,slug from kb_articles order by created_at desc,id desc`,
    ['--status', 'draft', '--category', categoryId],
    true
  )
  await reserve(16)
  await check('Concurrent readers see stable pages and matching counts', async () => {
    const jobs = Array.from({ length: 12 }, (_, i) =>
      cli([
        'posts',
        'list',
        '--sort',
        i % 2 ? 'votes' : 'newest',
        '--limit',
        '100',
        '--fields',
        'id,voteCount',
      ])
    )
    const pages = await Promise.all(jobs)
    for (const [i, p] of pages.entries()) assert.deepEqual(p.data, pages[i % 2].data)
    assert.equal(
      (await cli(['boards', 'list'])).data.find((b) => b.id === boardId).postCount,
      stats.posts
    )
    assert.deepEqual((await cli(['articles', 'list', '--status', 'published'])).data, [])
  })
}
