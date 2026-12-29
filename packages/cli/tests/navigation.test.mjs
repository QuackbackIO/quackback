import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { sandbox, mock } from './helpers.mjs'

const inspect = ['import', 'inspect', 'docs']

test('Mintlify tracks nested navigation, snippets, redirects, unlisted pages and local OpenAPI sources', async (t) => {
  const { file, cli } = await sandbox(t)
  const config = {
    navigation: {
      tabs: [
        {
          tab: 'Guides',
          groups: [
            { group: 'Start', pages: ['welcome', { group: 'Further', pages: ['guides/api'] }] },
          ],
        },
      ],
    },
    redirects: [{ source: '/old', destination: '/welcome' }],
    openapi: 'api/spec.yaml',
  }
  await file('docs/docs.json', JSON.stringify(config))
  await file('docs/welcome.mdx', '# Welcome\n[API](/guides/api)')
  await file('docs/guides/api.mdx', '# API\n[Home](/welcome)')
  await file('docs/private.md', '---\nhidden: true\n---\n# Secrets')
  await file('docs/snippets/example.mdx', '<Playground/>')
  await file('docs/api/spec.yaml', 'openapi: 3.1.0')
  const result = await cli(inspect)
  assert.equal(result.data.source.type, 'mintlify')
  assert.equal(result.data.inventory.redirects, 1)
  assert.equal(result.data.inventory.apiSpecifications, 1)
  assert.equal(result.data.inventory.snippets, 1)
  assert.equal(result.data.inventory.listedPages, 2)
  assert.equal(result.data.inventory.unlistedPages, 1)
  assert.equal(result.data.inventory.restrictedPages, 1)
  assert.equal(result.data.inventory.articles, 3)
  assert.equal(result.data.coverage.navigation, 'static entries checked')
  config.navigation.tabs[0].groups[0].pages.push('missing')
  config.openapi = 'not-in-export.json'
  await file('docs/docs.json', JSON.stringify(config))
  const invalid = await cli(inspect, { code: 11 })
  assert.equal(invalid.data.issueCounts.missing_navigation_page, 1)
  assert.equal(invalid.data.issueCounts.missing_spec, 1)
  assert.equal(invalid.meta.complete, false)
})

test('remote definitions and generated pages are identified without any network request', async (t) => {
  const { file, cli } = await sandbox(t)
  const { origin, calls } = await mock(t, (_, send) => send({}))
  await file(
    'docs/docs.json',
    JSON.stringify({ navigation: { groups: [{ group: 'API', openapi: origin + '/source.yaml' }] } })
  )
  await file('docs/intro.md', '# Introduction')
  const result = await cli(inspect, { code: 11 })
  assert.equal(result.data.issueCounts.remote_spec, 1)
  assert.equal(result.data.issueCounts.generated_reference, 1)
  assert.equal(calls.length, 0)
})

test('Docusaurus checks version inventories and JSON sidebars without evaluating TypeScript', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/docusaurus.config.ts', 'throw Error("must not run")')
  await file('docs/sidebars.ts', 'throw Error("must not run")')
  await file(
    'docs/sidebars.json',
    JSON.stringify({ guide: ['start', { type: 'doc', id: 'configuration' }] })
  )
  await file('docs/versions.json', '["1","2"]')
  await file('docs/versioned_docs/version-1/start.md', '# Original')
  await file('docs/docs/start.md', '# Start\n![Static](/img/sample.png)')
  await file('docs/docs/setup.md', '---\nid: configuration\n---\n# Configuration')
  await file('docs/static/img/sample.png', 'test')
  await file('docs/README.md', 'Repository Readme')
  const result = await cli(inspect, { code: 11 })
  assert.equal(result.data.issueCounts.missing_version, 1)
  assert.equal(result.data.issueCounts.dynamic_sidebar, 1)
  assert.equal(result.data.inventory.versionFolders, 1)
  assert.equal(result.data.inventory.excludedPages, 1)
  assert.equal(result.data.inventory.listedPages, 2)
  assert.equal(result.data.issueCounts.missing_image, undefined)
})

