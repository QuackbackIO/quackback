import assert from 'node:assert/strict'
import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { zip } from './zip.mjs'

const inspect = ['import', 'inspect', 'manual']
const extensions = `markdown_extensions:
  - pymdownx.emoji:
      emoji_index: !!python/name:material.extensions.emoji.twemoji
      emoji_generator: !!python/name:material.extensions.emoji.to_svg
  - pymdownx.superfences:
      custom_fences:
        - name: mermaid
          format: !!python/name:pymdownx.superfences.fence_code_format
`

test('Material extension names are data only and preserve the selected MkDocs tree', async (t) => {
  const { cli, cwd, file } = await sandbox(t)
  const { env, calls } = await mock(t, () => assert.fail('Unexpected request'))
  const files = {
    'mkdocs.yml': `site_name: Guide
${extensions}docs_dir: pages
nav:
  - Guide: index.md
draft_docs: |
  unpublished/**
exclude_docs: |
  omit.md
`,
    'README.md': '# Repository',
    'docs/start.md': '# Unselected',
    'pages/index.md': '# Welcome',
    'pages/unpublished/example.md': '# Draft',
    'pages/omit.md': '# Omitted',
    'material.py': 'open("unexpected", "w").close()',
  }
  for (const [path, content] of Object.entries(files)) await file('manual/' + path, content)
  await file('manual.zip', zip(files))
  for (const source of ['manual', 'manual.zip']) {
    const result = await cli(['import', 'inspect', source], { env })
    assert.equal(result.data.source.type, 'mkdocs')
    assert.equal(result.data.inventory.articles, 1)
    assert.equal(result.data.inventory.listedPages, 1)
    assert.equal(result.data.inventory.excludedPages, 4)
    assert.equal(result.meta.planning.status, 'needs_review')
    assert.deepEqual(result.data.issueCounts, { mkdocs_extension: 1, excluded_pages: 4 })
    assert.deepEqual(result.data.omissions, [
      { file: 'README.md', reasons: ['Outside the selection'] },
      { folder: 'docs', pages: 1 },
      { file: 'pages/omit.md', reasons: ['Outside the selection'] },
      { folder: 'pages/unpublished', pages: 1 },
    ])
    assert.equal(result.data.issues[0].file, 'mkdocs.yml')
    assert.equal(result.data.issues[0].line, 4)
    assert.doesNotMatch(JSON.stringify(result), /twemoji|fence_code_format|example.md|Unselected/)
  }
  await assert.rejects(access(join(cwd, 'unexpected')))
  assert.equal(calls.length, 0)
})

test('mixed folders name each excluded file and group only entire subfolders', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('manual/mkdocs.yml', 'exclude_docs: |\n  **/old*.md\n')
  for (const name of ['start', 'old', 'old-2', 'archive/old', 'archive/old-2'])
    await file('manual/docs/guide/' + name + '.md', '# Guide')
  const { data, meta } = await cli(inspect)
  assert.deepEqual(data.omissions, [
    { folder: 'docs/guide/archive', pages: 2 },
    { file: 'docs/guide/old-2.md', reasons: ['Outside the selection'] },
    { file: 'docs/guide/old.md', reasons: ['Outside the selection'] },
  ])
  for (const issue of data.issues.filter((item) => item.file.endsWith('.md'))) {
    assert.match(issue.message, /--allow-excluded-pages/)
    assert.doesNotMatch(issue.message, /folder/i)
  }
  assert.doesNotMatch(meta.planning.message, /each listed folder/i)
  const help = await cli(['commands', 'import', 'inspect'])
  const flag = help.data.flags.find((item) => item.flag === '--allow-excluded-pages')
  assert.match(flag.description, /pages|files/)
})

test('a MkDocs extension mapping stays inert and cannot supply a directory through an alias', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('manual/docs/home.md', '# Home')
  const settings = `markdown_extensions:
  pymdownx.emoji:
    emoji_index: &hook !!python/name:material.extensions.emoji.twemoji
`
  await file('manual/mkdocs.yml', settings + 'docs_dir: docs\n')
  const scan = await cli(inspect)
  assert.equal(scan.data.inventory.articles, 1)
  assert.equal(scan.data.issueCounts.mkdocs_extension, 1)
  await file('manual/mkdocs.yml', settings + 'docs_dir: *hook\n')
  const blocked = await cli(inspect, { code: 11 })
  assert.equal(blocked.data.issueCounts.invalid_documentation_project, 1)
  assert.equal(blocked.data.issues[0].file, 'mkdocs.yml')
  assert.equal(blocked.data.readiness.ready, 0)
})

test('selection tags, YAML errors and inherited settings still stop the entire project', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('manual/docs/home.md', '# Public')
  await file('manual/README.md', '# Elsewhere')
  for (const [key, value] of [
    ['docs_dir', '!ENV PRIVATE_VALUE'],
    ['exclude_docs', '!!python/name:material.extensions.emoji.twemoji'],
    ['draft_docs', '!include PRIVATE_VALUE'],
    ['nav', '\n  - Private: !include PRIVATE_VALUE'],
    ['INHERIT', 'parent.yml'],
    ['docs_dir', 'docs\ndocs_dir: docs'],
    ['markdown_extensions', '!!python/name:material.extensions.emoji.twemoji'],
    ['markdown_extensions', '\n  - example: !include PRIVATE_VALUE'],
    ['markdown_extensions', '\n  - example: !!python/object/apply:PRIVATE_VALUE []'],
  ]) {
    const prefix = key === 'markdown_extensions' ? '' : extensions
    await file('manual/mkdocs.yml', prefix + key + ': ' + value + '\n')
    const { data, meta } = await cli(inspect, { code: 11 })
    assert.equal(meta.planning.status, 'blocked', key)
    assert.equal(data.issues[0].code, 'invalid_documentation_project')
    assert.equal(data.issues[0].file, 'mkdocs.yml')
    if (key !== 'INHERIT') assert.ok(data.issues[0].line >= 1)
    assert.equal(data.readiness.ready, 0)
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE_VALUE|twemoji|parent.yml/)
  }
})

