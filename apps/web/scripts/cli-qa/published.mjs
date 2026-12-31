// Run the packed CLI against public examples and one explicit conversion.
// Only reviewed pages are sent to the disposable local server.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, copyFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { importPlan } from './common.mjs'
import { rendered } from './rendered.mjs'
import { packedFixture } from './packed-fixture.mjs'

const exportRoot = 'Export-d2b14fbf-86de-4508-a1b2-6515ff8d7aab/'
export const fixtures = {
  notionmarkdown: {
    n: 278,
    from: 'notion',
    code: 1,
    issue: 'broken_link',
    original: true,
    pages: [
      [
        exportRoot + 'Weekly To-do List 152bb52ee2b58053ad50ffb72303b147.md',
        'Weekly To-do List',
        'Call Mom',
      ],
      [exportRoot + 'Journal 152bb52ee2b580ba808bed6975159f7c.md', 'Journal', 'beautiful weather'],
      [
        exportRoot + 'Project Planner 152bb52ee2b580f1bc1bd5ac36d7f9e3.md',
        'Project Planner',
        'publishing options',
      ],
      [
        exportRoot +
          'Getting Started on Mobile 152bb52ee2b580179846fd78b2b60ea9/Example sub page 25592a85546546a48b02dfa4fb545e1d.md',
        'Example sub page',
        'nest pages',
      ],
    ],
  },
  notionhtml: { n: 4, from: 'notion', issue: 'html_conversion', original: true },
  confluencepage: {
    n: 1,
    from: 'confluence',
    whole: true,
    pages: [['JavaScript_9273401.md', '11. My article : JavaScript', 'Zakladni info']],
  },
  confluence: { n: 5, issue: 'html_conversion' },
  crisp: { n: 1, code: 11, issue: 'missing_body' },
  docusaurus: {
    n: 9,
    issue: 'dynamic_sidebar',
    pages: [
      ['docs/intro.mdx', 'Tutorial Intro', 'creating a new site'],
      ['docs/tutorial-basics/create-a-blog-post.mdx', 'Create a Blog Post', 'blog index page'],
      ['docs/tutorial-basics/create-a-document.mdx', 'Create a Document', 'groups of pages'],
      ['docs/tutorial-basics/deploy-your-site.mdx', 'Deploy your site', 'Jamstack'],
    ],
  },
  fern: {
    n: 12,
    code: 11,
    issue: 'generated_reference',
    pages: [['docs/pages/support.mdx', 'Support', 'Fern Slack community']],
  },
  gitbook: {
    n: 175,
    code: 1,
    issue: 'broken_link',
    pages: [
      ['help/hard-refresh.md', 'How do I hard refresh my browser?', 'CTRL key'],
      [
        'account-management/sso-and-saml/sso-members-vs-non-sso.md',
        'SSO Members vs non-SSO',
        'SAML Identity',
      ],
    ],
  },
  helpscout: { n: 1, status: 'inventory_only', issue: 'check_audience' },
  intercom: { n: 1, code: 11, issue: 'missing_body' },
  mintlify: { n: 2, issue: 'unsupported_component' },
  mintpage: {
    n: 1,
    from: 'mintlify',
    whole: true,
    pages: [['status.mdx', 'Status page', 'operational status']],
  },
  mkdocs: {
    n: 3,
    whole: true,
    pages: [
      ['docs/index.md', 'Unicode Test Documentation 📖', 'Unicode'],
      ['docs/Übersicht.md', 'Übersicht', 'Welcome to MkDocs'],
      ['docs/♪.md', '♪', 'Welcome to MkDocs'],
    ],
  },
  notion: { n: 2, issue: 'excluded_tables' },
  readme: {
    n: 2,
    whole: true,
    pages: [
      ['simple-doc.md', 'This is the document title', 'Body'],
      ['subdir/another-doc.md', 'This is another document title', 'Another body'],
    ],
  },
  zendesk: { n: 2, code: 11, issue: 'missing_body' },
}

const digest = (data) => createHash('sha256').update(data).digest('hex')
async function fingerprint(root) {
  const files = []
  async function walk(path) {
    for (const item of await readdir(join(root, path), { withFileTypes: true })) {
      const name = path ? path + '/' + item.name : item.name
      if (item.isDirectory()) await walk(name)
      else {
        assert.ok(item.isFile())
        files.push(name)
      }
    }
  }
  await walk('')
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const sums = []
  for (const file of files) sums.push(digest(await readFile(join(root, file))) + '  ' + file + '\n')
  return digest(sums.join(''))
}

