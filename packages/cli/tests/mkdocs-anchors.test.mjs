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

for (const [description, marked, plain, slug] of [
  ['link', '[Setup](https://example.test/a){target="_blank"}', 'Setup', 'setup'],
  ['code span', '`init`{.sh}', 'init', 'init'],
  ['middle of the heading', '`init`{.sh} command', 'init command', 'init-command'],
  ['inside emphasis', '*`init`{.sh} command*', 'init command', 'init-command'],
  ['tab before a class', 'Setup\t{.wide}', 'Setup', 'setup'],
]) {
  test('MkDocs checks heading attributes, ' + description, async (t) => {
    const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - attr_list\n')
    // The inline attribute is absent from the MkDocs ID. The second
    // heading has the same visible text and could take over its link.
    const source = '# Guide\n\n[Go](#' + slug + ')\n\n## ' + marked + '\n\n## ' + plain
    await file('manual/docs/index.md', source)
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 5)
    assert.match(issue.message, /attribute/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  })
}

for (const extension of ['extra', 'markdown.extensions.footnotes']) {
  test('MkDocs checks a footnote in a heading with ' + extension, async (t) => {
    const { file, cli, env, calls } = await project(
      t,
      'markdown_extensions:\n  - ' + extension + '\n'
    )
    // Python-Markdown leaves the footnote out of the ID. The draft keeps
    // its label, so only the second heading would get the alias "setup".
    const source =
      '# Guide\n\n[Go](#setup)\n\n## Setup[^1]\n\nFirst\n\n## Setup\n\nSecond\n\n[^1]: Read more here.'
    await file('manual/docs/index.md', source)
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 5)
    assert.match(issue.message, /footnote/)
    await file('manual/docs/index.md', source.replace('Read more here.', 'Note'))
    const single = await cli(inspect, { code: 1 })
    assert.equal(single.data.issueCounts.mkdocs_heading, 1)
    assert.equal(single.data.issueCounts.broken_link, undefined)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
    await file('manual/docs/index.md', source.replace('Setup[^1]', 'Setup\n\nSee the note[^1].'))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    for (const literal of ['Match `[^1]`', 'Match \\[^1]', 'Match [^unknown]']) {
      await file('manual/docs/index.md', source.replace('Setup[^1]', literal))
      assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    }
  })
}