test('GitBook and MkDocs links are resolved from their content root', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/SUMMARY.md', '# Contents\n- [First](intro.md)\n- [Next](folder/next.md)')
  await file('docs/intro.md', '# First')
  await file('docs/folder/next.md', '# Next')
  const book = await cli(inspect)
  assert.equal(book.data.source.type, 'gitbook')
  assert.equal(book.data.inventory.listedPages, 2)
  assert.equal(book.data.inventory.articles, 2)
  await file(
    'site/mkdocs.yml',
    'site_name: Example\nnav:\n  - Overview: overview.md\n  - Help: help.md'
  )
  await file('site/docs/overview.md', '# Overview')
  const partial = await cli(['import', 'inspect', 'site'], { code: 11 })
  assert.equal(partial.data.issueCounts.missing_navigation_page, 1)
  await file('site/docs/help.md', '# Help')
  assert.equal((await cli(['import', 'inspect', 'site'])).data.inventory.listedPages, 2)
})

test('GitBook directory links resolve to README and reusable includes are not imported as pages', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('docs/SUMMARY.md', '* [Start](README.md)\n* [More](section/README.md)')
  await file('docs/README.md', '# Start\n\n[Next](section/)')
  await file('docs/section/README.md', '# Next\n\n[Back](../)')
  await file('docs/.gitbook/includes/snippet.md', 'Shared text')
  const result = await cli(inspect)
  assert.equal(result.data.inventory.snippets, 1)
  assert.equal(result.data.inventory.articles, 2)
  assert.equal(result.data.inventory.internalLinks, 2)
  assert.equal(result.data.inventory.unmappedLinks, undefined)
  assert.equal(result.meta.planning.status, 'needs_mapping')
  await file('docs/section/README.md', '# Next\n\n{% include "../.gitbook/includes/snippet.md" %}')
  const blocked = await cli(inspect)
  assert.equal(blocked.data.issueCounts.dynamic_content, 1)
  assert.equal(blocked.meta.planning.status, 'needs_review')
  await file('docs/section/README.md', '# Next\n\n```md\n{% include "example" %}\n```')
  assert.equal((await cli(inspect)).meta.planning.status, 'needs_mapping')
})

test('Fern sections are navigable, snippets stay separate and generated API groups are reported', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'docs/docs.yml',
    'title: Example\nnavigation:\n  - section: Start\n    contents:\n      - page: Guide\n        path: docs/guide.mdx'
  )
  await file('docs/docs/guide.mdx', '# Guide')
  await file('docs/snippets/note.mdx', '<Note>Example</Note>')
  const result = await cli(inspect)
  assert.equal(result.data.inventory.listedPages, 1)
  assert.equal(result.data.inventory.snippets, 1)
  assert.equal(result.data.inventory.articles, 1)
  await file('docs/docs.yml', 'title: Example\nnavigation:\n  - api: Reference')
  const api = await cli(inspect, { code: 11 })
  assert.equal(api.data.issueCounts.generated_reference, 1)
  assert.equal(api.meta.planning.status, 'blocked')
})

test('ReadMe walks ordered categories, nested indexes and literal numeric page names', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/_order.yaml', '- Basics\n- Reference\n')
  await file('docs/Basics/_order.yaml', '- topic\n- 001\n')
  await file('docs/Basics/topic/index.md', '# Topic')
  await file('docs/Basics/topic/_order.yaml', '- more')
  await file('docs/Basics/topic/more.md', '# More')
  await file('docs/Basics/001.md', '# One')
  await file('docs/Reference/_order.yaml', '- yes')
  await file('docs/Reference/yes.mdx', '# Yes')
  const { data, meta } = await cli(inspect)
  assert.equal(data.source.type, 'readme')
  assert.equal(data.inventory.navigationEntries, 6)
  assert.equal(data.inventory.listedPages, 4)
  assert.equal(data.inventory.unlistedPages, 0)
  assert.equal(meta.planning.status, 'needs_mapping')
  await file('docs/_order.yaml', '- Basics')
  const partial = await cli(inspect)
  assert.equal(partial.data.inventory.unlistedPages, 1)
  assert.equal(partial.data.issueCounts.unlisted_pages, 1)
})

test('ReadMe flags invalid order lists and ambiguous page or directory names', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/start.md', '# Start')
  for (const order of [
    '- index',
    '- start\n- start',
    '- ../start',
    '- nested/file',
    'bad: list',
    '- &name start\n- *name',
  ]) {
    await file('docs/_order.yaml', order)
    const bad = await cli(inspect, { code: 11 })
    assert.equal(bad.meta.planning.status, 'blocked')
    assert.equal(bad.data.issueCounts.invalid_navigation, 1)
  }
  await file('docs/_order.yaml', '- missing')
  const absent = await cli(inspect, { code: 11 })
  assert.equal(absent.data.issueCounts.missing_navigation_page, 1)
  await file('docs/_order.yaml', '- start')
  await file('docs/start/_order.yaml', '- another')
  await file('docs/start/another.md', '# Another')
  const conflict = await cli(inspect, { code: 11 })
  assert.equal(conflict.data.issueCounts.missing_navigation_page, 1)
  await file('docs/_order.yml', '- start')
  const repeated = await cli(inspect, { code: 11 })
  assert.equal(repeated.data.issueCounts.invalid_navigation, 1)
})

