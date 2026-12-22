import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const inspect = ['import', 'inspect', 'manual', '--map', 'map.json']
const plan = ['import', 'plan', 'manual', '--map', 'map.json', '--out', 'review.json']

async function project(t, settings = '') {
  const box = await sandbox(t)
  const map = {
    version: 1,
    source: 'mkdocs:manual',
    columns: {},
    targetCategoryId: 'kb_category_' + suffix,
    authorId: 'principal_' + suffix,
  }
  await box.file('manual/mkdocs.yml', 'site_name: Manual\n' + settings)
  await box.file('map.json', JSON.stringify(map))
  const api = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: map.authorId,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['write:settings'],
          capabilities: { importDrafts: true },
        },
      })
    assert.equal(url.pathname, '/api/v1/imports/plans')
    send({ error: { code: 'IMPORT_LINK' } }, 400)
  })
  return { ...box, ...api }
}

// These source fragments come from MkDocs 1.6.1 with Python-Markdown 3.10.
// The server accepts source heading aliases and assigns its own published IDs.
test('MkDocs collisions point to the intended heading, even when another heading has the same import alias', async (t) => {
  const { file, cli, calls, env, cwd } = await project(t)
  const source = [
    '# Start',
    '[First](guide.md#faq-tips)',
    '[Second](guide.md#faq-tips_1)',
    '[Third](guide.md#faq-tips_2)',
    '[Fourth](guide.md#faq-tips_3)',
    '[Accent](guide.md#cafe-tea "See the title")',
    '[Definition][tag]',
    '[tag]: guide.md#faq-tips_1',
    '`[Example](guide.md#faq-tips_1)`',
  ].join('\n\n')
  await file('manual/docs/index.md', source)
  await file(
    'manual/docs/guide.md',
    '# Guide\n\n## FAQ & Tips\n\n## FAQ Tips\n\n## FAQ -- Tips\n\n## FAQ-tips_1\n\n#### Café & Tea\n\n[Back](#faq-tips_1)'
  )
  const check = await cli(inspect, { env })
  assert.equal(check.meta.planning.status, 'ready')
  assert.equal(check.data.issueCounts.missing_anchor, undefined)
  assert.equal(calls.length, 0)
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  const start = records.find((r) => r.title === 'Start')
  const guide = records.find((r) => r.title === 'Guide')
  assert.deepEqual(
    start.links,
    ['faq--tips', 'faq-tips', 'faq----tips', 'faq-tips_1', 'caf%C3%A9--tea', 'faq-tips'].map(
      (id) => ({ url: 'guide.md#' + id, target: guide.id })
    )
  )
  assert.ok(start.content.includes('[First](guide.md#faq--tips)'))
  assert.ok(start.content.includes('[Second](guide.md#faq-tips)'))
  assert.ok(start.content.includes('[Accent](guide.md#caf%C3%A9--tea "See the title")'))
  assert.ok(start.content.includes('[tag]: guide.md#faq-tips\n'))
  assert.ok(start.content.includes('`[Example](guide.md#faq-tips_1)`'))
  assert.ok(guide.content.includes('### Café & Tea\n\n[Back](#faq-tips)'))
  assert.equal(await readFile(join(cwd, 'manual/docs/index.md'), 'utf8'), source)
})