test('MkDocs checks nested footnote definitions before mapping a heading', async (t) => {
  const { file, cli, env, calls } = await project(t, 'markdown_extensions:\n  - footnotes\n')
  const intro = '# Guide\n\n[Go](#setup)\n\n## Setup[^1]\n\n## Setup\n\n'
  for (const prefix of ['- Note\n\n    ', '1. Note\n\n    ', '> ', '- ']) {
    await file('manual/docs/index.md', intro + prefix + '[^1]: Read more.')
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 5)
    assert.match(issue.message, /footnote/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs flags a snippet that can add a heading before the target', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.snippets\n'
  )
  const index = '# Guide\n\n[Go](other.md#setup)'
  await file('manual/docs/index.md', index)
  for (const include of ['--8<-- "section.md"', '-8<-\nsection.md\n-8<-']) {
    await file('manual/docs/other.md', '# Other\n\n' + include + '\n\n## Setup')
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 3)
    assert.match(issue.file, /other\.md$/)
    assert.match(issue.message, /snippet/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  await file('manual/docs/index.md', index.replace('#setup', ''))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await file('manual/docs/index.md', index)
  await file('manual/docs/other.md', '# Other\n\n;--8<-- "example.md"\n\n## Setup')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs keeps literal braces in paths and escaped heading text', async (t) => {
  const { file, cli } = await project(t, 'markdown_extensions:\n  - extra\n')
  await file(
    'manual/docs/index.md',
    '# Guide\n\n[Path](#get-usersid) [Text](#namecss)\n\n## GET /users/{id}\n\n## *name*\\{.css}'
  )
  const result = await cli(inspect)
  assert.equal(result.meta.planning.status, 'ready')
  assert.equal(result.data.issueCounts.missing_anchor, undefined)
})

test('MkDocs updates a reference defined inside a quote after its use', async (t) => {
  const { file, cli, env, calls } = await project(t)
  const source = '# Guide\n\n[Go][x] [Next][y]\n\n> [x]: #faq-tips\n\n> [y]: other.md#faq-tips'
  const headings = '\n\n## FAQ & Tips\n\n## FAQ Tips'
  await file('manual/docs/index.md', source + headings)
  await file('manual/docs/other.md', '# Other' + headings)
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const { records } = calls.at(-1).body
  const article = records.find((item) => item.title === 'Guide')
  const other = records.find((item) => item.title === 'Other')
  assert.ok(article.content.includes('> [x]: #faq--tips'))
  assert.ok(article.content.includes('> [y]: other.md#faq--tips'))
  assert.deepEqual(article.links, [{ url: 'other.md#faq--tips', target: other.id }])
})

test('MkDocs checks original heading lines after a carriage return', async (t) => {
  const { file, cli } = await project(t)
  await file('manual/docs/index.md', '# Guide\r\r\n## Setup\r\r\n[Go](#setup)')
  const result = await cli(inspect)
  assert.equal(result.meta.planning.status, 'ready')
  assert.equal(result.data.issueCounts.missing_anchor, undefined)
})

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
  for (const heading of ['Setup\n-----', 'Setup\n=====', '## Setup']) {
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
    ':   Wait for the result.\n\n    ```yaml\n    # default\n    timeout: 3\n    ```',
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
    // Even a valid fence cannot make a real heading in the surrounding
    // list or quote safe to count.
    await file('manual/docs/index.md', page('yaml title="a.yml"'))
    const nested = await cli(inspect, { code: 1 })
    assert.equal(nested.data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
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
  for (const block of ['```sh\n# Setup\n```', '  ```sh\n  # Setup\n  ```']) {
    await file('manual/docs/index.md', duplicateSetup(block))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready', block)
  }
  await file('manual/docs/index.md', duplicateSetup(nested[0][1]).replace('[Go](#setup_1)', ''))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

// The server saves a heading at the start of a list item as paragraph
// text. A second Setup can then point at the third one in the draft.
// Other layouts below hide a heading from one of the Markdown parsers.
for (const [name, block] of [
  ['unordered list heading', '- # Setup'],
  ['unordered list subheading', '- ## Setup'],
  ['ordered list heading', '1.  ### Setup'],
  ['wide list marker', '-    Run\n\n    ## Setup'],
  ['list continuation', '- Run\n\n    More\n\n    ## Setup'],
  ['quoted heading', '> ## Setup'],
  ['quoted underline', '> Setup\n---'],
  ['table row', '| A | B |\n|---|---|\n| 1 | 2 |\n## Setup'],
  ['indented heading or code', '    # Setup'],
  ['definition', 'Term\n:   ## Setup'],
  ['long heading marker', '####### Setup'],
  ['trailing backslash', '## Setup\\'],
]) {
  test('MkDocs stops a repeated heading link with this layout — ' + name, async (t) => {
    const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - def_list\n')
    await file('manual/docs/index.md', duplicateSetup(block))
    const check = await cli(inspect, { code: 1 })
    const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue?.file, 'docs/index.md')
    assert.ok(issue.line >= 5 && issue.line <= 5 + block.split('\n').length - 1)
    if (name === 'trailing backslash') assert.match(issue.message, /backslash/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  })
}

test('A link to a unique top-level heading works beside nested headings', async (t) => {
  const { file, cli, calls, env } = await project(t)
  const page = duplicateSetup('- ## Other')
  await file('manual/docs/index.md', page.replace('#setup_1', '#guide'))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  for (const target of ['other', 'setup', 'setup_1']) {
    await file('manual/docs/index.md', page.replace('#setup_1', '#' + target))
    assert.equal((await cli(inspect, { code: 1 })).data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

// A unique MkDocs ID can share a draft alias with an earlier heading.
// The trademark sign becomes "tm" in MkDocs and disappears in the alias.
for (const [name, titles, fragment, alias] of [
  ['trademark', ['Acme™', 'Acme', 'Acme™'], 'acme', 'acme-1'],
  ['number', ['Option', 'Option', 'Option 1', 'Option 1 1'], 'option-1', 'option-1-1'],
]) {
  test('MkDocs checks draft alias order for a unique ID with a ' + name, async (t) => {
    const { file, cli, calls, env } = await project(t)
    const headings = titles.map((title) => '## ' + title).join('\n\n')
    const intro = '# Guide\n\n[Go](#' + fragment + ')\n\n'
    await file('manual/docs/index.md', intro + '- ' + headings)
    const check = await cli(inspect, { code: 1 })
    assert.equal(check.data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)

    await file('manual/docs/index.md', intro + headings)
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    const [article] = calls.at(-1).body.records
    assert.ok(article.content.includes('[Go](#' + alias + ')'))
  })
}

test('MkDocs maps a long run of repeated numbered headings', async (t) => {
  const { file, cli, env, calls } = await project(t)
  const run = Array.from({ length: 1500 }, (_, i) => '## a_' + i).join('\n\n')
  const links = '[First](#a_1500) [Last](#a_2999)'
  const source = ['# Guide', run, run, links].join('\n\n')
  await file('manual/docs/index.md', source)
  await cli(plan, { env, code: 1 })
  const article = calls.at(-1).body.records[0]
  assert.ok(article.content.endsWith('[First](#a_0-1) [Last](#a_1499-1)'))
})

test('MkDocs fills gaps between numbered IDs in source order', async (t) => {
  const { file, cli, calls, env } = await project(t)
  const source = ['a_10', 'a_10', 'a_1', 'a_1', 'a', 'a'].map((name) => '## ' + name)
  // Python-Markdown 3.11.4 assigns a_11, a_2 and a_3 to the three repeats.
  const links = '[Ten](#a_11) [One](#a_2) [A](#a_3)'
  await file('manual/docs/index.md', ['# Guide', ...source, links].join('\n\n'))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const article = calls.at(-1).body.records[0]
  assert.ok(article.content.endsWith('[Ten](#a_10-1) [One](#a_1-1) [A](#a-1)'))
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

// MkDocs 1.6.1 renders the text inside headings before it assigns section IDs.
// These cases use Python-Markdown 3.10 and 3.11.4 with PyMdown 10.16.1 and 14.0.1.
for (const [extension, title, target, reason] of [
  ['pymdownx.emoji', ':rocket: Setup', 'setup_1', 'emoji'],
  ['pymdownx.smartsymbols', 'Setup **(c)**', 'setup', 'symbol'],
  ['pymdownx.arithmatex', '$x^2$ Setup', 'x2-setup', 'formula'],
  ['pymdownx.arithmatex', '\\(x^2\\) Setup', 'x2-setup', 'formula'],
]) {
  test('MkDocs checks section links when an extension can change ' + title, async (t) => {
    const { file, cli, env, calls } = await project(
      t,
      'markdown_extensions:\n  - ' + extension + '\n'
    )
    const before = '# Guide\n\n## '
    const after = '\n\n## Setup\n\n## Setup\n\n## x2 Setup'
    await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#' + target + ')')
    await file('manual/docs/guide.md', before + title + after)
    const report = await cli(inspect, { code: 1 })
    const issue = report.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.match(issue.file, /guide\.md$/)
    assert.equal(issue.line, 3)
    assert.ok(issue.message.includes(reason))
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)

    // The extension leaves code spans alone. Page links also remain safe.
    await file('manual/docs/guide.md', before + '`' + title + '`' + after)
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await file('manual/docs/guide.md', before + title + after)
    await file('manual/docs/index.md', '# Start\n\n[Read](guide.md)')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  })
}

for (const [extension, title, other, id, reason] of [
  ['pymdownx.inlinehilite', '`#!python setup`', 'Setup', 'setup', 'language marker'],
  ['pymdownx.inlinehilite', '``:::c++ setup``', 'Setup', 'setup', 'language marker'],
  ['smarty', 'Pre--release', 'Prerelease', 'prerelease', 'dash'],
  ['markdown.extensions.smarty', 'Self---serve', 'Selfserve', 'selfserve', 'dash'],
  [
    'pymdownx.keys',
    'Open ++ctrl+alt+delete++',
    'Open CtrlAltDel',
    'open-ctrlaltdel',
    'keyboard shortcut',
  ],
  ['pymdownx.keys', 'Go ++"Hybrid"+escape++', 'Go HybridEsc', 'go-hybridesc', 'keyboard shortcut'],
  ['attr_list', 'A&mdash;B', 'AB', 'ab', 'HTML'],
]) {
  test('MkDocs checks the heading before a second section can claim #' + id, async (t) => {
    const { file, cli, env, calls } = await project(
      t,
      'markdown_extensions:\n  - attr_list\n' +
        (extension === 'attr_list' ? '' : '  - ' + extension + '\n')
    )
    const guide = (heading) => '# Guide\n\n## ' + heading + '\n\n## ' + other
    const link = (fragment) => '# Start\n\n[Go](guide.md' + fragment + ')'
    await file('manual/docs/index.md', link('#' + id))
    await file('manual/docs/guide.md', guide(title))
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 3)
    assert.ok(issue.message.includes(reason), issue.message)
    if (reason === 'HTML') assert.match(issue.message, /actual character/)
    if (reason === 'language marker') {
      assert.match(issue.message, /Remove the language marker/)
      assert.doesNotMatch(issue.message, /use a code span/i)
    }
    assert.match(issue.message, /\{#start\}.*link/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)

    await file('manual/docs/index.md', link(''))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await file('manual/docs/guide.md', guide(title + ' {#start}'))
    await file('manual/docs/index.md', link('#start'))
    const fixed = await cli(inspect)
    assert.equal(fixed.meta.planning.status, 'ready')
    assert.equal(fixed.data.issueCounts.missing_anchor, undefined)
  })
}

test('MkDocs checks nested inlinehilite markers and leaves ordinary code alone', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.inlinehilite: {}\n'
  )
  const page = (title, id) =>
    file('manual/docs/index.md', '# Guide\n\n[Go](#' + id + ')\n\n## ' + title + '\n\n## Setup')
  await page('**`#!js setup`**', 'setup')
  const result = await cli(inspect, { code: 1 })
  const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
  assert.equal(issue.line, 5)
  assert.match(issue.message, /Remove the language marker/)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)

  for (const title of ['`setup`', '`#!python`', '` #!python setup `', '`run #!python setup`']) {
    await page(title, 'setup')
    const ok = await cli(inspect)
    assert.equal(ok.meta.planning.status, 'ready', title)
    assert.equal(ok.data.issueCounts.missing_anchor, undefined, title)
  }
  await file(
    'manual/mkdocs.yml',
    'site_name: Manual\nmarkdown_extensions:\n  - pymdownx.highlight\n'
  )
  await page('`#!python setup`', 'python-setup')
  const plain = await cli(inspect)
  assert.equal(plain.meta.planning.status, 'ready')
  assert.equal(plain.data.issueCounts.missing_anchor, undefined)
})

for (const [mode, change] of [
  ['accept', '{++## Setup++}'],
  ['reject', '{--## Setup--}'],
  ['accept', '{--\n\n## Setup\n\n--}'],
]) {
  test(
    'MkDocs checks whole sections in tracked edits with ' + mode + ' ' + change.split('\n')[0],
    async (t) => {
      const { file, cli, calls, env } = await project(
        t,
        'markdown_extensions:\n  - pymdownx.critic: {mode: ' + mode + '}\n'
      )
      const home = (text) => file('manual/docs/index.md', '# Home\n\n' + text)
      const guide = (first) =>
        file('manual/docs/guide.md', '# Guide\n\n' + first + '\n\nFirst.\n\n## Setup\n\nSecond.')
      await home('[Read](guide.md#setup)')
      await guide(change)
      const report = await cli(inspect, { code: 1 })
      const issue = report.data.issues.find((i) => i.code === 'mkdocs_heading')
      assert.match(issue.file, /guide\.md$/)
      assert.equal(issue.line, 3)
      assert.match(issue.message, /tracked changes/)
      await cli(plan, { env, code: 1 })
      assert.equal(calls.length, 0)

      await home('[Page](guide.md)')
      assert.equal((await cli(inspect)).meta.planning.status, 'ready')
      await home('[A](guide.md#setup) [B](guide.md#setup_1)')
      await guide('## Setup')
      assert.equal((await cli(inspect)).meta.planning.status, 'ready')
      await cli(plan, { env, code: 1 })
      const records = calls.find((c) => c.method === 'POST').body.records
      assert.ok(
        records
          .find((r) => r.title === 'Home')
          .content.includes('[A](guide.md#setup) [B](guide.md#setup-1)')
      )
    }
  )
}

test('MkDocs checks tracked edits before a link can move to a later heading', async (t) => {
  const { file, cli, env, calls } = await project(t)
  for (const [mode, title, later, id] of [
    ['view', '{--Old--}{++Setup++}', 'OldSetup', 'oldsetup'],
    ['accept', 'Step `{--Old--}` Setup', 'Step Setup', 'step-setup'],
    ['reject', 'Step {~~Old~>New~~} Setup', 'Step Old Setup', 'step-old-setup'],
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - pymdownx.critic: {mode: ' + mode + '}\n'
    )
    const page = (heading) =>
      file(
        'manual/docs/index.md',
        '# Guide\n\n[Go](#' + id + ')\n\n## ' + heading + '\n\n## ' + later
      )
    await page(title)
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.equal(issue.line, 5)
    assert.match(issue.message, /tracked (edits|changes)/)
    assert.doesNotMatch(issue.message, /use a code span/i)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
    await page('Normal {x} and {--option}')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  }
})

test('MkDocs warns about order-dependent links without blocking the plan', async (t) => {
  const { file, cli, calls, env } = await project(t)
  const config = (extension) =>
    file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - attr_list\n  - ' + extension + '\n'
    )
  await config('custom.titles: {label: project-option}')
  await file(
    'manual/docs/index.md',
    '# Home\n\n[First](guide.md#setup)\n\n[Second](guide.md#setup_1)\n\n[Unique](guide.md#intro)\n\n[Page](guide.md)'
  )
  await file('manual/docs/guide.md', '# Guide\n\n## Intro\n\n## Setup\n\n## Setup')
  const result = await cli(inspect)
  assert.equal(result.meta.planning.status, 'ready')
  const issues = result.data.issues.filter((item) => item.code === 'mkdocs_heading_order')
  assert.deepEqual(
    issues.map((i) => i.line),
    [3, 5]
  )
  for (const issue of issues) {
    assert.equal(issue.severity, 'warning')
    assert.match(issue.file, /index\.md$/)
    assert.match(issue.message, /custom\.titles.*built site.*draft/)
    assert.doesNotMatch(issue.message, /project-option/)
  }
  assert.equal(calls.length, 0)
  await cli(plan, { env, code: 1 })
  const records = calls.find((c) => c.method === 'POST').body.records
  assert.ok(records.find((r) => r.title === 'Home').content.includes('[Second](guide.md#setup-1)'))
  await config('pymdownx.highlight')
  assert.equal((await cli(inspect)).data.issueCounts.mkdocs_heading_order, undefined)
})

test('MkDocs checks a text-based draft alias even when the source has an explicit ID', async (t) => {
  const { file, cli, env, calls } = await project(
    t,
    'markdown_extensions:\n  - attr_list\n  - pymdownx.emoji\n'
  )
  const title = (heading) =>
    file('manual/docs/guide.md', '# Guide\n\n## ' + heading + '\n\n## AB wide start')
  await file('manual/docs/index.md', '# Start\n\n[Go](guide.md#start)')
  for (const marker of ['{.wide #start}', '{: #start }', '{ #start }', '{:#start}']) {
    await title('A&mdash;B ' + marker)
    const blocked = await cli(inspect, { code: 1 })
    const issue = blocked.data.issues.find((i) => i.code === 'mkdocs_heading')
    assert.match(issue.file, /guide\.md$/)
    assert.equal(issue.line, 3)
    assert.match(issue.message, /actual character/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
  for (const heading of [
    'A&mdash;B {#start}',
    'A&mdash;B {#start .wide}',
    'A&#8212;B {.wide #start}',
    ':rocket: Setup {: #start }',
    'A—B {.wide #start}',
  ]) {
    await title(heading)
    const fixed = await cli(inspect)
    assert.equal(fixed.meta.planning.status, 'ready', heading)
    assert.equal(fixed.data.issueCounts.missing_anchor, undefined, heading)
  }
})

test('MkDocs checks named references with --from and no project file', async (t) => {
  const { file, cli, env, calls } = await project(t)
  const options = ['manual/docs', '--from', 'mkdocs', '--map', 'map.json']
  const read = ['import', 'inspect', ...options]
  const guide = (title) => '# Guide\n\n## ' + title + '\n\n## AB'
  await file('manual/docs/index.md', '# Start\n\n[Go](guide.md#ab)')
  await file('manual/docs/guide.md', guide('A&mdash;B'))
  const blocked = await cli(read, { code: 1 })
  const issue = blocked.data.issues.find((item) => item.code === 'mkdocs_heading')
  assert.match(issue.file, /guide\.md$/)
  assert.equal(issue.line, 3)
  assert.match(issue.message, /actual character/)
  assert.doesNotMatch(issue.message, /\{#start\}/)
  await cli(['import', 'plan', ...options, '--out', 'review.json'], { env, code: 1 })
  assert.equal(calls.length, 0)

  await file('manual/docs/guide.md', guide('A—B'))
  const fixed = await cli(read)
  assert.equal(fixed.meta.planning.status, 'ready')
  assert.equal(fixed.data.issueCounts.missing_anchor, undefined)

  await file('manual/docs/guide.md', guide('A&mdash;B'))
  await file('manual/docs/index.md', '# Start\n\n[Go](guide.md)')
  assert.equal((await cli(read)).meta.planning.status, 'ready')
})

test('MkDocs points to the complex attribute before checking its dashes', async (t) => {
  const { file, cli } = await project(t, 'markdown_extensions:\n  - attr_list\n  - smarty\n')
  await file('manual/docs/index.md', '# Guide\n\n[Go](#setup)\n\n## Setup {.card--wide data-x=1}')
  const check = await cli(inspect, { code: 1 })
  const issue = check.data.issues.find((i) => i.code === 'mkdocs_heading')
  assert.equal(issue.line, 5)
  assert.match(issue.message, /attributes/)
  assert.doesNotMatch(issue.message, /a dash/)
})

test('MkDocs keeps numeric character references on the first of two matching headings', async (t) => {
  const { file, cli, env, calls } = await project(t)
  for (const reference of ['&#8212;', '&#x2014;', '&#X2014;', '&amp;']) {
    await file('manual/docs/index.md', '# Start\n\n[First](guide.md#ab)\n\n[Next](guide.md#ab_1)')
    await file('manual/docs/guide.md', '# Guide\n\n## A' + reference + 'B\n\n## AB')
    const check = await cli(inspect)
    assert.equal(check.meta.planning.status, 'ready')
    assert.equal(check.data.issueCounts.missing_anchor, undefined)
    await cli(plan, { env, code: 1 })
    const { records } = calls.filter((c) => c.method === 'POST').at(-1).body
    assert.deepEqual(
      records.find((r) => r.title === 'Start').links.map((item) => item.url),
      ['guide.md#ab', 'guide.md#ab-1']
    )
  }
})

test('MkDocs reads smart dashes in a title and ignores the attribute list', async (t) => {
  const { file, cli } = await project(t, 'markdown_extensions:\n  - attr_list\n  - smarty\n')
  const read = (title) => file('manual/docs/index.md', '# Guide\n\n[Go](#setup)\n\n## ' + title)
  await read('Setup {.card--wide}')
  const check = await cli(inspect)
  assert.equal(check.meta.planning.status, 'ready')
  assert.equal(check.data.issueCounts.missing_anchor, undefined)
  await read('Set--up {.card--wide}')
  const blocked = await cli(inspect, { code: 1 })
  assert.equal(blocked.data.issueCounts.mkdocs_heading, 1)
})

test('MkDocs accepts prices, spaced symbols and disabled syntax in headings', async (t) => {
  const { cli, file } = await project(t)
  const cases = [
    ['pymdownx.arithmatex', 'Plans from $5 to $10'],
    ['pymdownx.arithmatex', 'Prices: \\$5 or \\$10'],
    ['pymdownx.arithmatex: { generic: true }', '$x^2$ Setup'],
    ['pymdownx.arithmatex: { generic: true }', 'Setup $x$ and **more**'],
    ['pymdownx.arithmatex: { inline_syntax: [round] }', '$x^2$ Setup'],
    ['pymdownx.smartsymbols', 'Draft --> Published'],
    ['pymdownx.smartsymbols', 'Tolerance +/- 5'],
    ['pymdownx.smartsymbols: { copyright: false }', 'Setup (c)'],
    ['pymdownx.emoji', 'Run at 12:30:00'],
    ['smarty', 'Run --verbose'],
    ['smarty', 'Setup -- Linux'],
    ['smarty', "What's new"],
    ['smarty', 'Loading... "soon"'],
    ['pymdownx.extra', 'Pre--release and ++control++'],
    ['smarty', 'First -- second'],
    ['smarty', 'Start ---- end'],
    ['smarty: { smart_dashes: false }', 'Pre--release'],
    ['pymdownx.keys', 'Use C++17 and C++'],
    ['pymdownx.keys', 'Go &#39;back&#39; &amp; return'],
    ['attr_list', 'Use &lt; &gt; &quot;'],
    ['attr_list', 'Pre--release and ++ctrl+alt+delete++'],
    ['smarty', 'Try `--help`'],
    ['pymdownx.keys', 'Use `++ctrl+alt+delete++`'],
    ['attr_list', 'Type `&copy;`'],
  ]
  for (const [config, heading] of cases) {
    await file('manual/mkdocs.yml', 'site_name: Manual\nmarkdown_extensions:\n  - ' + config + '\n')
    await file(
      'manual/docs/index.md',
      '# Start\n\n[Go](#setup_1)\n\n## ' + heading + '\n\n## Setup\n\n## Setup'
    )
    const report = await cli(inspect)
    assert.equal(report.meta.planning.status, 'ready', heading)
    assert.equal(report.data.issueCounts.missing_anchor, undefined, heading)
  }
})

test('MkDocs recognizes formulas across emphasis and checks the project settings', async (t) => {
  const { cli, file, env, calls } = await project(t)
  for (const [settings, heading, fragment] of [
    ['pymdownx.arithmatex', '$f^*(x) = g^*(x)$ Setup', 'fx-gx-setup'],
    ['pymdownx.arithmatex: { smart_dollar: false }', '$ x $ Setup', 'x-setup'],
    ['pymdownx.arithmatex: { generic: true }', '$_ABC_$ Setup', 'abc-setup'],
    ['pymdownx.smartsymbols', '--> Setup', 'setup'],
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - ' + settings + '\n'
    )
    await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#' + fragment + ')')
    const page =
      '---\ntitle: More\n---\n# Guide\n\n## ' +
      heading +
      '\n\n## fx gx Setup\n\n## x Setup\n\n## abc Setup\n\n## Setup'
    await file('manual/docs/guide.md', page.replaceAll('\n', '\r\n'))
    const result = await cli(inspect, { code: 1 })
    const issue = result.data.issues.find((item) => item.code === 'mkdocs_heading')
    assert.match(issue.file, /guide\.md$/)
    assert.equal(issue.line, 6)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs keeps explicit IDs when extensions change the heading text', async (t) => {
  const { file, cli, calls, env } = await project(t)
  await file(
    'manual/docs/index.md',
    '# Home\n\n[Start](guide.md#start)\n\n[One](guide.md#setup)\n\n[Two](guide.md#setup_1)'
  )
  for (const [extension, heading] of [
    ['pymdownx.emoji', ':rocket: Setup'],
    ['pymdownx.smartsymbols', 'Setup (c)'],
    ['pymdownx.arithmatex', '$x^2$ Setup'],
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - attr_list\n  - ' + extension + '\n'
    )
    await file(
      'manual/docs/guide.md',
      '# Guide\n\n## ' + heading + ' {#start}\n\n## Setup\n\n## Setup'
    )
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    const home = calls.at(-1).body.records.find((r) => r.title === 'Home')
    assert.deepEqual(
      home.links.map((link) => link.url),
      ['guide.md#start', 'guide.md#setup', 'guide.md#setup-1']
    )
  }
})

test('MkDocs distinguishes an explicit ID from a class or literal braces', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - attr_list\n  - pymdownx.emoji\n'
  )
  for (const tail of [' {.wide}', ' {#start} ## ']) {
    await file(
      'manual/docs/index.md',
      '# Home\n\n[Read](#setup)\n\n## :rocket: Setup' + tail + '\n\n## Setup'
    )
    assert.equal((await cli(inspect, { code: 1 })).data.issueCounts.mkdocs_heading, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs keeps attribute text before closing hashes followed by spaces', async (t) => {
  const { file, cli, env, calls } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file(
    'manual/docs/index.md',
    '# Start\n\n[First](guide.md#setup)\n\n[Second](guide.md#setup_1)\n\n[Wide](guide.md#setup-wide)'
  )
  for (const spaces of ['  ', '\t', '']) {
    const source =
      '# Guide\n\n## Setup {.wide} ##' + spaces + '\n\n## Setup\n\n## Setup\n\n## Setup-wide'
    await file('manual/docs/guide.md', source.replaceAll('\n', '\r\n'))
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    const { records } = calls.at(-1).body
    const start = records.find((r) => r.title === 'Start')
    assert.deepEqual(
      start.links.map((link) => link.url),
      (spaces ? ['setup', 'setup-1', 'setup-wide'] : ['setup-wide', 'setup', 'setup-wide-1']).map(
        (id) => 'guide.md#' + id
      )
    )
  }
})

test('MkDocs reports a tab before closing hashes when it changes the link target', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file('manual/docs/index.md', '# Start\n\n[Wide](guide.md#setup-wide)')
  const source = '# Guide\n\n## Setup {.wide}\t# \t\n\n## Setup-wide'
  await file('manual/docs/guide.md', source)
  const check = await cli(inspect, { code: 1 })
  const issue = check.data.issues.find((item) => item.code === 'mkdocs_heading')
  assert.equal(issue.line, 3)
  assert.match(issue.message, /tab before the closing/)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
  await file('manual/docs/guide.md', source.replace('\t#', ' #'))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs keeps an ID in the title when closing hashes have trailing spaces', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  attr_list: {}\n')
  await file(
    'manual/docs/index.md',
    '# Start\n\n[First](guide.md#setup-next)\n\n[Second](guide.md#setup)'
  )
  await file('manual/docs/guide.md', '# Guide\n\n## Setup {#next} ## \n\n## Setup')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  const start = calls.at(-1).body.records.find((r) => r.title === 'Start')
  assert.deepEqual(
    start.links.map((link) => link.url),
    ['guide.md#next', 'guide.md#setup']
  )
})

test('MkDocs checks only the inline extensions the project enables', async (t) => {
  const { file, cli } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file(
    'manual/docs/index.md',
    '# Start\n\n[Go](#setup_1)\n\n## :rocket: Setup (c) $x$\n\n## Setup\n\n## Setup'
  )
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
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

test('MkDocs distinguishes attached closing hashes from literal attribute text', async (t) => {
  const { file, cli, env, calls } = await project(t, 'markdown_extensions:\n  - attr_list\n')
  await file(
    'manual/docs/index.md',
    '# Start\n\n[First](guide.md#setup)\n\n[Second](guide.md#setup_1)\n\n[Wide](guide.md#setup-wide)'
  )
  for (const [title, attached] of [
    ['## Setup {.wide}##', true],
    ['## Setup {.wide}### ', false],
    ['## Setup {.wide}## ##', false],
    ['Setup {.wide}##\n-----', false],
  ]) {
    await file(
      'manual/docs/guide.md',
      ['# Guide', title, '## Setup', '## Setup', '## Setup wide']
        .join('\n\n')
        .replaceAll('\n', '\r\n')
    )
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    const start = calls.at(-1).body.records.find((r) => r.title === 'Start')
    assert.deepEqual(
      start.links.map((l) => l.url),
      (attached ? ['setup-wide', 'setup', 'setup-wide-1'] : ['setup', 'setup-1', 'setup-wide']).map(
        (id) => 'guide.md#' + id
      ),
      title
    )
  }
})
test('MkDocs warns when the pages folder omits the project settings for section links', async (t) => {
  const { file, cli } = await project(t, 'markdown_extensions:\n  - pymdownx.emoji\n')
  const read = ['import', 'inspect', 'manual/docs', '--from', 'mkdocs', '--map', 'map.json']
  await file('manual/docs/guide.md', '# Guide\n\n## :rocket: Setup\n\n## Setup')
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#setup) [Again](guide.md#setup)')
  const part = await cli(read)
  assert.equal(part.data.issueCounts.mkdocs_project_missing, 1)
  const warning = part.data.issues.find((i) => i.code === 'mkdocs_project_missing')
  assert.equal(warning.severity, 'warning')
  assert.match(warning.message, /mkdocs\.yml.*section/i)
  assert.equal((await cli(inspect, { code: 1 })).data.issueCounts.mkdocs_project_missing, undefined)
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md)')
  assert.equal((await cli(read)).data.issueCounts.mkdocs_project_missing, undefined)
})
test('MkDocs links to other sections survive emoji collisions and still catch real clashes', async (t) => {
  const { file, cli, env, calls } = await project(t, 'markdown_extensions:\n  - pymdownx.emoji\n')
  await file(
    'manual/docs/guide.md',
    '# Guide\n\n## :rocket: Setup\n\n## Setup\n\n## :star: Setup\n\n## Download'
  )
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#download)')
  const unrelated = await cli(inspect)
  assert.equal(unrelated.meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  assert.equal(
    calls.at(-1).body.records.find((r) => r.title === 'Start').links[0].url,
    'guide.md#download'
  )
  const before = calls.length
  for (const [heading, other, link] of [
    [':rocket: Setup', 'Setup', 'setup'],
    [':rocket: Setup', 'Setup', 'setup_1'],
    ['Setup :rocket:', 'Setup', 'setup_1'],
    ['a:rocket:b', 'AB', 'ab'],
    ['std::rocket::build', 'stdbuild', 'stdbuild'],
    ['12:1234:00', '1200', '1200'],
    [':rocket: Setup', 'Rocket Setup', 'rocket-setup'],
    [':rocket: :star: Setup', 'Setup', 'setup_1'],
  ]) {
    await file('manual/docs/guide.md', '# Guide\n\n## ' + heading + '\n\n## ' + other)
    await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#' + link + ')')
    const problem = await cli(inspect, { code: 1 })
    const issue = problem.data.issues.find((i) => i.code === 'mkdocs_heading')
    assert.equal(issue.line, 3)
    assert.match(issue.message, /emoji/)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, before)
  }
})
test('MkDocs keeps literal colons in identifiers and addresses with the emoji extension', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - pymdownx.emoji\n')
  const titles = [
    'std::vector::push_back',
    'Foo::Bar::baz',
    'arn:aws:s3:::bucket',
    'localhost:8080:80',
    ':root:hover',
  ]
  const ids = ['stdvectorpush_back', 'foobarbaz', 'arnawss3bucket', 'localhost808080', 'roothover']
  await file('manual/docs/guide.md', '# Guide\n\n' + titles.map((s) => '## ' + s).join('\n\n'))
  const links = ids.map((s) => 'guide.md#' + s)
  await file(
    'manual/docs/index.md',
    '# Start\n\n' + links.map((url) => '[Read](' + url + ')').join('\n\n')
  )
  const seen = await cli(inspect)
  assert.equal(seen.data.issueCounts.mkdocs_heading, undefined)
  assert.equal(seen.data.issueCounts.missing_anchor, undefined)
  await cli(plan, { env, code: 1 })
  assert.deepEqual(
    calls
      .at(-1)
      .body.records.find((r) => r.title === 'Start')
      .links.map((l) => l.url),
    links
  )
})
test('MkDocs checks a unique section ID derived from a possible emoji', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - pymdownx.emoji\n')
  await file('manual/docs/guide.md', '# Guide\n\n## :rocket: Quick start')
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#quick-start)')
  const report = await cli(inspect)
  assert.equal(report.data.issueCounts.mkdocs_emoji, 1)
  assert.equal(report.data.issueCounts.missing_anchor, undefined)
  await cli(plan, { env, code: 1 })
  assert.equal(
    calls.at(-1).body.records.find((r) => r.title === 'Start').links[0].url,
    'guide.md#rocket-quick-start'
  )
})
test('MkDocs separates literal examples in code from tracked changes to headings', async (t) => {
  const { file, cli, env, calls } = await project(t)
  await file('manual/docs/index.md', '# Guide\n\n[Read](edit.md#setup)')
  for (const mode of ['accept', 'reject', 'view']) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - pymdownx.critic: {mode: ' + mode + '}\n'
    )
    const snippet = [
      '# Example',
      '```text\n{--flag--}\n```',
      'Use `{== x ==}` and `{~~x~~}`.',
    ].join('\n\n')
    await file('manual/docs/edit.md', snippet + '\n\n## Setup')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    for (const edit of ['{--\n\n## Setup\n\n--}', '## `{== x ==}` Setup']) {
      await file('manual/docs/edit.md', snippet + '\n\n' + edit + '\n\n## Setup')
      const stopped = await cli(inspect, { code: 1 })
      const issue = stopped.data.issues.find((i) => i.code === 'mkdocs_heading')
      assert.equal(issue.line, 9)
      assert.match(issue.message, /tracked changes/)
      await cli(plan, { env, code: 1 })
      assert.equal(calls.length, 0)
    }
  }
})

test('MkDocs checks tracked edits that expose a closing code fence', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.critic: {mode: accept}\n'
  )
  await file('manual/docs/index.md', '# Home\n\n[Setup](example.md#setup)')
  for (const mark of ['```', '~~~']) {
    const source = [
      '# Example',
      mark + '\n{--hide--}' + mark,
      '## Setup',
      mark,
      '## Setup',
      '## Setup',
    ].join('\n\n')
    await file('manual/docs/example.md', source)
    const stopped = await cli(inspect, { code: 1 })
    assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 4)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs checks emoji with another replacement before choosing a section', async (t) => {
  const { file, cli, calls, env } = await project(t)
  await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#setup)')
  for (const [ext, title] of [
    ['smarty', 'Setup -- :rocket:'],
    ['smarty', ':rocket: -- Setup'],
    ['pymdownx.smartsymbols', ':rocket: --> Setup'],
    ['pymdownx.smartsymbols', ':rocket: +/- Setup'],
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  - pymdownx.emoji\n  - ' + ext + '\n'
    )
    await file('manual/docs/guide.md', '# Guide\n\n## ' + title + '\n\n## Setup')
    const stopped = await cli(inspect, { code: 1 })
    assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 3)
    await cli(plan, { env, code: 1 })
    assert.equal(calls.length, 0)
  }
})

test('MkDocs checks substitutions that span code samples and a heading', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.critic: {mode: accept}\n'
  )
  await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#setup)')
  const example = [
    '# Guide',
    'Use `{~~x~~}`.',
    '## Setup',
    'Use version `~> 2`.',
    'Use `{~~y~~}`.',
    '## Setup',
  ].join('\n\n')
  await file('manual/docs/guide.md', example)
  const stopped = await cli(inspect, { code: 1 })
  assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 3)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
  await file('manual/docs/guide.md', example.replace('~> 2', '2'))
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs checks tracked edits inside a quoted fence with standard fences', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.critic: {mode: accept}\n'
  )
  await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#setup)')
  const sample = ['```text', '', 'Setup', '{--x--}---', '```']
  const quoted = sample.map((s) => ('> ' + s).trimEnd()).join('\n')
  await file('manual/docs/guide.md', '# Guide\n\n' + quoted + '\n\n## Setup')
  const stopped = await cli(inspect, { code: 1 })
  assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 6)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
  await file('manual/docs/guide.md', '# Guide\n\n' + sample.join('\n') + '\n\n## Setup')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