test('ReadMe reports link-only and unpublished pages for review, even when listed', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('docs/_order.yaml', '- one\n- two\n- three')
  await file('docs/one.md', '---\nprivacy:\n  view: anyone_with_link\n---\n# One')
  await file('docs/two.md', '---\nprivacy:\n  view: public\n---\n# Two')
  await file('docs/three.md', '---\npublished: false\n---\n# Three')
  const { data } = await cli(inspect)
  assert.equal(data.inventory.restrictedPages, 2)
  assert.equal(data.issueCounts.restricted_page, 2)
  assert.equal(data.inventory.listedPages, 3)
})

test('GitBook applies the mapped space, content root and custom navigation before planning', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('docs/README.md', '# Repository')
  await file('docs/space/admin.md', '# Administration')
  await file(
    'docs/gitbook-docs.yaml',
    `site:
  title: Example
  structure:
    - type: section
      key: start
      title: Start
      path: start
      children:
        - type: space
          key: manual
          title: Manual
          path: manual
          default: true
          hidden: true
          content:
            directory: /space
`
  )
  await file(
    'docs/space/.gitbook.yaml',
    'root: ./book/\nstructure:\n  summary: nav.md\n  readme: intro.md\n'
  )
  await file('docs/space/book/nav.md', '# Pages\n\n* [One](one.md)')
  await file('docs/space/book/intro.md', '# Intro\n\n[Begin](one.md)')
  await file('docs/space/book/one.md', '# One\n\n[Back](/)')
  const scanned = await cli(inspect)
  assert.equal(scanned.data.source.type, 'gitbook')
  assert.equal(scanned.data.inventory.listedPages, 2)
  assert.equal(scanned.data.inventory.articles, 2)
  assert.equal(scanned.data.inventory.excludedPages, 2)
  assert.equal(scanned.data.inventory.internalLinks, 2)
  assert.equal(scanned.data.inventory.unmappedLinks, undefined)
  assert.equal(scanned.data.issueCounts.restricted_section, 1)
  const selected = await cli(['import', 'inspect', 'docs/space', '--from', 'markdown'])
  assert.equal(selected.data.inventory.articles, 2)
  assert.equal(selected.data.inventory.excludedPages, 1)
})

test('GitBook refuses unresolved or ambiguous spaces and navigation files', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('docs/README.md', '# Repository')
  await file('docs/one/home.md', '# Start')
  await file('docs/two/home.md', '# Other')
  for (const directory of ['../', 'https://example.test/book', null, 7]) {
    const space = {
      type: 'space',
      key: 'guides',
      title: 'Guides',
      path: 'guides',
      content: { directory },
    }
    await file(
      'docs/gitbook-docs.yaml',
      JSON.stringify({ site: { title: 'Book', structure: [space] } })
    )
    const result = await cli(inspect, { code: 11 })
    assert.equal(result.data.issueCounts.invalid_documentation_project, 1)
    assert.equal(result.meta.planning.status, 'blocked')
  }
  await file(
    'docs/gitbook-docs.yaml',
    'site:\n  structure:\n    - type: space\n      content: {directory: one}\n    - type: space\n      content: {directory: two}\n'
  )
  const ambiguous = await cli(inspect, { code: 11 })
  assert.equal(ambiguous.data.issueCounts.invalid_documentation_project, 1)
  await file('docs/one/.gitbook.yaml', 'structure:\n  readme: start.md\n  summary: contents.md\n')
  const missing = await cli(['import', 'inspect', 'docs/one'], { code: 11 })
  assert.equal(missing.data.issueCounts.missing_navigation_page, 2)
  await file('docs/one/.gitbook.yaml', 'root: ../\n')
  const outside = await cli(['import', 'inspect', 'docs/one'], { code: 11 })
  assert.equal(outside.data.issueCounts.invalid_documentation_project, 1)
})

