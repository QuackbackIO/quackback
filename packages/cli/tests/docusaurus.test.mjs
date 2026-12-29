import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mock, sandbox } from './helpers.mjs'

const id = (type) => type + '_01h455vb4pex5vsknk084sn02q'
const mapping = {
  version: 1,
  source: 'docusaurus:manual',
  columns: {},
  targetCategoryId: id('kb_category'),
  authorId: id('principal'),
}
const inspect = ['import', 'inspect', 'manual', '--map', 'map.json']
const plan = ['import', 'plan', 'manual', '--map', 'map.json', '--out', 'review.json']
async function workspace(t) {
  const files = await sandbox(t)
  await files.file('manual/docusaurus.config.ts', 'throw Error("do not run")')
  await files.file('map.json', JSON.stringify(mapping))
  const api = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          principalId: mapping.authorId,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['write:settings'],
          capabilities: { importDrafts: true },
        },
      })
    assert.equal(url.pathname, '/api/v1/imports/plans')
    send({ error: { code: 'IMPORT_CODE' } }, 400)
  })
  return { ...files, ...api }
}

test('Docusaurus separates sidebar IDs, default URLs and physical paths without changing source keys', async (t) => {
  const { file, cli, env, calls } = await workspace(t)
  const guide = [
    'start',
    'guides/configuration',
    'guides/relative',
    'guides/index',
    'guides/3.10-notes',
    '07-keep',
  ]
  await file('manual/sidebars.json', JSON.stringify({ guide }))
  const targets = [
    '/docs/install',
    '/docs/guides/use',
    '/docs/guides/',
    '/docs/guides/3.10-notes',
    '/docs/07-keep',
    './01-guides/02-setup.md',
  ]
  await file(
    'manual/docs/00-start.md',
    '# Start\n\n' + targets.map((url) => '[Next](' + url + ')').join('\n\n')
  )
  await file(
    'manual/docs/01-guides/02-setup.md',
    '---\nid: configuration\nslug: /install\n---\n# Install'
  )
  await file('manual/docs/01-guides/relative.md', '---\nslug: use\n---\n# Use')
  await file('manual/docs/01-guides/index.md', '# Category')
  await file('manual/docs/01-guides/3.10-notes.md', '# Release')
  await file('manual/docs/07-keep.md', '---\nparse_number_prefixes: false\n---\n# Keep')
  await file('manual/docs/_secret.mdx', '<Interactive />')
  await file('manual/docs/01-guides/_snippets/part.md', '# Part')
  const result = await cli(inspect, { env })
  assert.equal(calls.length, 0)
  assert.equal(result.meta.planning.status, 'ready')
  assert.equal(result.data.inventory.listedPages, 6)
  assert.equal(result.data.inventory.articles, 6)
  assert.equal(result.data.inventory.snippets, 2)
  assert.equal(result.data.issueCounts.docusaurus_partial, 2)
  assert.equal(result.data.issueCounts.unsupported_component, undefined)
  assert.equal(result.data.inventory.internalLinks, 6)
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  assert.deepEqual(
    records.map((r) => r.title),
    ['Start', 'Install', 'Use', 'Category', 'Release', 'Keep']
  )
  assert.equal(
    records[1].id,
    createHash('sha256')
      .update(JSON.stringify([null, null, 'configuration']))
      .digest('hex')
  )
  assert.deepEqual(
    records[0].links,
    targets.map((url, i) => ({ url, target: records[[1, 2, 3, 4, 5, 1][i]].id }))
  )
})

test('Docusaurus checks the full path of partials outside the site', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('manual/website/docusaurus.config.js', 'module.exports = {}')
  await file('manual/website/docs/start.md', '# Start')
  await file('manual/docs/api_reference.md', '# API')
  await file('manual/docs/_intro.md', 'Intro')
  const { data, meta } = await cli(inspect.slice(0, 3))
  assert.equal(data.inventory.snippets, 1)
  assert.equal(
    data.issues.find((item) => item.code === 'docusaurus_partial').file,
    'docs/_intro.md'
  )
  assert.deepEqual(data.omissions, [{ folder: 'docs', pages: 1 }])
  assert.equal(meta.planning.status, 'needs_review')
})

