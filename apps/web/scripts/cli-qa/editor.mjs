import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { importPlan } from './common.mjs'

function descendants(node, type) {
  const result = []
  function visit(n) {
    if (n.type === type) result.push(n)
    for (const child of n.content ?? []) visit(child)
  }
  visit(node)
  return result
}

// Compare the stored editor content and the public API projection independently.
// Idempotent verification by itself cannot detect damage on the first import.
export async function editor(w) {
  const { cli, sql, file, categoryId, authorId, check } = w
  await file('map.json', {
    version: 1,
    source: 'markdown:editor',
    targetCategoryId: categoryId,
    authorId,
    columns: {},
  })
  await mkdir(join(w.dir, 'articles'))
  await file(
    'articles/start.md',
    '# Quick guide\n\n[Read](steps.md#reportingtools)\n\n[Read again](steps.md#overview-1)\n\n[Read last](steps.md#overview-1-1)\n'
  )
  await file(
    'articles/steps.md',
    [
      '# Steps',
      '',
      '[Jump](#reportingtools)',
      '',
      '#### Reporting/Tools',
      '',
      '1. Sample',
      '',
      '   ```text',
      '   alpha',
      '   \tbeta',
      '   ```',
      '',
      '2. Done',
      '',
      '```md',
      '###### this is code',
      '```',
      '',
      '## Overview',
      '',
      '##### Overview',
      '',
      '###### Overview-1',
      '',
    ].join('\r\n')
  )
  const flags = ['--from', 'markdown']
  const plan = (out) => [...importPlan('articles', 'map.json', out), ...flags]
  await check('Explain deep headings during local inspection, ignoring code examples', async () => {
    const { data, meta } = await cli(
      ['import', 'inspect', 'articles', '--map', 'map.json', ...flags],
      { key: null }
    )
    assert.equal(meta.planning.status, 'ready')
    assert.equal(data.inventory.loweredHeadings, 3)
    assert.equal(data.issueCounts.heading_depth, 1)
    assert.equal(data.inventory.codeBlocks, 2)
  })
  let run
  await check('Review, apply and verify the linked drafts', async () => {
    const { data } = await cli(plan('plan.json'))
    assert.deepEqual(data.totals, { rows: 2, create: 2, unchanged: 0 })
    const {
      data: { runId },
    } = await cli(['import', 'apply', 'plan.json', '--yes'])
    run = runId
    assert.equal((await cli(['import', 'verify', run])).meta.matched, 2)
  })
  const rows =
    await sql`select id,content,content_json,slug,url_id,title,published_at from kb_articles order by title`
  await check(
    'Check code tabs, deep headings, duplicate anchors and same-page jumps in storage',
    async () => {
      assert.equal(rows.length, 2)
      assert.ok(rows.every((row) => row.published_at === null))
      const [origin, target] = rows
      assert.deepEqual(
        descendants(target.content_json, 'codeBlock').map((node) =>
          node.content.map((child) => child.text).join('')
        ),
        ['alpha\n\tbeta', '###### this is code']
      )
      assert.deepEqual(
        descendants(target.content_json, 'heading').map((node) => node.attrs.level),
        [1, 3, 2, 3, 3]
      )
      const root = '/hc/en/articles/' + target.url_id + '-' + target.slug
      for (const fragment of ['reporting-tools', 'overview-2', 'overview-1'])
        assert.ok(origin.content.includes('](' + root + '#' + fragment + ')'))
      assert.ok(target.content.includes('](#reporting-tools)'))
    }
  )
  await check(
    'Read the projected draft through the CLI, then replay without creating or publishing',
    async () => {
      const [origin, target] = rows
      for (const row of [origin, target]) {
        const id = (await cli(['articles', 'list', '--status', 'draft'])).data.find(
          (article) => article.title === row.title
        ).id
        const { data } = await cli(['articles', 'get', id])
        assert.equal(data.content, row.content)
        assert.equal(data.publishedAt, null)
      }
      assert.deepEqual((await cli(plan('replay.json'))).data.totals, {
        rows: 2,
        create: 0,
        unchanged: 2,
      })
      assert.equal((await cli(['import', 'verify', run])).meta.matched, 2)
    }
  )
  return { articles: 2, blocks: 2, fragments: 4 }
}