test('MkDocs scopes articles, links, dotfiles, exclusions and drafts to the configured folder', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('docs/README.md', '# Repository')
  await file(
    'docs/mkdocs.yml',
    `site_name: Help
docs_dir: pages
exclude_docs: |
  *.bak.md
  !/include.bak.md
draft_docs: |
  work/**
nav:
  - Start: start.md
  - Example: include.bak.md
`
  )
  for (const other of ['.notes/internal.md', 'templates/start.md', 'work/new.md', 'old.bak.md'])
    await file('docs/pages/' + other, '# Unlisted')
  await file('docs/pages/start.md', '# Start\n\n[More](/include.bak.md)')
  await file('docs/pages/include.bak.md', '# More\n\n[Start](start.md)')
  const result = await cli(inspect)
  assert.equal(result.data.inventory.excludedPages, 5)
  assert.equal(result.data.inventory.articles, 2)
  assert.equal(result.data.inventory.listedPages, 2)
  assert.equal(result.data.inventory.unmappedLinks, undefined)
  assert.deepEqual(result.data.issueCounts, { excluded_pages: 5 })
  assert.equal(result.meta.planning.status, 'needs_review')
  const accepted = await cli([...inspect, '--allow-excluded-pages'])
  assert.equal(accepted.meta.planning.status, 'needs_mapping')
  assert.equal(accepted.data.coverage.excludedPages, 'Accepted with --allow-excluded-pages.')
  await file('docs/pages/start.md', '# Start\n\n[Old](old.bak.md)')
  const follow = await cli(inspect)
  assert.equal(follow.data.inventory.unmappedLinks, 1)
  assert.equal(follow.meta.planning.status, 'needs_review')
})

test('MkDocs never falls back to the whole repository on unresolved configuration', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('docs/admin.md', '# Staff')
  await file('docs/docs/home.md', '# Home')
  for (const config of [
    'INHERIT: base.yml',
    'docs_dir: ../',
    'docs_dir: /',
    'docs_dir: ["docs"]',
    'docs_dir: docs\ndocs_dir: tests',
    'exclude_docs: !include config',
  ]) {
    await file('docs/mkdocs.yml', 'site_name: Help\n' + config)
    const scan = await cli(inspect, { code: 11 })
    assert.equal(scan.data.issueCounts.invalid_documentation_project, 1)
    assert.equal(scan.meta.planning.status, 'blocked')
  }
  await file('docs/mkdocs.yml', 'site_name: Help\ndocs_dir: absent\n')
  const missing = await cli(inspect, { code: 11 })
  assert.equal(missing.data.issueCounts.missing_documentation_root, 1)
  await file('docs/mkdocs.yml', 'site_name: Help\n')
  const result = await cli(inspect)
  assert.equal(result.data.inventory.excludedPages, 1)
  assert.equal(result.data.inventory.articles, 1)
  await file('docs/other/mkdocs.yml', 'site_name: Other')
  const multiple = await cli(inspect, { code: 11 })
  assert.equal(multiple.data.issueCounts.invalid_documentation_project, 1)
})

test('Configuration scope excludes surrounding Markdown and recognizes ambiguous projects', async (t) => {
  const { cli, file } = await sandbox(t)
  for (const [kind, path, config] of [
    ['mintlify', 'docs.json', '{"navigation":{"pages":["start"]}}'],
    ['fern', 'docs.yml', 'navigation:\n  - page: Start\n    path: start.md'],
    ['readme', '_order.yaml', '- start'],
    ['docusaurus', 'docusaurus.config.js', 'throw Error("not executed")'],
  ]) {
    await file(kind + '/README.md', '# Unrelated')
    await file(kind + '/.github/workflows/docs.yml', 'name: Auto')
    await file(kind + '/.github/workflows/mkdocs.yml', 'name: Automatic build')
    await file(kind + '/manual/' + path, config)
    await file(kind + '/manual/start.md', '# Start')
    const selection = await cli(['import', 'inspect', kind])
    assert.equal(selection.data.source.type, kind)
    assert.equal(selection.data.inventory.articles, 1)
    assert.equal(selection.data.inventory.excludedPages, 1)
  }
  await file('mintlify/elsewhere/docs.json', '{"navigation":{"pages":["start"]}}')
  const ambiguous = await cli(['import', 'inspect', 'mintlify'], { code: 11 })
  assert.equal(ambiguous.data.issueCounts.ambiguous_documentation_project, 1)
  assert.equal(ambiguous.meta.planning.status, 'blocked')
})