test('skipped versions and translations do not change the selected language', async (t) => {
  const { file, cli } = await workspace(t)
  await file('manual/docs/start.md', '# Start')
  await file('manual/versioned_docs/version-1/old.mdx', '<Demo />')
  await file('manual/i18n/fr/start.md', '# Guide\n\n![Shot](shot.png)')
  const { data, meta } = await cli([...inspect, '--skip-unsupported-pages'])
  assert.equal(data.inventory.versionFolders, 0)
  assert.equal(data.inventory.explicitLocales, 0)
  assert.equal(data.issueCounts.version_folder, undefined)
  assert.equal(data.issueCounts.mixed_locales, undefined)
  assert.equal(meta.planning.status, 'ready')
})

test('a kept Docusaurus page wins its route and sidebar ID over a skipped sibling', async (t) => {
  const { file, cli } = await workspace(t)
  await file('manual/docs/start.md', '# Start\n\n[Guide](/docs/guide)')
  await file('manual/docs/guide.md', '# Guide')
  await file('manual/docs/guide.mdx', '<Demo />')
  await file('manual/sidebars.json', JSON.stringify({ docs: ['start', 'guide'] }))
  const { data, meta } = await cli([...inspect, '--skip-unsupported-pages'])
  assert.equal(data.inventory.listedPages, 2)
  assert.equal(meta.planning.status, 'ready')
})

test('a nested Docusaurus ID is local to its folder and is distinct from the slug', async (t) => {
  const { file, cli } = await workspace(t)
  await file('manual/docs/setup/first.md', '---\nid: quick\n---\n# First')
  await file(
    'manual/docs/setup/second.md',
    '---\nslug: /new\n---\n# Second\n\n[First](/docs/setup/quick)'
  )
  await file('manual/sidebars.json', JSON.stringify({ start: ['quick', 'new'] }))
  const bad = await cli(inspect, { code: 11 })
  assert.equal(bad.data.issueCounts.missing_navigation_page, 2)
  await file('manual/sidebars.json', JSON.stringify({ start: ['setup/quick', 'setup/second'] }))
  const good = await cli(inspect)
  assert.equal(good.data.inventory.listedPages, 2)
  assert.equal(good.meta.planning.status, 'ready')
})

test('Docusaurus stops before staging an untagged default page together with one translation', async (t) => {
  const { file, cli, env, calls } = await workspace(t)
  await file('manual/docs/start.md', '# Start')
  const translated = 'i18n/fr/docusaurus-plugin-content-docs/current/start.md'
  await file('manual/' + translated, '# Début')
  const result = await cli(inspect, { env })
  assert.equal(result.data.inventory.explicitLocales, 1)
  assert.equal(result.meta.planning.status, 'needs_review')
  assert.equal(result.data.issues.find((i) => i.code === 'mixed_locales').file, translated)
  const blocked = await cli(plan, { env, code: 1 })
  assert.ok(blocked.meta.planning.blockers.some((b) => b.code === 'article_versions'))
  assert.equal(calls.length, 0)
})

