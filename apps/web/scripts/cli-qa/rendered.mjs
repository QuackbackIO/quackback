import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'

const specifications = JSON.parse(
  readFileSync(new URL('./public-pages.json', import.meta.url), 'utf8')
)
const sha = (value) => createHash('sha256').update(value).digest('hex')

async function example(w, folder, name, live = false) {
  const { cli, check, file, sql, dir, read, authorId, categoryId } = w
  const { url, adapter, title, status } = specifications[name]
  const path = new URL(url).pathname
  const raw = await readFile(join(folder, name + '.html'))
  const actual = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))[name]
  assert.equal(actual.url, url)
  assert.equal(actual.sha256, sha(raw))
  assert.ok(raw.length <= 1024 * 1024)
  if (!live) {
    await file('saved-page.html', raw.toString('utf8'))
    await file('saved-path.txt', path)
  }
  // Only the checked-in public examples can choose a network destination.
  // The manifest supplies comparison data, never an address to fetch.
  const proof = live
    ? { adapter, url, transport: 'live HTTPS', referenceSha256: actual.sha256 }
    : {
        adapter,
        url,
        transport: 'public page HTML, local robots and sitemap',
        sha256: actual.sha256,
        bytes: raw.length,
      }
  let receipt
  const accepted = status === 'draft'
  const titleForCheck = live
    ? 'Check live discovery, robots rules, sitemap and draft eligibility'
    : 'Replay the complete saved HTML through the local website worker'
  await check(titleForCheck, async () => {
    await file('web.json', {
      version: 1,
      source: adapter + ':fixture',
      authorId,
      targetCategoryId: categoryId,
      columns: {},
    })
    const response = await cli(
      [
        'import',
        'plan',
        live ? url : 'https://docs.example.org' + path,
        '--from',
        adapter,
        '--map',
        'web.json',
        '--out',
        'plan.json',
        '--report',
        'discovery.json',
      ],
      { code: accepted ? 0 : 11 }
    )
    const discovery = response.meta.discovery
    assert.equal(discovery.adapter, adapter)
    assert.equal(discovery.complete, accepted)
    assert.deepEqual(discovery, (await read('discovery.json')).data)
    if (live) {
      assert.equal(discovery.sitemap, 'read')
      proof.sitemap = discovery.sitemap
      assert.equal((await sql`select count(*)::int n from kb_articles`)[0].n, 0)
    } else {
      const requests = (await readFile(join(dir, 'site-paths.txt'), 'utf8')).trim().split('\n')
      assert.deepEqual(requests, ['/robots.txt', '/sitemap.xml', path])
    }
    assert.equal(discovery.pages.length, 1)
    assert.equal(discovery.pages[0].path, path)
    assert.equal(discovery.pages[0].status, status)
    proof.status = status
    if (!accepted) {
      assert.equal(response.error.code, 'incomplete_discovery')
      await assert.rejects(stat(join(dir, 'plan.json')), { code: 'ENOENT' })
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
      proof.refused = true
      return
    }
    const { data } = response
    assert.equal(data.totals.create, 1)
    const applied = await cli(['import', 'apply', 'plan.json', '--yes'])
    assert.equal(applied.data.runId, data.planId)
    const result = await cli(['import', 'verify', data.planId, '--inventory', 'discovery.json'])
    assert.equal(result.meta.matched, 1)
    const [stored] = await sql`select title,content,content_json,published_at from kb_articles`
    assert.equal(stored.title, title)
    assert.equal(stored.published_at, null)
    assert.doesNotMatch(stored.content, /Copy page|Ask Assistant|Report incorrect code/)
    const code = []
    function visit(node) {
      if (node.type === 'codeBlock')
        code.push(sha((node.content ?? []).map((n) => n.text).join('')))
      else for (const child of node.content ?? []) visit(child)
    }
    visit(stored.content_json)
    assert.deepEqual(code, actual.code, 'Code block count and line breaks must survive conversion')
    const article = await cli(['articles', 'get', result.data.records[0].targetId])
    assert.equal(article.data.title, title)
    assert.equal(article.data.publishedAt, null)
    if (!live)
      assert.equal(
        (await readFile(join(dir, 'site-paths.txt'), 'utf8')).trim().split('\n').length,
        3
      )
    receipt = data.planId
    proof.verified = 1
    proof.codeBlocks = code.length
  })
  if (live && accepted && proof.verified)
    await check('Reapply the receipt without creating another draft', async () => {
      const replay = await cli(['import', 'apply', 'plan.json', '--yes'])
      assert.equal(replay.data.runId, receipt)
      assert.equal((await sql`select count(*)::int n from kb_articles`)[0].n, 1)
      proof.replayed = true
    })
  return proof
}

export function rendered(root) {
  const dir = resolve(root, '../rendered')
  return Object.fromEntries(
    Object.keys(specifications).map((name) => ['siteexample' + name, (w) => example(w, dir, name)])
  )
}

// No site fixture preload for this opt-in suite. The production server
// reads the public URL using the same path and request limits as normal.
export function livePublic(folder) {
  return Object.fromEntries(
    Object.keys(specifications).map((name) => [
      'live' + name,
      (w) => example(w, resolve(folder), name, true),
    ])
  )
}