test('MkDocs checks heading order when the emoji link needs a numbered draft ID', async (t) => {
  const { file, cli, calls, env } = await project(t, 'markdown_extensions:\n  - pymdownx.emoji\n')
  await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#setup)')
  await file('manual/docs/guide.md', '# Guide\n\n- ## Rocket Setup\n\n## :rocket: Setup')
  const stopped = await cli(inspect, { code: 1 })
  assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 3)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
})

test('MkDocs checks accented emoji codes in Twemoji projects', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.emoji:\n      emoji_index: !!python/name:pymdownx.emoji.twemoji\n'
  )
  await file('manual/docs/guide.md', '# Guide\n\n## :piñata: Setup\n\n## Setup\n\n## Download')
  await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#setup)')
  const stopped = await cli(inspect, { code: 1 })
  assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 3)
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
  await file('manual/docs/index.md', '# Start\n\n[Download](guide.md#download)')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
})

// In MkDocs, text and sprite generators can turn :one: into a keycap
// containing the digit 1. It is the first heading that owns #step-1.
for (const generator of [
  'pymdownx.emoji.to_alt',
  'pymdownx.emoji.to_png_sprite',
  'pymdownx.emoji.to_svg_sprite',
  'example.custom.to_svg',
]) {
  test(
    'MkDocs checks section links with a text or unknown emoji generator ' + generator,
    async (t) => {
      const { file, cli, calls, env } = await project(
        t,
        'markdown_extensions:\n  - attr_list\n  - pymdownx.emoji:\n' +
          '      emoji_index: !!python/name:pymdownx.emoji.twemoji\n' +
          '      emoji_generator: !!python/name:' +
          generator +
          '\n'
      )
      await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#step-1)')
      await file('manual/docs/guide.md', '# Guide\n\n## Step :one:\n\n## Step 1')
      const stopped = await cli(inspect, { code: 1 })
      const issue = stopped.data.issues.find((i) => i.code === 'mkdocs_heading')
      assert.equal(issue.file, 'docs/guide.md')
      assert.equal(issue.line, 3)
      assert.match(issue.message, /emoji generator.*section links to this page.*unique ID/)
      assert.equal(stopped.meta.planning.status, 'blocked')
      assert.doesNotMatch(JSON.stringify(stopped), /example\.custom|!!python/)
      await cli(plan, { env, code: 1 })
      assert.equal(calls.length, 0)
      await file('manual/docs/index.md', '# Start\n\n[Read](guide.md)')
      assert.equal((await cli(inspect)).meta.planning.status, 'ready')
      await file('manual/docs/guide.md', '# Guide\n\n## Step :one: {#first}\n\n## Step 1')
      await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#first)')
      assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    }
  )
}