test('folder and ZIP inventories name ignored output directories once without importing them', async (t) => {
  const { cli, file } = await sandbox(t)
  const files = {
    'docs/index.md': '# Main',
    'docs/build/android.md': '# Android',
    'docs/build/ios.md': '# iOS',
    'docs/dist/start.md': '# Start',
    'node_modules/build/skip.md': '# Ignored',
    '.git/dist/skip.md': '# Ignored',
    'docs/.env.local': 'private',
  }
  for (const [path, content] of Object.entries(files)) await file('manual/' + path, content)
  await file('manual.zip', zip(files))
  for (const source of ['manual', 'manual.zip']) {
    const { data } = await cli(['import', 'inspect', source])
    assert.equal(data.inventory.articles, 1)
    assert.equal(data.issueCounts.skipped_output, 2)
    assert.deepEqual(
      data.issues.map((i) => i.file),
      ['docs/build', 'docs/dist']
    )
    assert.doesNotMatch(JSON.stringify(data), /node_modules|\.git|\.env|android.md|ios.md/)
    const human = await cli(['import', 'inspect', source, '--human'])
    assert.match(human.stdout, /docs\/build.*select the folder directly/)
  }
  const direct = await cli(['import', 'inspect', 'manual/docs/build'])
  assert.equal(direct.data.inventory.articles, 2)
  assert.deepEqual(direct.data.issueCounts, {})
})

test('only visible directories trigger output warnings, even with explicit ZIP directory entries', async (t) => {
  const { cli, cwd, file } = await sandbox(t)
  const files = {
    'docs/start.md': '# Start',
    'bin/build': 'tool',
    '.vitepress/dist/generated.md': '# Generated',
  }
  for (const [path, content] of Object.entries(files)) await file('manual/' + path, content)
  await mkdir(join(cwd, 'manual/docs/dist'))
  await file('manual.zip', zip({ ...files, 'docs/': '', 'docs/dist/': '' }))
  for (const source of ['manual', 'manual.zip']) {
    const { data } = await cli(['import', 'inspect', source])
    assert.equal(data.inventory.articles, 1)
    assert.deepEqual(
      data.issues.map((i) => i.file),
      ['docs/dist']
    )
    assert.doesNotMatch(JSON.stringify(data), /vitepress|generated.md|bin\/build/)
  }
})

test('skipped output paths do not displace broken link examples', async (t) => {
  const { cli, file } = await sandbox(t)
  for (let i = 0; i < 6; i++) await file('manual/pkg' + i + '/dist/generated.md', '# Artifact')
  await file('manual/one.md', '# One\n[Guide](missing.md)')
  await file('manual/two.md', '# Two\n[Guide](absent.md)')
  const result = await cli([...inspect, '--human'], { code: 1 })
  assert.match(result.stdout, /one\.md.*line 2/)
  assert.match(result.stdout, /two\.md.*line 2/)
})

test('an inventory with only skipped output pages explains the selection', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('manual/build/page.md', '# Missing guide')
  const empty = await cli(inspect, { code: 1 })
  assert.match(empty.error.hint, /Skipped build.*select that folder directly/)
  await file('manual/mkdocs.yml', 'site_name: Internal')
  const unsupported = await cli(inspect, { code: 1 })
  assert.match(unsupported.error.hint, /Skipped build.*select that folder directly/)
})

test('other project roots list omitted folders and distinguish shared snippets', async (t) => {
  const { file, cli } = await sandbox(t)
  for (const [marker, config] of [
    ['mkdocs.yml', 'site_name: Manual'],
    ['.gitbook.yaml', 'root: docs'],
    ['docs.json', '{"navigation":{"pages":["docs/start"]}}'],
    ['docs.yml', 'navigation:\n  - page: Guide\n    path: docs/start.md'],
    ['_order.yaml', '- docs'],
  ]) {
    const root = marker + '-project'
    await file(root + '/book/' + marker, config)
    await file(
      root + '/book/docs/' + (marker === '_order.yaml' ? 'index' : 'start') + '.md',
      '# Start'
    )
    await file(root + '/extra/first.md', '# One')
    await file(root + '/extra/second.md', '# Two')
    const result = await cli(['import', 'inspect', root])
    assert.deepEqual(result.data.omissions, [{ folder: 'extra', pages: 2 }], marker)
    assert.equal(result.meta.planning.status, 'needs_review')
  }
  await file('site/docs.json', '{"navigation":{"pages":["guide"]}}')
  await file('site/guide.md', '# Guide')
  await file('site/snippets/intro.mdx', '<Widget />')
  const result = await cli(['import', 'inspect', 'site'])
  assert.equal(result.meta.planning.status, 'needs_mapping')
  assert.match(result.data.coverage.snippets, /shared.*articles/i)
})