async function exercise(w, name, root) {
  const { check, cli, file, read, sql } = w
  const dir = join(root, name)
  const {
    n,
    code = 0,
    issue,
    from = name,
    whole = false,
    pages,
    status = code ? 'blocked' : whole ? 'needs_mapping' : 'needs_review',
  } = fixtures[name]
  const lock = JSON.parse(await readFile(new URL('./upstream-lock.json', import.meta.url), 'utf8'))
  const hash = await fingerprint(dir)
  assert.equal(
    hash,
    lock[name],
    'Unexpected sample content. Check upstream revisions and extracted files.'
  )
  const proof = { sample: name, type: from, sha256: hash }
  const flags = ['--from', from]
  const inspect = (path) => ['import', 'inspect', path, ...flags]
  const map = {
    version: 1,
    source: from + ':public-example',
    columns: {},
    authorId: w.authorId,
    targetCategoryId: w.categoryId,
  }
  await file('map.json', map)
  await check(
    'Pinned example and deflated ZIP agree on inventory, issues and readiness',
    async () => {
      const raw = await cli(inspect(dir), { key: null, code })
      assert.equal(raw.data.inventory.articles, n)
      assert.equal(raw.meta.planning.status, status)
      assert.ok(raw.meta.offline && !raw.meta.uploaded)
      if (issue) assert.ok(raw.data.issueCounts[issue])
      if (name === 'gitbook') assert.equal(raw.data.inventory.snippets, 10)
      if (name === 'fern') assert.equal(raw.data.inventory.snippets, 1)
      if (name === 'docusaurus') assert.equal(raw.data.issueCounts.missing_image, undefined)
      const zip = join(w.dir, 'original.zip')
      await packedFixture(dir, zip)
      const archived = await cli(inspect(zip), { key: null, code })
      for (const key of ['inventory', 'readiness', 'source', 'issueCounts'])
        assert.deepEqual(archived.data[key], raw.data[key])
      assert.equal(archived.meta.planning.status, status)
      Object.assign(proof, {
        sourceSha256: raw.data.source.sha256,
        inventory: raw.data.inventory,
        issues: raw.data.issueCounts,
        status,
        code,
      })
    }
  )
  if (fixtures[name].original)
    await check(
      'Original Notion ZIP and inner part auto-detect with the same file digest',
      async () => {
        for (const suffix of ['.zip', '-inner.zip']) {
          const source = resolve(root, '../archives', name + suffix)
          const { data, meta } = await cli(['import', 'inspect', source], { key: null, code })
          assert.equal(data.source.type, 'notion')
          assert.equal(data.source.sha256, proof.sourceSha256)
          assert.deepEqual(data.inventory, proof.inventory)
          assert.equal(data.inventory.indexPages, 1)
          assert.equal(meta.planning.status, status)
          if (name === 'notionmarkdown') assert.equal(data.issueCounts.broken_link, 4)
        }
        proof.original = true
      }
    )
  if (!whole)
    await check('A raw selection requiring review cannot create a server plan', async () => {
      const blocked = await cli([...importPlan(dir, 'map.json', 'never.json'), ...flags], {
        key: null,
        code: code || 1,
      })
      assert.ok(
        ['unsupported_selection', 'validation_failed', 'incomplete_scan'].includes(
          blocked.error.code
        ),
        blocked.error.code
      )
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
      proof.refused = true
    })
  if (!pages) return proof
  const input = whole ? dir : join(w.dir, 'selected')
  if (!whole)
    for (const [path] of pages) {
      const target = join(input, path)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(dir, path), target)
    }
  await check(
    'Reviewed source bytes import into drafts, verify and replay with the same IDs',
    async () => {
      const local = await cli([...inspect(input), '--write-map', 'template.json'], { key: null })
      assert.equal(local.data.inventory.articles, pages.length)
      await file('selected-map.json', { ...(await read('template.json')), ...map })
      const ready = await cli([...inspect(input), '--map', 'selected-map.json'], { key: null })
      assert.equal(ready.meta.planning.status, 'ready', ready.meta.planning.message)
      const count = pages.length
      let original
      let replay = input
      if (name === 'notionmarkdown') {
        // A second Notion download gets a different export root. Moving
        // unchanged pages must not duplicate them in the same namespace.
        replay = join(w.dir, 'moved')
        await mkdir(replay)
        for (const [path] of pages) {
          await copyFile(join(input, path), join(replay, 'Renamed ' + path.slice(-35)))
        }
        proof.moved = pages.length
      }
      if (name === 'confluencepage')
        proof.conversion = 'External HTML to Markdown with markdownify 1.2.2'
      await packedFixture(replay, join(w.dir, 'selected.zip'))
      for (const [source, create, out] of [
        [input, count, 'draft.json'],
        ['selected.zip', 0, 'repeat.json'],
      ]) {
        const { data } = await cli([...importPlan(source, 'selected-map.json', out), ...flags])
        assert.equal(data.destination.visibility, 'draft')
        assert.deepEqual(data.totals, { rows: count, create, unchanged: count - create })
        await cli(['import', 'apply', out, '--yes'])
        const result = await cli(['import', 'verify', data.planId])
        assert.equal(result.meta.matched, count)
        const ids = result.data.records.map((r) => r.targetId).sort()
        if (original) assert.deepEqual(ids, original)
        original = ids
      }
      const stored = await sql`select title,content,published_at from kb_articles`
      assert.equal(stored.length, count)
      for (const [, title, content] of pages) {
        const row = stored.find((r) => r.title === title)
        assert.ok(row, 'Missing expected title ' + title)
        assert.equal(row.published_at, null)
        assert.ok(row.content.includes(content), 'Missing body text for ' + title)
        if (name === 'confluencepage') assert.match(row.content, /tomcatDir/)
      }
      const listed = await cli(['articles', 'list', '--status', 'draft'])
      assert.deepEqual(listed.data.map((x) => x.id).sort(), original)
      proof.verified = count
      proof.selection = pages.map((p) => p[0])
    }
  )
  return proof
}

export function published(directory) {
  const root = resolve(directory)
  return {
    ...Object.fromEntries(
      Object.keys(fixtures).map((name) => ['public' + name, (w) => exercise(w, name, root)])
    ),
    ...rendered(root),
  }
}
