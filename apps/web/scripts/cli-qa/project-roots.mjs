import assert from 'node:assert/strict'
import { join } from 'node:path'
import { extraSpace, gitbookSite, projectSample, projects } from './project-samples.mjs'
import { readmeSample, readmeTitles } from './readme-sample.mjs'
import { importPlan } from './common.mjs'
import { packedFixture } from './packed-fixture.mjs'

async function exercise(type, { dir, cli, file, sql, check, categoryId, authorId }) {
  const input = join(dir, 'docs')
  const tree = type === 'readme'
  const gitbook = type === 'gitbook'
  const expectedDigest = tree ? await readmeSample(input) : await projectSample(input, type)
  const titles = tree ? readmeTitles : ['Start', 'Details']
  const links = tree
    ? [
        [0, 1],
        [1, 2],
        [2, 3],
        [5, 0],
      ]
    : type === 'mkdocs'
      ? [
          [0, 1, '#faq-tips-1'],
          [1, 0, '#overview-info'],
        ]
      : [
          [0, 1],
          [1, 0],
        ]
  await packedFixture(input, join(dir, 'docs.zip'))
  const proof = { type }
  await check(
    tree
      ? 'List categories and implicit indexes once'
      : 'Respect the documentation root and keep unrelated files out',
    async () => {
      const scan = async (src) => cli(['import', 'inspect', src], { key: null })
      const folder = await scan('docs')
      assert.equal(folder.data.source.type, type)
      assert.equal(folder.data.inventory.articles, titles.length)
      assert.equal(folder.data.inventory.listedPages, titles.length)
      assert.equal(folder.data.inventory.unlistedPages, 0)
      assert.equal(folder.data.inventory.internalLinks, links.length)
      if (!tree) {
        proof.excluded = folder.data.inventory.excludedPages
        assert.equal(proof.excluded, gitbook ? 2 : 5)
      }
      assert.deepEqual(folder.data.issueCounts, {})
      assert.equal(folder.meta.planning.status, 'needs_mapping')
      const zipped = await scan('docs.zip')
      assert.deepEqual(zipped.data.source, folder.data.source)
      assert.deepEqual(zipped.data.inventory, folder.data.inventory)
      if (tree) assert.equal(folder.data.source.sha256, expectedDigest)
      proof.sha256 = folder.data.source.sha256
    }
  )
  await file('map.json', {
    version: 1,
    source: type + ':workspace',
    columns: {},
    targetCategoryId: categoryId,
    authorId,
  })
  async function transfer(source, out, unchanged) {
    const plan = await cli(importPlan(source, 'map.json', out))
    assert.deepEqual(plan.data.totals, {
      rows: titles.length,
      create: titles.length - unchanged,
      unchanged,
    })
    const applied = await cli(['import', 'apply', out, '--yes'])
    const verified = await cli(['import', 'verify', applied.data.runId])
    assert.equal(verified.meta.matched, titles.length)
    return verified.data.records.map((r) => r.targetId).sort()
  }
  const rows = () =>
    sql`select title,url_id,slug,content,published_at from kb_articles order by position`
  await check(
    'Keep order and exact destinations across the project and its ZIP replay',
    async () => {
      const ids = await transfer('docs', 'plan.json', 0)
      assert.equal(new Set(ids).size, titles.length)
      const drafts = await rows()
      assert.deepEqual(
        drafts.map((r) => r.title),
        titles
      )
      assert.ok(
        drafts.every((row) => row.published_at === null && !row.content.includes('EXCLUDED_BODY'))
      )
      for (const [source, dest, fragment = ''] of links) {
        const r = drafts[dest]
        assert.ok(
          drafts[source].content.includes(
            '](/hc/en/articles/' + r.url_id + '-' + r.slug + fragment + ')'
          )
        )
      }
      proof.verified = ids.length
      proof.links = links.length
      const replay = await transfer('docs.zip', 'again.json', titles.length)
      assert.deepEqual(replay, ids)
      proof.unchanged = replay.length
    }
  )
  if (!tree)
    await check(
      'Refuse changed content under an existing path without replacing drafts',
      async () => {
        const before = await rows()
        const page = gitbook ? 'space/manual/overview.md' : 'manual/index.md'
        await file('docs/' + page, projects[type][page] + '\nChanged body.\n')
        const conflict = await cli(importPlan('docs', 'map.json', 'conflict.json'), { code: 1 })
        assert.equal(conflict.error.code, 'import_source_changed')
        assert.equal(conflict.error.record, 1)
        assert.match(conflict.error.hint, /article path/)
        assert.deepEqual(await rows(), before)
        proof.changedPathRefused = true
      }
    )
  await check('Stop incomplete or ambiguous input before workspace access', async () => {
    if (tree) await file('docs/_order.yaml', '- Guides\n- Examples\n- Missing\n')
    else if (gitbook) await file('docs/gitbook-docs.yaml', gitbookSite + extraSpace)
    else await file('docs/mkdocs.yml', 'site_name: Incomplete\ndocs_dir: ../\n')
    const broken = await cli(['import', 'inspect', 'docs'], { key: null, code: 11 })
    assert.equal(
      broken.data.issueCounts[tree ? 'missing_navigation_page' : 'invalid_documentation_project'],
      1
    )
    assert.equal(broken.meta.planning.status, 'blocked')
    const refusal = await cli(importPlan('docs', 'map.json', 'blocked.json'), {
      key: null,
      code: 11,
    })
    assert.ok(refusal.error)
    assert.equal((await rows()).length, titles.length)
    proof.refused = true
  })
  return proof
}

export const projectRoots = {
  readmetree: (w) => exercise('readme', w),
  gitbookproject: (w) => exercise('gitbook', w),
  mkdocsproject: (w) => exercise('mkdocs', w),
}