test('relative page links use the rendered Docusaurus folder while file links stay physical', async (t) => {
  const { cli, file, env, calls } = await workspace(t)
  await file('manual/docs/01-guides/intro.md', '# Intro\n\n[Setup](./setup) [More](./next)')
  await file('manual/docs/01-guides/setup.md', '# Setup')
  await file('manual/docs/01-guides/02-next.md', '# More')
  await file(
    'manual/docs/01-guides/overview.md',
    '---\nslug: /overview\n---\n# Overview\n\n[Home](./setup) [Source](./setup.md)'
  )
  await file('manual/docs/setup.md', '# Top')
  await file(
    'manual/docs/02-keep/start.md',
    '---\nparse_number_prefixes: false\n---\n# Unstripped\n\n[More](./next)'
  )
  await file('manual/docs/02-keep/next.md', '---\nparse_number_prefixes: false\n---\n# Preserved')
  const check = await cli(inspect)
  assert.equal(check.meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  const page = (title) => records.find((r) => r.title === title)
  assert.deepEqual(page('Intro').links, [
    { url: './setup', target: page('Setup').id },
    { url: './next', target: page('More').id },
  ])
  assert.deepEqual(page('Overview').links, [
    { url: './setup', target: page('Top').id },
    { url: './setup.md', target: page('Setup').id },
  ])
  assert.deepEqual(page('Unstripped').links, [{ url: './next', target: page('Preserved').id }])
  await file('manual/docs/01-guides/intro.md', '# Intro\n\n[Wrong](/docs/01-guides/setup)')
  const bad = await cli(inspect, { code: 1 })
  assert.equal(bad.data.issueCounts.broken_link, 1)
})

test('a generated Docusaurus category does not add fictitious sidebar IDs', async (t) => {
  const { file, cli } = await workspace(t)
  await file('manual/docs/first.md', '# First')
  await file(
    'manual/sidebars.json',
    JSON.stringify({
      start: [
        {
          type: 'category',
          label: 'Start',
          link: { type: 'generated-index', title: 'Guide contents', slug: '/guide' },
          items: ['first'],
        },
      ],
    })
  )
  const result = await cli(inspect)
  assert.equal(result.data.inventory.listedPages, 1)
  assert.equal(result.data.inventory.generatedIndexes, 1)
  assert.match(result.data.coverage.indexPages, /Generated navigation/)
  assert.equal(result.data.issueCounts.missing_navigation_page, undefined)
  assert.equal(result.meta.planning.status, 'ready')
})

test('Docusaurus titles omit explicit heading IDs but retain the source markup and literal code', async (t) => {
  const { file, cli, env, calls } = await workspace(t)
  const content = '# Agent setup {#install}\n\n:::note\nRead first.\n:::\n'
  await file('manual/docs/setup.md', content)
  await file(
    'manual/docs/literal.md',
    '# Example `{#id}`\n\n[Help](/docs/setup#install)\n\n~~~\n:::note\n~~~'
  )
  const checked = await cli(inspect)
  assert.equal(checked.data.inventory.admonitions, 1)
  assert.equal(checked.data.issueCounts.heading_id, 1)
  const marker = checked.data.issues.find((i) => i.code === 'heading_id')
  assert.equal(marker.file, 'docs/setup.md')
  assert.equal(marker.line, 1)
  assert.match(marker.message, /draft/i)
  const warning = checked.data.issues.find((i) => i.code === 'admonition')
  assert.equal(warning.file, 'docs/setup.md')
  assert.equal(warning.line, 3)
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  assert.equal(records.find((r) => r.title === 'Agent setup').content, content)
  assert.ok(records.some((r) => r.title === 'Example {#id}'))
})

test('Docusaurus looks for source links in the page folder, docs and site in order', async (t) => {
  const { file, cli, env, calls } = await workspace(t)
  await file('manual/docs/more/api.md', '# Nearby')
  await file('manual/docs/api.md', '# Top')
  await file('manual/docs/01-guides/02-setup.mdx', '# Setup {#v1.2}')
  const targets = [
    ['api.md', 'Nearby'],
    ['/api.md', 'Top'],
    ['/01-guides/02-setup.mdx#v1.2', 'Setup'],
    ['01-guides/02-setup.mdx', 'Setup'],
    ['/docs/api.md', 'Top'],
    ['@site/docs/api.md', 'Top'],
    ['../api.md', 'Top'],
  ]
  await file(
    'manual/docs/more/intro.md',
    '# Start\n\n' + targets.map(([url]) => '[Read](' + url + ')').join('\n\n')
  )
  const report = await cli(inspect)
  assert.equal(report.meta.planning.status, 'ready')
  assert.equal(report.data.issueCounts.missing_anchor, undefined)
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  const page = (title) => records.find((r) => r.title === title)
  assert.deepEqual(
    page('Start').links,
    targets.map(([url, title]) => ({ url, target: page(title).id }))
  )
  await file('manual/docs/more/intro.md', '# Start\n\n[Wrong](./01-guides/02-setup.mdx)')
  assert.equal((await cli(inspect, { code: 1 })).data.issueCounts.broken_link, 1)
})

test('Material callout and tab warnings skip examples inside code blocks', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/mkdocs.yml', 'site_name: Manual\n')
  await file(
    'docs/docs/setup.md',
    '# Start\n\n!!! note\n    Read me.\n\n=== "Install"\n    Go.\n\n===! "Basic"\n\n===+ "More"\n\n~~~\n!!! hint\n=== "Sample"\n~~~'
  )
  const { data } = await cli(['import', 'inspect', 'docs'])
  assert.equal(data.inventory.admonitions, 1)
  assert.equal(data.inventory.contentTabs, 3)
  assert.equal(data.issues.find((i) => i.code === 'admonition').line, 3)
  assert.equal(data.issues.find((i) => i.code === 'content_tab').line, 6)
})

