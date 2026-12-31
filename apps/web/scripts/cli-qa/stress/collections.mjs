// A synthetic HTML boundary test. No vendor build, remote asset or saved customer page.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { uuid } from '../common.mjs'

const execute = promisify(execFile)
const reader = fileURLToPath(new URL('../read-build.ts', import.meta.url))
const origin = 'https://docs.example.org'
const address = (i) => '/docs/chapter-' + (i % 3) + '/entry-' + i + '/'
const heading = (i) => 'Getting started ' + i
const program = (id, i) => 'function step' + i + '() {\n  return "<' + id + '> & <next>"\n}'
const outside = (id, i) => 'https://example.org/' + id + '/guide-' + i
const picture = (id, i) => 'https://images.example.org/' + id + '/guide-' + i + '.png'

function page(id, i, next) {
  const href = address(next) + '#review'
  const example = program(id, i)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return `<!doctype html><html lang="en"><body>
    <nav>Ignore navigation</nav><main><article><div class="theme-doc-markdown markdown">
      <header><h1>${heading(i)}</h1></header>
      <p>Collection ${id} · Café ${i}. Next <a href="${href}">see <code>step_${next}</code></a>.</p>
      <h2 id="chapter">Chapter</h2><h3 id="notes">Notes</h3><h4 id="review">Review</h4>
      <ol><li><p>Read this sample.</p><pre><code class="language-js">${example}</code></pre></li>
        <li>Keep the spacing.</li></ol>
      <details><summary>Values for ${id}</summary><div>Preserve <code>key_${i}</code>.</div></details>
      <table><thead><tr><th>Column</th><th>Value</th></tr></thead>
        <tbody><tr><td>Page ${i}</td><td>${id}</td></tr></tbody></table>
      <p><img alt="Diagram ${i}" src="${picture(id, i)}"><a href="${outside(id, i)}">Example</a></p>
    </div></article></main><footer>Ignore footer</footer></body></html>`
}

async function render(ctx, id, size) {
  const { dir, file, env, signal, phase } = ctx
  phase('synthetic HTML')
  const base = id + '-site'
  const paths = Array.from({ length: size }, (_, i) => address(i))
  for (const [i, path] of paths.entries()) {
    await mkdir(join(dir, base + path), { mode: 0o700, recursive: true })
    await file(base + path + 'index.html', page(id, i, (i + 1) % size))
  }
  const sitemap = ['/', ...paths.reverse()]
    .map((path) => '<url><loc>' + origin + path + '</loc></url>')
    .join('')
  await file(
    base + '/sitemap.xml',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + sitemap + '</urlset>'
  )
  phase('static exporter')
  const cmd = execute('bun', ['--no-env-file', reader, join(dir, base), join(dir, id)], {
    cwd: dir,
    env,
    timeout: 180000,
    signal,
  })
  cmd.child.stdin.end(origin + '/docs/\n')
  const { stdout, stderr } = await cmd
  assert.equal(stderr, '', 'export diagnostics')
  const result = JSON.parse(stdout)
  assert.equal(result.exit, 11, 'rich pages require review')
  const { summary } = result
  assert.equal(summary.saved, false, 'preview makes no files')
  assert.equal(summary.outside, 1, 'home page excluded')
  assert.equal(summary.skipped, 0, 'all in-scope documents processed')
  assert.equal(summary.retained, 0, 'no unresolved target')
  for (const field of ['articles', 'links', 'code', 'tables', 'disclosures', 'media', 'external']) {
    assert.equal(summary[field], size, 'unexpected count for ' + field)
  }
}

async function review(ctx, entry, n, again) {
  const { phase, cli } = ctx
  const { id } = entry
  const kind = again ? 'docusaurus' : 'markdown'
  const out = id + '-' + kind + '.json'
  const flags = [id + '/articles', '--from', kind, '--map', id + '-map.json']
  if (!again) {
    phase('section inventory')
    const { data, meta } = await cli(['import', 'inspect', ...flags], { key: null })
    assert.equal(meta.uploaded, false)
    assert.equal(meta.planning.status, 'ready')
    for (const key of ['articles', 'internalLinks', 'codeBlocks', 'tables']) {
      assert.equal(data.inventory[key], n, 'wrong inventory for ' + key)
    }
    assert.equal(data.inventory.externalLinks, 2 * n)
  }
  phase(again ? 'replay across readers' : 'section plan')
  const plan = (await cli(['import', 'plan', ...flags, '--out', out])).data
  assert.deepEqual(
    plan.totals,
    { rows: n, create: again ? 0 : n, unchanged: again ? n : 0 },
    'plan totals'
  )
  assert.equal(plan.destination.visibility, 'draft')
  phase('apply and verify')
  const applied = await cli(['import', 'apply', out, '--yes'])
  assert.equal(applied.data.runId, plan.planId)
  const result = await cli(['import', 'verify', plan.planId])
  assert.equal(result.meta.matched, n, 'record verification')
  assert.equal(result.meta.complete, true)
  const ids = result.data.records.map((r) => r.targetId).sort()
  assert.equal(new Set(ids).size, n)
  if (again) assert.deepEqual(ids, entry.ids, 'replay must preserve target IDs')
  else entry.ids = ids
}

