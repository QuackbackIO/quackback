import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const inspect = ['import', 'inspect', 'manual']
const plan = ['import', 'plan', 'manual', '--map', 'map.json', '--out', 'plan.json']
const map = {
  version: 1,
  source: 'docs:example',
  columns: {},
  targetCategoryId: id('kb_category'),
  authorId: id('principal'),
}

test('one offline check locates every kind of static page blocker without copying the content', async (t) => {
  const { file, cli, cwd } = await sandbox(t)
  await file('manual/a.md', '---\ntitle: Intro\n---\n# Intro\n\n<b>private text</b>')
  await file('manual/b.md', '# Images\n![Customer](example.png)')
  await file('manual/c.md', '# Attachments\n\n[Private label](attachment.pdf)')
  await file('manual/example.png', 'synthetic image')
  await file('manual/attachment.pdf', 'synthetic attachment')
  const { env, calls } = await mock(t, () => assert.fail('Unexpected request'))
  const checked = await cli([...inspect, '--report', 'check.json'], { env })
  const { data, meta } = checked
  assert.equal(meta.planning.status, 'needs_review')
  assert.equal(meta.offline, true)
  assert.deepEqual(data.readiness, { unit: 'articles', ready: 0, review: 3, blocked: 0 })
  assert.deepEqual(data.issues.map((i) => [i.code, i.file, i.line]).sort(), [
    ['local_image', 'b.md', 2],
    ['raw_html', 'a.md', 6],
    ['unmapped_link', 'c.md', 3],
  ])
  assert.deepEqual(
    meta.planning.blockers.map((b) => b.code),
    ['article_images', 'article_links', 'article_markup']
  )
  const saved = await readFile(join(cwd, 'check.json'), 'utf8')
  assert.deepEqual(JSON.parse(saved).meta.planning, meta.planning)
  assert.doesNotMatch(saved, /private text|attachment.pdf|example.png|Private label|Customer/)
  const human = await cli([...inspect, '--human'], { env })
  assert.match(human.stdout, /a.md.*line 6/)
  assert.match(human.stdout, /b.md.*line 2/)
  assert.match(human.stdout, /c.md.*line 3/)
  await file('map.json', JSON.stringify(map))
  const stop = await cli(plan, { env, code: 1 })
  assert.equal(stop.error.code, 'unsupported_selection')
  assert.deepEqual(stop.meta.planning.blockers, meta.planning.blockers)
  assert.deepEqual(stop.data.issues, data.issues)
  await assert.rejects(access(join(cwd, 'plan.json')))
  assert.equal(calls.length, 0)
})

test('opening and closing MDX tags share a single component warning per page', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('manual/a.mdx', '# Guide\n\n<Note>Example</Note>\n')
  await file('manual/b.mdx', '# Intro\n\n<Note>\n\nExample\n\n</Note>\n')
  await file(
    'manual/c.mdx',
    '# Steps\n\n<Steps>\n\n  <Step title="One">\n\n  Text\n\n  </Step>\n\n</Steps>'
  )
  await file('manual/d.mdx', '# Guide\n\nOne unmatched ` then <Info>text</Info>')
  const { data } = await cli(inspect)
  assert.equal(data.issueCounts.unsupported_component, 5)
  assert.equal(data.issueCounts.raw_html, undefined)
  assert.equal(data.readiness.review, 4)
})

test('paired inline HTML uses one location and an HTML inventory stays inspection only', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('manual/start.md', '# Intro\n\nGo <b>here</b>.')
  assert.equal((await cli(inspect)).data.issueCounts.raw_html, 1)
  await file('site.html', '<title>Home</title><article><h1>Title</h1><p>Content</p></article>')
  await file('map.json', JSON.stringify(map))
  const expected = await cli(['import', 'inspect', 'site.html'])
  const stopped = await cli(['import', 'plan', 'site.html', ...plan.slice(3)], { code: 1 })
  assert.equal(expected.meta.planning.status, 'inventory_only')
  assert.deepEqual(stopped.meta.planning, expected.meta.planning)
})

