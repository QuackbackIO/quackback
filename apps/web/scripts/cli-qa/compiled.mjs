import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { importPlan } from './common.mjs'

const execute = promisify(execFile)
const reader = fileURLToPath(new URL('./read-build.ts', import.meta.url))
const hash = (value) => createHash('sha256').update(value).digest('hex')
const projects = ['tiny', 'formatted', 'docusaurus-201', 'docusaurus-210', 'docusaurus-219']
export function compiled(path) {
  return Object.fromEntries(
    projects.map((name, i) => [
      'compiled' + ['tiny', 'formatted', 'first', 'second', 'third'][i],
      (w) => checkBuild(w, resolve(path, name, 'build'), name),
    ])
  )
}
async function checkBuild(w, folder, name) {
  const { cli, check, env, dir, read, file, sql, categoryId, authorId } = w
  const rich = name === 'formatted'
  const n = rich ? 32 : name === 'tiny' ? 2 : 500
  const links = rich || name === 'tiny' ? n : n * 2
  let totals, review, first, runId
  const source = 'docusaurus:qa-' + name
  const input = 'export/articles'
  const flags = ['--from', 'markdown', '--map', 'map.json']
  let conversion
  await check(
    'Collect every generated HTML article, excluding the home page and navigation',
    async () => {
      const command = execute('bun', ['--no-env-file', reader, folder, join(dir, 'export')], {
        env,
        cwd: dir,
        timeout: 180000,
      })
      command.child.stdin.end('https://docs.example.org/docs/\n')
      const { stdout, stderr } = await command
      assert.equal(stderr, '')
      conversion = JSON.parse(stdout)
      review = await read('export/review.json')
      totals = review.stats
      assert.equal(totals.listed, n + 1)
      assert.equal(totals.outside, 1)
      assert.equal(totals.articles, n)
      assert.equal(totals.skipped, 0)
      assert.equal(totals.retained, 0)
      assert.equal(totals.links, links)
      for (const key of [
        'code',
        'media',
        'external',
        'tables',
        'unwrappedLists',
        'disclosures',
        'loweredHeadings',
      ])
        assert.equal(totals[key], rich ? n : 0, key)
      assert.equal(totals.tableCells, rich ? 6 * n : 0)
      assert.equal(new Set(review.articles.map((d) => d.title)).size, n)
      await file('map.json', {
        version: 1,
        source,
        columns: {},
        targetCategoryId: categoryId,
        authorId,
      })
    }
  )
  await check(
    'Preview emits counts only and saves nothing. The private export has identical counts',
    async () => {
      assert.equal(conversion.exit, rich ? 11 : 0)
      assert.deepEqual(conversion.summary, { ...totals, saved: false, needsReview: rich })
    }
  )
  await check('Inspect and plan the generated Markdown as drafts', async () => {
    const { data, meta } = await cli(['import', 'inspect', input, ...flags], { key: null })
    assert.equal(meta.planning.status, 'ready')
    assert.equal(data.inventory.articles, n)
    assert.equal(data.inventory.internalLinks, links)
    assert.equal(data.inventory.codeBlocks ?? 0, totals.code)
    assert.equal(data.inventory.tables ?? 0, totals.tables)
    assert.equal(data.inventory.externalLinks ?? 0, totals.media + totals.external)
    const reviewed = await cli([
      ...importPlan(input, 'map.json', 'plan.json'),
      '--from',
      'markdown',
    ])
    assert.deepEqual(reviewed.data.totals, { rows: n, create: n, unchanged: 0 })
    assert.equal(reviewed.data.destination.visibility, 'draft')
    runId = reviewed.data.planId
  })
  await check('Apply and verify all target IDs', async () => {
    const applied = await cli(['import', 'apply', 'plan.json', '--yes'])
    assert.equal(applied.data.runId, runId)
    first = await cli(['import', 'verify', runId])
    assert.equal(first.meta.matched, n)
    assert.equal(new Set(first.data.records.map((r) => r.targetId)).size, n)
  })
  await check(
    'Replay through the Docusaurus reader and recover exactly the same draft IDs',
    async () => {
      const next = await cli([
        ...importPlan(input, 'map.json', 'again.json'),
        '--from',
        'docusaurus',
      ])
      assert.deepEqual(next.data.totals, { rows: n, create: 0, unchanged: n })
      const replay = await cli(['import', 'apply', 'again.json', '--yes'])
      const check = await cli(['import', 'verify', replay.data.runId])
      assert.equal(check.meta.matched, n)
      const ids = first.data.records.map((r) => r.targetId).sort()
      assert.deepEqual(check.data.records.map((r) => r.targetId).sort(), ids)
      const list = await cli([
        'articles',
        'list',
        '--status',
        'draft',
        '--limit',
        '100',
        '--all',
        '--max-pages',
        '10',
        '--fields',
        'id,title,slug,publishedAt',
      ])
      assert.deepEqual(list.data.map((r) => r.id).sort(), ids)
      assert.deepEqual(
        list.data.map((r) => r.title).sort(),
        review.articles.map((a) => a.title).sort()
      )
      assert.deepEqual((await cli(['articles', 'list', '--status', 'published'])).data, [])
    }
  )
  await check(
    'Compare titles, code, tables, images as links, external URLs and all rewritten targets with storage',
    async () => {
      const rows =
        await sql`select title,url_id,locale,slug,published_at,content_json from kb_articles`
      assert.equal(rows.length, n)
      const titles = new Map(rows.map((r) => [r.title, r]))
      const byFile = new Map(review.articles.map((r) => [r.file, titles.get(r.title)]))
      for (const d of review.articles) {
        const stored = byFile.get(d.file)
        assert.ok(stored)
        assert.equal(stored.published_at, null)
        assert.equal(stored.locale, 'en')
        const code = [],
          hrefs = new Set(),
          heads = []
        let tables = 0,
          cells = 0
        function visit(node) {
          if (node.type === 'codeBlock') code.push((node.content ?? []).map((p) => p.text).join(''))
          if (node.type === 'heading') heads.push((node.content ?? []).map((p) => p.text).join(''))
          if (node.type === 'table') tables++
          if (node.type === 'tableCell' || node.type === 'tableHeader') cells++
          for (const m of node.marks ?? []) if (m.type === 'link') hrefs.add(m.attrs.href)
          for (const child of node.content ?? []) visit(child)
        }
        visit(stored.content_json)
        assert.deepEqual(code.map(hash), d.code)
        assert.equal(tables, d.tables)
        if (rich) {
          const number = Number(d.title.split(' ').at(-1))
          assert.deepEqual(code, ['function sample' + number + '() {\n  return "<value>"\n}'])
          assert.equal(cells, 6)
          assert.ok(heads.includes('Review'))
          assert.ok(hrefs.has('https://images.example.org/guide-' + number + '.png'))
          assert.ok(hrefs.has('https://example.org/guide/' + number))
        }
        for (const link of d.links) {
          const r = byFile.get(link.file)
          if (rich) assert.equal(link.anchor, 'review')
          const target =
            '/hc/en/articles/' + r.url_id + '-' + r.slug + (link.anchor ? '#' + link.anchor : '')
          assert.ok(hrefs.has(target))
        }
        assert.equal(hrefs.size, d.links.length + d.media.length + d.external.length)
      }
    }
  )
  return {
    project: name,
    stats: totals,
    previewExit: conversion?.exit,
    readers: ['markdown', 'docusaurus'],
  }
}