function verifyPage(schema, current, target, id, i, next) {
  assert.equal(current.published_at, null)
  assert.equal(current.locale, 'en')
  const node = schema.nodeFromJSON(current.content_json)
  node.check()
  const text = node.textContent
  assert.ok(
    text.includes('Collection ' + id + ' · Café ' + i),
    'right document despite duplicate title'
  )
  assert.ok(text.includes('key_' + i), 'disclosure body')
  assert.doesNotMatch(text, /Ignore navigation|Ignore footer/, 'no surrounding site furniture')
  const links = new Set()
  const samples = []
  const heads = []
  let cells = 0
  node.descendants((child) => {
    if (child.type.name === 'codeBlock') samples.push(child.textContent)
    if (child.type.name === 'heading') heads.push(child.textContent)
    if (['tableCell', 'tableHeader'].includes(child.type.name)) cells++
    for (const mark of child.marks) if (mark.type.name === 'link') links.add(mark.attrs.href)
  })
  assert.equal(cells, 4, 'table structure')
  assert.ok(heads.includes('Review'), 'anchor text')
  assert.ok(text.includes('step_' + next), 'linked label')
  assert.deepEqual(samples, [program(id, i)], 'code block sample')
  const link = '/hc/en/articles/' + target.url_id + '-' + target.slug + '#review'
  assert.deepEqual(
    links,
    new Set([link, picture(id, i), outside(id, i)]),
    'correct section and anchor'
  )
}

export async function collectionImport(ctx, schema) {
  const { seed, phase, sql, cli, write, file, authorId } = ctx
  const n = [2, 13, 46, 100, 251, 500][(seed - 1) % 6]
  const sections = []
  const parents = new Set()
  const create = (name, slug, ...more) =>
    write('categories', 'create', '--name', name, '--slug', slug, '--is-public', 'false', ...more)
  for (const group of ['blue', 'green']) {
    phase('private collection')
    const root = await create('Collection ' + group, group)
    parents.add(root.id)
    for (const name of ['basics', 'advanced']) {
      const id = group + '-' + name
      const category = await create(name, id, '--parent', root.id)
      const entry = { id, category: category.id, parent: root.id }
      sections.push(entry)
      await render(ctx, id, n)
      await file(id + '-map.json', {
        version: 1,
        source: 'docusaurus:' + id,
        columns: {},
        targetCategoryId: category.id,
        authorId,
      })
      await review(ctx, entry, n, false)
    }
  }
  for (const entry of sections.slice().reverse()) await review(ctx, entry, n, true)
  phase('categories and visibility')
  const plain = (value) => value.replaceAll('-', '')
  const categories = new Map(
    (await sql`select id,parent_id,is_public from kb_categories`).map((row) => [plain(row.id), row])
  )
  assert.equal(parents.size, 2)
  assert.equal(new Set(sections.map((s) => s.category)).size, 4)
  for (const id of parents) {
    assert.equal(categories.get(uuid(id))?.is_public, false)
    assert.equal(categories.get(uuid(id))?.parent_id, null)
  }
  const drafts = await sql`
    select id,title,category_id,slug,url_id,content_json,published_at,locale
    from kb_articles
  `
  assert.equal(drafts.length, sections.length * n, 'one unique row per input')
  assert.equal(new Set(drafts.map((r) => r.title)).size, n, 'all titles overlap')
  assert.deepEqual((await cli(['articles', 'list', '--status', 'published'])).data, [])
  for (const section of sections) {
    assert.equal(categories.get(uuid(section.category))?.is_public, false)
    assert.equal(plain(categories.get(uuid(section.category)).parent_id), uuid(section.parent))
    const list = await cli([
      'articles',
      'list',
      '--category',
      section.category,
      '--status',
      'draft',
      '--all',
      '--limit',
      '100',
      '--max-pages',
      '10',
      '--fields',
      'id,title',
    ])
    assert.deepEqual(list.data.map((r) => r.id).sort(), section.ids, 'section listing')
    phase('stored editor content')
    const selected = drafts.filter((r) => plain(r.category_id) === uuid(section.category))
    assert.deepEqual(
      selected.map((r) => plain(r.id)).sort(),
      section.ids.map(uuid).sort(),
      'section storage'
    )
    const byTitle = new Map(selected.map((r) => [r.title, r]))
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n
      verifyPage(schema, byTitle.get(heading(i)), byTitle.get(heading(next)), section.id, i, next)
    }
  }
  return {
    collections: parents.size,
    titles: n,
    sections: sections.length,
    drafts: drafts.length,
    links: drafts.length * 3,
    replayed: drafts.length,
  }
}