test('MkDocs keeps links to numbered headings with the Material emoji generator', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.emoji:\n' +
      '      emoji_index: !!python/name:material.extensions.emoji.twemoji\n' +
      '      emoji_generator: !!python/name:material.extensions.emoji.to_svg\n'
  )
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#step-1)')
  await file('manual/docs/guide.md', '# Guide\n\n## Step :one:\n\n## Step 1')
  assert.equal((await cli(inspect)).meta.planning.status, 'ready')
  await cli(plan, { env, code: 1 })
  assert.equal(
    calls.at(-1).body.records.find((r) => r.title === 'Start').links[0].url,
    'guide.md#step-1'
  )
})

test('MkDocs checks emoji generator tags in a mapping and keeps image generators usable', async (t) => {
  const { file, cli, calls, env } = await project(t)
  await file('manual/docs/index.md', '# Start\n\n[Read](guide.md#step-1)')
  await file('manual/docs/guide.md', '# Guide\n\n## Step :one:\n\n## Step 1')
  for (const generator of [
    'pymdownx.emoji.to_png',
    'pymdownx.emoji.to_svg',
    'material.extensions.emoji.to_svg',
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  pymdownx.emoji:\n    emoji_generator: !!python/name:' +
        generator +
        " ''\n"
    )
    const scan = await cli(inspect)
    assert.equal(scan.meta.planning.status, 'ready')
    assert.equal(scan.data.issueCounts.mkdocs_extension, 1)
    await cli(plan, { env, code: 1 })
    assert.equal(
      calls.at(-1).body.records.find((r) => r.title === 'Start').links[0].url,
      'guide.md#step-1'
    )
  }
  const before = calls.length
  for (const setting of [
    '!!python/name:pymdownx.emoji.to_alt',
    '!!python/name:custom.render',
    '"pymdownx.emoji.to_png"',
  ]) {
    await file(
      'manual/mkdocs.yml',
      'site_name: Manual\nmarkdown_extensions:\n  pymdownx.emoji:\n    emoji_generator: ' +
        setting +
        '\n'
    )
    const check = await cli(plan, { env, code: 1 })
    assert.equal(check.data.issueCounts.mkdocs_heading, 1)
    assert.equal(calls.length, before)
  }
})

test('MkDocs reserves explicit section IDs before assigning emoji IDs', async (t) => {
  const { file, cli, calls, env } = await project(
    t,
    'markdown_extensions:\n  - pymdownx.emoji\n  - attr_list\n'
  )
  for (const [reserved, conflicting] of [
    ['setup', 'setup_1'],
    ['setup_1', 'setup'],
  ]) {
    await file(
      'manual/docs/guide.md',
      '# Guide\n\n## :rocket: Setup\n\n## Other {#' + reserved + '}\n\n## Setup'
    )
    await file('manual/docs/index.md', '# Start\n\n[Other](guide.md#' + reserved + ')')
    assert.equal((await cli(inspect)).meta.planning.status, 'ready')
    await cli(plan, { env, code: 1 })
    assert.equal(
      calls.at(-1).body.records.find((r) => r.title === 'Start').links[0].url,
      'guide.md#' + reserved
    )
    await file('manual/docs/index.md', '# Start\n\n[Setup](guide.md#' + conflicting + ')')
    const stopped = await cli(inspect, { code: 1 })
    assert.equal(stopped.data.issues.find((i) => i.code === 'mkdocs_heading').line, 3)
  }
})