test('located warnings preserve the first hard error and are capped independently of counts', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('manual/a.md', '# Images\n![Photo](photo.png)\n[Download](terms.pdf)')
  await file('manual/photo.png', 'synthetic image')
  await file('manual/terms.pdf', 'synthetic attachment')
  await file('manual/many.md', '# Notes\n\n' + '<i>text</i>\n\n'.repeat(105) + '[Bad](absent.md)')
  const { data, meta, error } = await cli(inspect, { code: 1 })
  assert.equal(meta.planning.status, 'blocked')
  assert.ok(meta.planning.blockers.some((b) => b.code === 'article_markup'))
  assert.equal(error.issueCode, 'broken_link')
  assert.equal(data.issues[0].code, 'broken_link')
  assert.equal(data.issueCounts.raw_html, 105)
  assert.equal(data.issues.length, 100)
  assert.equal(data.issuesTruncated, true)
  assert.ok(data.issues.some((i) => i.code === 'local_image' && i.line === 2))
  assert.ok(data.issues.some((i) => i.code === 'unmapped_link' && i.line === 3))
  assert.equal(data.readiness.blocked, 1)
  assert.equal(data.readiness.review, 1)
})

test('a remote conversion error points to the local article in the order sent for review', async (t) => {
  const { file, cli, cwd } = await sandbox(t)
  await file(
    'manual/docs.json',
    JSON.stringify({
      name: 'Manual',
      navigation: { groups: [{ group: 'First', pages: ['z', 'a', 'b'] }] },
    })
  )
  for (const [page, text] of [
    ['a', 'Second'],
    ['b', 'Third'],
    ['z', 'First'],
  ])
    await file('manual/' + page + '.md', '# ' + text + '\n\nBody')
  await file('map.json', JSON.stringify(map))
  let record = 2
  const { env, calls } = await mock(t, ({ url, body }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          principalId: map.authorId,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['write:settings'],
          capabilities: { importDrafts: true },
        },
      })
    assert.equal(url.pathname, '/api/v1/imports/plans')
    assert.deepEqual(
      body.records.map((r) => r.title),
      ['First', 'Second', 'Third']
    )
    assert.doesNotMatch(JSON.stringify(body), /a\.md|b\.md|z\.md|manual\//)
    send(
      {
        error: {
          code: 'IMPORT_CODE',
          message: 'private body',
          details: { record, file: 'server-private.md' },
        },
      },
      400
    )
  })
  const result = await cli(plan, { env, code: 1 })
  assert.equal(result.error.record, 2)
  assert.equal(result.error.file, 'a.md')
  assert.equal(result.error.serverCode, 'IMPORT_CODE')
  assert.match(result.error.hint, /code block.*list or quote/)
  assert.equal(result.error.serverMessage, 'private body')
  assert.equal(result.error.untrusted, true)
  assert.doesNotMatch(JSON.stringify(result), /server-private/)
  const human = await cli([...plan, '--human'], { env, code: 1 })
  assert.match(human.stderr, /record 2.*a\.md/)
  assert.match(human.stderr, /Server \(untrusted\) +private body/)
  assert.doesNotMatch(human.stderr, /server-private/)
  for (record of [4, undefined]) {
    const absent = await cli(plan, { env, code: 1 })
    assert.equal(absent.error.file, undefined)
    assert.doesNotMatch(absent.error.message, /\.md/)
  }
  assert.equal(calls.filter((c) => c.method === 'POST').length, 4)
  await assert.rejects(access(join(cwd, 'plan.json')))
})

test('adjacent comments never hide markup and code examples remain literal', async (t) => {
  const { file, cli } = await sandbox(t)
  await file(
    'manual/one.mdx',
    '# Title\n\n<!-- one --> <!-- <Widget /> -->\n\n```html\n<!-- <Demo /> -->\n```'
  )
  const checked = await cli(inspect)
  assert.equal(checked.meta.planning.status, 'needs_mapping')
  assert.equal(checked.data.inventory.htmlBlocks, undefined)
  await file('manual/two.md', '# More\n\n<!-- hidden --> <b>Visible</b>')
  const blocked = await cli(inspect)
  assert.deepEqual(blocked.data.omissions, [{ file: 'two.md', reasons: ['HTML comment'] }])
})

test('accepting page omissions cannot waive ordinary broken links or unrelated source problems', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('manual/html.html', '<h1>Start</h1>')
  await file('manual/intro.md', '# Intro\n\n[More](missing.md)')
  const checked = await cli([...inspect, '--skip-unsupported-pages'], { code: 1 })
  assert.equal(checked.error.issueCode, 'broken_link')
  assert.deepEqual(checked.data.omissions, [{ file: 'html.html', reasons: ['HTML page'] }])
  assert.equal(checked.data.coverage.skippedPages, 'Accepted with --skip-unsupported-pages.')
})