test('translated heading IDs stay out of titles and excluded project files are not missing', async (t) => {
  const { file, cli, env, calls } = await workspace(t)
  await file('manual/docs/intro.md', '# Start {#初めに}\n\n[Setup](setup.mdx#étape)')
  await file('manual/docs/setup.mdx', '# Setup {#étape}\n\n## Next {#🚀}')
  await file('manual/docs/done.md', '# Done {#🚀}')
  const check = await cli(inspect)
  assert.equal(check.meta.planning.status, 'ready')
  assert.equal(check.data.issueCounts.heading_id, 3)
  assert.equal(check.data.issueCounts.missing_anchor, undefined)
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  assert.deepEqual(records.map((record) => record.title).sort(), ['Done', 'Setup', 'Start'])
  await file('manual/CONTRIBUTING.md', '# Help')
  await file('manual/docs/intro.md', '# Start\n\n[Help](/CONTRIBUTING.md)')
  const excluded = await cli(inspect)
  assert.equal(excluded.data.issueCounts.unmapped_link, 1)
  assert.equal(excluded.data.issueCounts.broken_link, undefined)
  assert.equal(excluded.meta.planning.status, 'needs_review')
})

test('attachments stay next to the source even if the public URL changes folders', async (t) => {
  const { cli, file } = await workspace(t)
  const link = '[Terms](./terms.pdf)'
  await file('manual/docs/01-guides/intro.md', '# Intro\n\n' + link + '\n\n[Version](./3.10-notes)')
  await file('manual/docs/01-guides/terms.pdf', 'synthetic attachment')
  await file('manual/docs/01-guides/3.10-notes.md', '# Version')
  const one = await cli(inspect)
  assert.equal(one.data.issueCounts.unmapped_link, 1)
  assert.equal(one.data.issueCounts.broken_link, undefined)
  assert.equal(one.meta.planning.status, 'needs_review')
  await file('manual/docs/help/start.md', '---\nslug: /overview\n---\n# Overview\n\n' + link)
  await file('manual/docs/help/terms.pdf', 'synthetic attachment')
  const two = await cli(inspect)
  assert.equal(two.data.issueCounts.unmapped_link, 2)
  assert.equal(two.data.issueCounts.broken_link, undefined)
  assert.equal(two.data.inventory.unmappedLinks, 2)
  await file('manual/static/terms.pdf', 'synthetic file')
  await file('manual/docs/help/start.md', '# Terms\n\n[Terms](@site/static/terms.pdf)')
  const site = await cli(inspect)
  assert.equal(site.data.issueCounts.unmapped_link, 2)
  assert.equal(site.data.issueCounts.broken_link, undefined)
  assert.equal(site.meta.planning.status, 'needs_review')
  await file('manual/docs/01-guides/intro.md', '# Intro\n\n[Absent](./elsewhere.md)')
  await file('manual/docs/guides/elsewhere.md', '# Wrong folder')
  assert.equal((await cli(inspect, { code: 1 })).data.issueCounts.broken_link, 1)
})

test('static MDX heading IDs keep their anchors and do not hide other expressions', async (t) => {
  const { cli, file } = await workspace(t)
  await file(
    'manual/docs/intro.mdx',
    '# Introduction {#intro}\n\n## Install {#install}\n\n[Link](#install)\n\n::::note\nText\n::::'
  )
  const page = await cli(inspect)
  assert.equal(page.meta.planning.status, 'ready')
  assert.equal(page.data.inventory.admonitions, 1)
  assert.equal(page.data.issueCounts.missing_anchor, undefined)
  await file('manual/docs/intro.mdx', '# {dynamic} {#intro}')
  assert.equal((await cli(inspect)).data.issueCounts.dynamic_content, 1)
  await file('manual/docs/intro.mdx', 'This is not a heading {#intro}')
  assert.equal((await cli(inspect)).data.issueCounts.dynamic_content, 1)
})

test('the Docusaurus defaults leave ordinary Markdown and custom path errors visible', async (t) => {
  const { file, cli } = await workspace(t)
  await file('manual/docs/page.md', '---\nslug: ../../elsewhere\n---\n# Guide')
  const rejected = await cli(inspect, { code: 11 })
  assert.equal(rejected.data.issueCounts.unsupported_document_route, 1)
  await file('notes/_ordinary.md', '# Ordinary')
  const plain = await cli(['import', 'inspect', 'notes'])
  assert.equal(plain.data.inventory.articles, 1)
  assert.equal(plain.data.inventory.snippets, undefined)
})