test('MkDocs rewrites only the URL, even with repeated text and formatting', async (t) => {
  const { file, cli, calls, env } = await project(t)
  const source = [
    '---',
    'title: Manual',
    '---',
    '## Read & Write',
    '',
    '[**#read-write**](<#read-write> "#read-write")',
    '',
    '~~~md',
    '[Example](#read-write)',
    '~~~',
    '',
    '[Outside](https://example.test/#read-write)',
    '',
    '## Read & Write',
    '',
    '[Second](#read-write_1)',
  ].join('\r\n')
  await file('manual/docs/index.md', source)
  const check = await cli(inspect)
  assert.equal(check.meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { content } = calls.find((c) => c.method === 'POST').body.records[0]
  assert.equal(
    content,
    source
      .slice(source.indexOf('## Read'))
      .replace('(<#read-write>', '(<#read--write>')
      .replace('(#read-write_1)', '(#read--write-1)')
  )
})

test('An ambiguous MkDocs route blocks the plan before rewriting an anchor', async (t) => {
  const { file, cli, env, calls } = await project(t)
  await file('manual/docs/index.md', '# Start\n\n[Install](guide/#setup)')
  await file('manual/docs/guide.md', '# Short guide\n\n## Setup')
  await file('manual/docs/guide/index.md', '# Full guide\n\n## Setup')
  const result = await cli(inspect)
  assert.equal(result.data.issueCounts.ambiguous_link, 1)
  assert.equal(result.meta.planning.status, 'needs_review')
  const issue = result.data.issues.find((item) => item.code === 'ambiguous_link')
  assert.equal(issue.file, 'docs/index.md')
  assert.equal(issue.line, 3)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)

  await file('manual/docs/index.md', '# Start\n\n[Install](guide/index.md#setup)')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { records } = calls.find((c) => c.method === 'POST').body
  const start = records.find((r) => r.title === 'Start')
  const full = records.find((r) => r.title === 'Full guide')
  assert.deepEqual(start.links, [{ url: 'guide/index.md#setup', target: full.id }])
})

