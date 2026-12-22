import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { checkWriteRoute } from './common.mjs'

const url = 'https://docs.example.org/docs/'
async function checkSite(w, adapter, reason) {
  const { cli, read, dir, file, check, sql, authorId, categoryId } = w
  const proof = { adapter, transport: 'saved static responses' }
  await file('web.json', {
    version: 1,
    source: adapter + ':demo',
    authorId,
    targetCategoryId: categoryId,
    columns: {},
  })
  const plan = (out, report) => [
    'import',
    'plan',
    url,
    '--from',
    adapter,
    '--map',
    'web.json',
    '--out',
    out,
    '--report',
    report,
  ]
  const reads = async () => (await readFile(join(dir, 'site-paths.txt'), 'utf8')).trim().split('\n')
  if (reason) {
    await check('Incomplete discovery saves an inventory and cannot create drafts', async () => {
      const { error, meta } = await cli(plan('no.json', 'paths.json'), { code: 11 })
      assert.equal(error.code, 'incomplete_discovery')
      assert.equal(meta.discovery.complete, false)
      assert.equal(meta.discovery.reason, reason)
      const inventory = await read('paths.json')
      assert.deepEqual(meta.discovery, inventory.data)
      await assert.rejects(stat(join(dir, 'no.json')), { code: 'ENOENT' })
      assert.equal((await sql`select count(*)::int n from kb_articles`)[0].n, 0)
      const calls = await reads()
      if (reason === 'robots') assert.deepEqual(calls, ['/robots.txt'])
      assert.ok(calls.length <= 27)
      proof.stopped = reason
    })
    return proof
  }
  let id, paths
  await check(
    'Discover sitemap, navigation, links and a redirect via the website worker',
    async () => {
      const review = await cli(plan('review.json', 'urls.json'))
      const d = review.meta.discovery
      assert.equal(d.adapter, adapter)
      assert.equal(d.complete, true)
      assert.equal(d.sitemap, w.name === 'sitemissing' ? 'missing' : 'read')
      assert.deepEqual((await read('urls.json')).data, d)
      assert.equal(d.pages.filter((p) => p.status === 'draft').length, 3)
      assert.equal(d.pages.filter((p) => p.status === 'redirect').length, 1)
      assert.equal(review.data.totals.create, 3)
      paths = await reads()
      assert.deepEqual([...paths].sort(), [
        '/docs/',
        '/docs/extra',
        '/docs/new',
        '/docs/old',
        '/robots.txt',
        '/sitemap.xml',
      ])
      id = review.data.planId
      Object.assign(proof, { sitemap: d.sitemap, paths: d.pages.length, requests: paths.length })
    }
  )
  if (!id) return proof
  await check('Website audit metadata identifies the route and omits the source URL', () =>
    checkWriteRoute(sql, '/api/v1/imports/websites')
  )
  await check('The server reports the discovery cooldown in seconds', async () => {
    const other = await cli(plan('next.json', 'next-urls.json'), { code: 1 })
    assert.equal(other.error.code, 'rate_limited')
    assert.equal(other.error.retryAfterSeconds, 60)
    assert.deepEqual(await reads(), paths)
  })
  await check(
    'Apply the reviewed snapshot, verify draft targets and reconcile aliases without another fetch',
    async () => {
      assert.equal((await cli(['import', 'apply', 'review.json', '--yes'])).data.runId, id)
      const verify = await cli([
        'import',
        'verify',
        id,
        '--inventory',
        'urls.json',
        '--report',
        'results.json',
      ])
      assert.equal(verify.meta.matched, 3)
      const urls = verify.data.urls
      assert.equal(urls.length, 4)
      assert.ok(urls.every((r) => r.match === 'matched' && r.targetPath))
      assert.equal(
        urls.find((r) => r.redirect).targetPath,
        urls.find((r) => r.sourceUrl === url + 'new').targetPath
      )
      const drafts = (await cli(['articles', 'list', '--status', 'draft'])).data
      assert.deepEqual(drafts.map((d) => d.title).sort(), ['Extra', 'Guide', 'Start'])
      for (const title of ['Start', 'Guide']) {
        const article = drafts.find((d) => d.title === title)
        const target = drafts.find((d) => d.title !== title && d.title !== 'Extra')
        const { data } = await cli(['articles', 'get', article.id])
        assert.equal(data.publishedAt, null)
        assert.ok(data.content.includes(target.slug))
      }
      const bad = await read('urls.json')
      bad.data.pages[0].path = '/docs/renamed'
      await file('changed.json', bad)
      const refused = await cli(['import', 'verify', id, '--inventory', 'changed.json'], {
        code: 1,
      })
      assert.equal(refused.error.code, 'inventory_mismatch')
      assert.deepEqual(await reads(), paths)
      proof.verified = 3
    }
  )
  return proof
}
export const sites = {
  sitewebsite: (w) => checkSite(w, 'website'),
  sitedocusaurus: (w) => checkSite(w, 'docusaurus'),
  sitemintlify: (w) => checkSite(w, 'mintlify'),
  sitemissing: (w) => checkSite(w, 'website'),
  siterobots: (w) => checkSite(w, 'website', 'robots'),
  sitelimit: (w) => checkSite(w, 'website', 'page_limit'),
  siteasset: (w) => checkSite(w, 'website', 'incomplete_pages'),
}