test('MkDocs honors simple attr_list IDs and reserves them before generated IDs', async (t) => {
  const { file, cli, env, calls } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file(
    'manual/docs/index.md',
    '# Guide\n\n## Top\n\n## Other {#top}\n\n## Top\n\n[A](#top) [B](#top_1) [C](#top_2)'
  )
  const result = await cli(inspect)
  assert.equal(result.data.issueCounts.heading_id, 1)
  assert.equal(result.meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { content } = calls.find((c) => c.method === 'POST').body.records[0]
  assert.ok(content.endsWith('[A](#top-1) [B](#top) [C](#top-2)'))
})

for (const [config, marker, target] of [
  ['- extra', '{#top}', 'top-1'],
  ['- markdown.extensions.extra', '{#top}', 'top-1'],
  ['pymdownx.extra: {}', '{#top}', 'top-1'],
  ['- attr_list', '{: #top }', 'other--top-'],
  ['- markdown.extensions.attr_list', '{ #top }', 'other--top-'],
  ['attr_list: {}', '{#top .wide}', 'top%20.wide'],
  ['- attr_list', '{.wide #top}', 'other-wide-top'],
]) {
  test('MkDocs reserves explicit IDs for ' + config + ' ' + marker, async (t) => {
    const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  ' + config + '\n')
    await file(
      'manual/docs/index.md',
      '# Guide\n\n## Top\n\n## Other ' + marker + '\n\n[A](#top) [B](#top_1)'
    )
    const result = await cli(inspect)
    assert.equal(result.meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    const { content } = calls.find((c) => c.method === 'POST').body.records[0]
    assert.ok(content.endsWith('[A](#' + target + ') [B](#top)'), content)
  })
}

test('MkDocs removes a class when matching a heading and leaves it in the imported source', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file(
    'manual/docs/index.md',
    '# Guide\n\n## FAQ {: .wide }\n\n## FAQ\n\n[A](#faq) [B](#faq_1)'
  )
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { content } = calls.find((c) => c.method === 'POST').body.records[0]
  assert.ok(content.includes('## FAQ {: .wide }'))
  assert.ok(content.endsWith('[A](#faq--wide-) [B](#faq)'), content)
})

test('ambiguous MkDocs syntax stops fragment links before a connection', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - extra\n')
  for (const header of ['## Other {id="top" .wide}', '##Top', '## Other {#top} {#extra}']) {
    await file('manual/docs/index.md', '# Guide\n\n' + header + '\n\n## Top\n\n[A](#top)')
    const result = await cli(inspect, { code: 1 })
    assert.equal(result.data.issueCounts.mkdocs_heading, 1)
    assert.notEqual(result.meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('Top-level heading layout must agree with MkDocs before mapping duplicate IDs', async (t) => {
  const { file, cli, env, calls } = await project(t)
  for (const heading of [' ## Setup', '   ## Setup', 'Setup\n -----', 'One\nSetup\n-----']) {
    const source = '# Guide\n\n' + heading + '\n\n## Setup\n\n## Setup\n\n[Go](#setup_1)'
    await file('manual/docs/index.md', source)
    const check = await cli(inspect, { code: 1 })
    const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 3)
    assert.match(issue.message, /start of a line/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  for (const heading of ['Setup\n-----', ' Setup\n=====', '## Setup', '> ## Setup', '- ## Setup']) {
    await file('manual/docs/index.md', '# Guide\n\n' + heading + '\n\n## Setup\n\n[Go](#setup_1)')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  }
})

// Python-Markdown skips the first two headings and treats the last three
// comments as headings with fenced_code. In each case #setup_1 would land
// on the wrong section if we relied only on the CommonMark heading count.
const nested = [
  ['two-space list continuation', '- Run\n\n  ## Setup', 7],
  ['three-space ordered list continuation', '1. Run\n\n   ## Setup', 7],
  ['dedented comment', '  ```sh\n# Setup\n  ```', 6],
  ['fence inside a list', '- Run\n\n    ```sh\n    # Setup\n    ```', 8],
  ['fence inside a quote', '> ```sh\n> # Setup\n> ```', 6],
]
const duplicateSetup = (block) =>
  '# Guide\n\n[Go](#setup_1)\n\n' +
  block +
  '\n\n## Setup\n\nFirst section\n\n## Setup\n\nSecond section\n'

for (const [name, block, line] of nested) {
  test('MkDocs stops a link to the wrong section for a ' + name, async (t) => {
    const { file, cli, calls, env } = await project(t)
    await file('manual/docs/index.md', duplicateSetup(block))
    const check = await cli(inspect, { code: 1 })
    assert.notEqual(check.meta.planning.status, 'ready')
    assert.equal(check.data.issueCounts.mkdocs_heading, 1)
    const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, line)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  })
}

test('SuperFences keeps nested code comments out of the heading count', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.superfences\n'
  )
  for (const [, block] of nested.slice(0, 3)) {
    await file('manual/docs/index.md', duplicateSetup(block))
    const check = await cli(inspect, { code: 1 })
    assert.equal(check.data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  for (const [, block] of nested.slice(3)) {
    await file('manual/docs/index.md', duplicateSetup(block))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.ok(calls.at(-1).body.records[0].content.includes('[Go](#setup-1)'))
  }
})

test('MkDocs blocks ambiguous list items and compact heading markers outside code', async (t) => {
  const { file, cli, env, calls } = await project(t)
  for (const [block, line] of [
    ['- #Setup', 5],
    ['> #Setup', 5],
    ['- Run\n\n    #Setup', 7],
    ['1) Run\n\n    ## Setup', 7],
    ['Text\n- Run\n\n    ## Setup', 8],
    ['Text\n- ## Setup', 6],
    ['Text\n1. ## Setup', 6],
    ['1) Run\n\n    Setup\n    -----', 7],
    ['- Run\n\n  Setup\n  ------', 7],
  ]) {
    await file('manual/docs/index.md', duplicateSetup(block))
    const check = await cli(inspect, { code: 1 })
    assert.equal(check.data.issueCounts.mkdocs_heading, 1, block)
    const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, line, block)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs checks nested lists, tabs and callouts before using a later heading ID', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.superfences\n  - pymdownx.tabbed\n  - admonition\n'
  )
  for (const block of [
    '- Run\n    - #Setup',
    '- > #Setup',
    '- Run\n\n\t#Setup',
    '- Run\n\n  More\n\n    ## Setup',
    '=== "Linux"\n\n    Setup\n    -----',
    '!!! tip\n\n    Setup\n    -----',
    '=== "Linux"\n\n    - ## Setup',
    '=== "Linux"\n\n    > ## Setup',
  ]) {
    await file('manual/docs/index.md', duplicateSetup(block))
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.ok(issue, block)
    if (block.startsWith('===') || block.startsWith('!!!'))
      assert.match(issue.message, /callout or tab/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  for (const block of [
    '=== "Linux"\n\n    ```yaml\n    a: 1\n    ---\n    # Setup\n    ```',
    '- Run\n\n    More\n\n    ## Setup',
  ]) {
    await file('manual/docs/index.md', duplicateSetup(block))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready', block)
  }
})

test('Supported MkDocs fence options keep comments out of the heading count', async (t) => {
  const { file, cli } = await project(t)
  const standard = ['yaml hl_lines="2 3"', 'yaml hl_lines="2-4"', '{ .yaml .annotate }']
  const extended = ['yaml title="a.yml" linenums="1"', 'yaml linenums="1" hl_lines="2-3 7"']
  const block = (info) => '```' + info + '\n# Setup\na: 1\n```'
  const check = async (content, ok) => {
    await file('manual/docs/index.md', duplicateSetup(content))
    const result = await cli(inspect, { code: ok ? 0 : 1 })
    if (ok) assert.equal(result.meta.planning.status, 'ready', content)
    else assert.equal(result.data.issueCounts.mkdocs_heading, 1, content)
  }
  for (const info of standard) await check(block(info), true)
  for (const info of extended) await check(block(info), false)
  await file(
    'manual/mkdocs.yml',
    'site_name: Manual\nmarkdown_extensions:\n  - pymdownx.superfences\n  - pymdownx.tabbed\n'
  )
  for (const info of [...standard, ...extended]) {
    const code = block(info)
    const tab = '=== "Linux"\n\n    ' + code.replaceAll('\n', '\n    ')
    await check(code, true)
    await check(tab, true)
    await check(tab + '\n\n    ## Setup\n\n    ' + code.replaceAll('\n', '\n    '), false)
  }
  await check(block('bash ?extra'), false)
})

// A closing marker for one parser can open a block in another. These
// samples have no heading inside either CommonMark code block. Python-
// Markdown can hide the Setup heading between them, changing #setup_1.
const superFences = 'markdown_extensions:\n  - pymdownx.superfences\n'
const plainFences = superFences + '  - pymdownx.highlight:\n      use_pygments: false\n'
const sections = (open, close, next) =>
  duplicateSetup(
    [open, 'a: 1', close, '', '## Setup', '', 'Middle section', '', next, 'a: 2', next].join('\n')
  )

for (const [name, config, open, close, next] of [
  ['unsupported title', '', '```yaml title="a.yml"', '```', '```'],
  ['unsupported title without a language', '', '~~~ title="Output"', '~~~', '~~~'],
  ['unknown option', superFences, '~~~yaml key="value"', '~~~', '~~~'],
  ['invalid line numbers', superFences, '~~~yaml linenums="yes"', '~~~', '~~~'],
  ['invalid highlight', superFences, '~~~yaml hl_lines="bad"', '~~~', '~~~'],
  ['disabled highlighting', plainFences, '```yaml title="a.yml"', '```', '```'],
  ['indented opener', '', '  ```sh', '```', '```'],
  ['indented closer', superFences, '```sh', '  ```', '```'],
  ['longer closer', '', '~~~yaml', '~~~~', '~~~~'],
  ['space after attributes', '', '~~~ { .yaml }  ', '~~~', '~~~'],
]) {
  test('MkDocs detects a hidden heading after a fence with ' + name, async (t) => {
    const { file, cli, calls, env } = await project(t, config)
    const source = sections(open, close, next)
    await file('manual/docs/index.md', source)
    const check = await cli(inspect, { code: 1 })
    const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue?.line, 5)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
    await file('manual/docs/index.md', source.replace('[Go](#setup_1)', ''))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  })
}

for (const [name, lead, prefix, line] of [
  ['list', '- Run\n\n', '    ', 7],
  ['quote', '', '> ', 5],
]) {
  test('SuperFences checks later headings inside a ' + name, async (t) => {
    const { file, cli, env, calls } = await project(t, superFences)
    const page = (info) => {
      const lines = ['```' + info, 'a: 1', '```', '', '## Setup', '', '```', 'a: 2', '```']
      const block = lines.map((s) => (s || name === 'quote' ? prefix + s : '')).join('\n')
      return duplicateSetup(lead + block)
    }
    await file('manual/docs/index.md', page('yaml key="value"'))
    const check = await cli(inspect, { code: 1 })
    assert.equal(check.data.issues.find((item) => item.code === 'mkdocs_heading')?.line, line)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
    await file('manual/docs/index.md', page('yaml title="a.yml"'))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.ok(calls.at(-1).body.records[0].content.includes('[Go](#setup-1)'))
  })
}

test('SuperFences allows empty quote lines inside a code block', async (t) => {
  const { file, cli, env, calls } = await project(t, superFences)
  for (const [content, eol] of [
    ['> npm start', '\n'],
    ['> # Setup', '\n'],
    ['> npm start', '\r\n'],
  ]) {
    const source = duplicateSetup(['> ```sh', '> npm ci', '>', content, '> ```'].join('\n'))
    await file('manual/docs/index.md', source.replaceAll('\n', eol))
    const check = await cli(inspect)
    assert.equal(check.meta.planning.status, 'ready')
    assert.deepEqual(check.data.issues, [])
    await cli(plan, { env, code: 1 })
    assert.ok(calls.at(-1).body.records[0].content.includes('[Go](#setup-1)'))
  }
})

test('MkDocs checks an unfamiliar fence before trusting a duplicate heading link', async (t) => {
  const { file, cli, calls, env } = await project(t)
  await file('manual/docs/index.md', duplicateSetup('~~~yaml other="1"\na: 1\n~~~'))
  const result = await cli(inspect, { code: 1 })
  assert.equal(result.data.issueCounts.mkdocs_heading, 1)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
})

for (const [name, config] of [
  ['standard fences', ''],
  ['SuperFences', superFences],
  ['SuperFences without highlighting', plainFences],
]) {
  test('MkDocs accepts quoted brace options with ' + name, async (t) => {
    const { file, cli, env, calls } = await project(t, config)
    for (const option of [
      '{ .yaml hl_lines="1" }',
      '{ .yaml .annotate linenums="1" }',
      '{ .yaml title="a.yml" hl_lines="1" }',
    ]) {
      await file('manual/docs/index.md', sections('~~~' + option, '~~~', '~~~'))
      const check = await cli(inspect)
      assert.equal(check.meta.planning.status, 'ready', option)
      assert.deepEqual(check.data.issues, [])
      await cli(plan, { env, code: 1 })
      assert.ok(calls.at(-1).body.records[0].content.includes('[Go](#setup-1)'))
    }
  })
}

test('MkDocs preserves headings between code blocks with supported fence options', async (t) => {
  const { file, cli, env, calls } = await project(t, superFences)
  for (const option of [
    'yaml',
    'yaml title="a.yml"',
    'yaml linenums="1" hl_lines="1-2"',
    ' title="Output"',
    'linenums="1"',
    '{ .yaml title="a.yml" }',
  ]) {
    await file('manual/docs/index.md', sections('```' + option, '```', '```'))
    const check = await cli(inspect)
    assert.equal(check.meta.planning.status, 'ready', option)
    assert.deepEqual(check.data.issues, [])
    await cli(plan, { env, code: 1 })
    const article = calls.at(-1).body.records[0]
    assert.ok(article.content.includes('[Go](#setup-1)'))
    assert.ok(article.content.includes('## Setup\n\nMiddle section'))
  }
})

test('MkDocs allows regular code comments and pages without heading links', async (t) => {
  const { file, cli } = await project(t)
  for (const block of [
    '```sh\n# Setup\n```',
    '  ```sh\n  # Setup\n  ```',
    '    # Setup',
    '    #Setup',
    '- # Setup',
    '> ## Setup',
    '- ## Setup',
    '- Run\n\n    ## Setup',
  ]) {
    await file('manual/docs/index.md', duplicateSetup(block))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready', block)
  }
  await file('manual/docs/index.md', duplicateSetup(nested[0][1]).replace('[Go](#setup_1)', ''))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs reports the original line in the linked article, including front matter', async (t) => {
  const { file, cli, env, calls } = await project(t)
  await file('manual/docs/index.md', '# Guide\n\n[Go](more.md#setup_1)')
  const other =
    '---\ntitle: Details\n---\n' + duplicateSetup(nested[4][1]).replace('[Go](#setup_1)', 'Details')
  await file('manual/docs/more.md', other.replaceAll('\n', '\r\n'))
  const check = await cli(inspect, { code: 1 })
  const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
  assert.match(issue.file, /more\.md$/)
  assert.equal(issue.line, 9)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
})

test('IDs outside headings can reserve a slug and block deep links', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - extra\n  - admonition\n  - pymdownx.tabbed\n'
  )
  for (const [intro, cause] of [
    ['Intro text\n{: #setup }', /outside a heading/],
    ['[More](https://example.test){#setup}', /outside a heading/],
    ['Intro text\n{.wide id="setup"}', /outside a heading/],
    ['!!! tip\n    ## Setup', /callout or tab/],
    ['=== "Info"\n\n    ## Setup', /callout or tab/],
  ]) {
    await file(
      'manual/docs/index.md',
      '# Guide\n\n' + intro + '\n\n## Setup\n\n## Setup\n\n[Go](#setup_1)'
    )
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.match(issue.message, cause)
    assert.equal(issue.file, 'docs/index.md')
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  await file(
    'manual/docs/index.md',
    '# Guide\n\n`{#setup}`\n\n~~~md\n{: #setup }\n~~~\n\n## Setup\n\n## Setup\n\n[Go](#setup_1)'
  )
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs distinguishes code comments in SuperFences from real panel headings', async (t) => {
  const { cli, calls, env, file } = await project(t)
  const cases = [
    [
      '=== "Linux"\n',
      '```',
      '  - pymdownx.superfences\n  - pymdownx.tabbed:\n      alternate_style: true',
    ],
    ['!!! tip', '~~~~', '  - pymdownx.extra\n  - admonition'],
    ['!!! note\n', '````', '  pymdownx.superfences: {}\n  admonition: {}'],
  ]
  for (const [panel, marker, extensions] of cases) {
    await file('manual/mkdocs.yml', 'site_name: Manual\nmarkdown_extensions:\n' + extensions + '\n')
    const before =
      '# Guide\n\n' + panel + '\n    ' + marker + 'bash\n    # Install dependencies\n    npm ci\n'
    const after = '\n\n## Setup\n\n[Go](#setup)'
    const code = before + '    ' + marker
    await file('manual/docs/index.md', code + after)
    const check = await cli(inspect)
    assert.equal(check.meta.planning.status, 'ready')
    assert.equal(check.data.issueCounts.mkdocs_heading, undefined)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.at(-1).body.records[0].content, code + after)
    const count = calls.length
    for (const content of [code + '\n    ## Setup', before, code + marker[0]]) {
      await file('manual/docs/index.md', content + after)
      const stopped = await cli(inspect, { code: 1 })
      assert.equal(stopped.data.issueCounts.mkdocs_heading, 1)
    }
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - fenced_code\n  - pymdownx.tabbed\n  - admonition\n'
    )
    await file('manual/docs/index.md', code + after)
    const plain = await cli(inspect, { code: 1 })
    assert.equal(plain.data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, count)
  }
})

test('A titled or ambiguous fence cannot hide a heading between code blocks in a tab', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.superfences\n  - pymdownx.tabbed\n'
  )
  const opening = '# Guide\n\n=== "Linux"\n\n    ```'
  const tail = '\n\n## Setup\n\n## Setup\n\n[Go](#setup_1)'
  const second = '\n\n    ```bash\n    npm start\n    ```'
  const common = ['bash title="install.sh"', '{.bash}', 'bash hl_lines="1"', 'bash linenums="1"']
  for (const info of [...common, 'bash ?extra']) {
    // Python-Markdown gives the first outer heading setup_1 when the tab
    // contains a heading. Its Markdown source looks like indented code.
    const first = opening + info + '\n    npm ci\n    ```'
    await file('manual/docs/index.md', first + '\n\n    ## Setup' + second + tail)
    const stopped = await cli(inspect, { code: 1 })
    assert.equal(stopped.data.issueCounts.mkdocs_heading, 1)
    assert.notEqual(stopped.meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  for (const info of common) {
    const first = opening + info + '\n    # Install packages\n    npm ci\n    ```'
    await file('manual/docs/index.md', first + second + tail)
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  }
  for (const content of [
    '     ~~~bash\n    ## Setup\n     ~~~',
    '     ~~~bash\n     # Note\n    ## Setup\n     ~~~',
    '    ~~~bash\n    ## Setup\n    ~~~\u00a0',
  ]) {
    await file('manual/docs/index.md', '# Guide\n\n=== "Linux"\n\n' + content + tail)
    const stopped = await cli(inspect, { code: 1 })
    assert.equal(stopped.data.issueCounts.mkdocs_heading, 1)
  }
})

test('MkDocs without attr_list treats braces as heading text', async (t) => {
  const { file, cli, env, calls } = await project(t)
  await file(
    'manual/docs/index.md',
    '# Guide\n\n## Top\n\n## Other {#top}\n\n[A](#top) [B](#other-top)'
  )
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { content } = calls.find((c) => c.method === 'POST').body.records[0]
  assert.ok(content.endsWith('[A](#top) [B](#top-1)'))
})

test('custom MkDocs slug generation blocks fragment links only', async (t) => {
  const { file, cli, calls, env } = await project(t)
  for (const extension of [
    '  - toc:\n      separator: "_"',
    '  markdown.extensions.toc:\n    slugify: custom',
  ]) {
    await file('manual/mkdocs.yml', 'site_name: Manual\nmarkdown_extensions:\n' + extension + '\n')
    await file('manual/docs/index.md', '# Guide\n\n## Learn More\n\n[Go](#learn-more)')
    const result = await cli(inspect, { code: 1 })
    assert.equal(result.data.issueCounts.custom_anchor, 1)
    assert.notEqual(result.meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
    await file('manual/docs/index.md', '# Guide\n\n## Learn More')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  }
})

test('MkDocs fails visibly when a URL or a converted article cannot be represented', async (t) => {
  const { file, cli, env, calls } = await project(t)
  const heading = '# Guide\n\n## FAQ & Tips\n\n'
  const short = heading + '[Go](#faq-tips)'
  for (const [source, code] of [
    [heading + '[Go](#faq\\-tips)', 'mkdocs_link'],
    [heading + '[Go](#faq-tips#another)', 'missing_anchor'],
    [heading + '## 你好\n\n[Go](#_1)', 'missing_anchor'],
    [short + '\n\n' + 'a'.repeat(200000 - short.length - 2), 'article_limit'],
  ]) {
    await file('manual/docs/index.md', source)
    const report = await cli(inspect, { code: code === 'missing_anchor' ? 0 : 1 })
    assert.equal(report.data.issueCounts[code], 1, code)
    assert.notEqual(report.meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('unresolved MkDocs headings block planning before a connection', async (t) => {
  const { file, cli, env, calls } = await project(t)
  await file('manual/docs/index.md', '# Guide\n\n## FAQ & Tips\n\n[Local](#faq-tips_9)')
  const result = await cli(inspect)
  assert.equal(result.data.issueCounts.missing_anchor, 1)
  assert.equal(result.meta.planning.status, 'needs_review')
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
})
