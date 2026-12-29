import test from 'node:test'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { mock, sandbox } from './helpers.mjs'

test('a rejected option never implies the supplied folder is missing', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('export/subfolder/start.md', '# Hello\n\nA paragraph.')
  const args = ['import', 'inspect', 'export']
  for (const flag of [
    '--recursive',
    '--recursive=private-value',
    '--path',
    '--verbosee',
    '--other=private-value',
  ]) {
    const { error } = await cli([...args, flag], { code: 2 })
    assert.doesNotMatch(JSON.stringify(error), /private-value|Give a file or folder path/)
    assert.deepEqual(error.helpArgs, ['commands', 'import', 'inspect', '--json'])
    if (flag.startsWith('--recursive')) assert.match(error.hint, /Remove --recursive.*subfolders/)
    else assert.doesNotMatch(error.hint, /subfolders/)
    if (flag === '--path') {
      assert.match(error.hint, /Remove --path.*your file or folder path/)
      assert.doesNotMatch(error.hint, /\.\/export/)
    }
    if (flag === '--verbosee') assert.equal(error.suggestion, '--verbose')
  }
  assert.equal((await cli(args)).data.readiness.ready, 1)
})

test('a numeric range is enough in a terminal while agents keep the schema', async (t) => {
  const { cli } = await sandbox(t)
  const args = ['posts', 'list', '--limit', 'not-a-number']
  const { stderr } = await cli([...args, '--human'], { code: 2 })
  assert.match(stderr, /whole number from 1 to 100/)
  assert.doesNotMatch(stderr, /--help|not-a-number/)
  assert.deepEqual((await cli(args, { code: 2 })).error.helpArgs, [
    'commands',
    'posts',
    'list',
    '--json',
  ])
})

test('a missing ID and the offline help both show how to find a visible article', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({}, 403))
  const args = ['articles', 'get']
  const { error } = await cli(args, { env, code: 2 })
  assert.match(error.hint, /quackback articles list/)
  assert.deepEqual(error.helpArgs, ['commands', 'articles', 'get', '--json'])
  const schema = await cli(error.helpArgs, { env })
  assert.match(schema.data.argumentHint, /quackback articles list/)
  const help = await cli([...args, '--help', '--json'], { env })
  assert.match(help.data.help, /quackback articles list/)
  assert.equal(calls.length, 0)
})

test('a parser error points to the correct offline command schema', async (t) => {
  const { cli } = await sandbox(t)
  for (const [args, path, suggestion] of [
    [['import', 'inspec'], ['import', 'inspect'], 'inspect'],
    [
      ['import', 'inspect'],
      ['import', 'inspect'],
    ],
    [['posts', 'list', '--limt', 'private-value'], ['posts', 'list'], '--limit'],
    [
      ['posts', 'list', '--limit', 'private-value'],
      ['posts', 'list'],
    ],
    [
      ['posts', 'list', '--limit'],
      ['posts', 'list'],
    ],
    [
      ['posts', 'list', 'private-value'],
      ['posts', 'list'],
    ],
    [
      ['auth', 'login', '--private-value'],
      ['auth', 'login'],
    ],
    [
      ['posts', 'delete', '--private-value'],
      ['posts', 'delete'],
    ],
  ]) {
    const result = await cli(args, { code: 2 })
    assert.equal(result.error.code, 'invalid_usage')
    assert.equal(result.error.suggestion, suggestion)
    assert.deepEqual(result.error.helpArgs, ['commands', ...path, '--json'])
    assert.ok(
      result.error.hint.includes('command schema, run quackback ' + result.error.helpArgs.join(' '))
    )
    assert.doesNotMatch(JSON.stringify(result), /private-value/)
    const schema = await cli(result.error.helpArgs)
    assert.deepEqual(schema.data.path, path)
    assert.ok(schema.data.example)
  }
})

test('unknown commands keep the last valid group without quoting user input', async (t) => {
  const { cli } = await sandbox(t)
  for (const args of [['commands', 'import'], ['help', 'import'], ['import']]) {
    const { error } = await cli([...args, 'private-value'], { code: 2 })
    assert.deepEqual(error.helpArgs, ['commands', 'import', '--json'])
    assert.match(error.hint, /quackback import --help/)
    assert.doesNotMatch(JSON.stringify(error), /private-value/)
    const group = await cli(error.helpArgs)
    assert.ok(group.data.length > 1)
    assert.ok(group.data.every((x) => x.path[0] === 'import'))
  }
  for (const args of [
    ['private-value'],
    ['help', 'private-value'],
    ['help', '--unknown'],
    ['help', 'help', 'private-value'],
  ]) {
    const { error } = await cli(args, { code: 2 })
    assert.deepEqual(error.helpArgs, ['--help', '--json'])
    assert.match((await cli(error.helpArgs)).data.help, /Usage/)
  }
})

test('human usage errors show what the command takes and where to get help', async (t) => {
  const { cli } = await sandbox(t)
  const { stdout, stderr } = await cli(['import', 'inspect', '--human'], { code: 2 })
  assert.equal(stdout, '')
  assert.match(stderr, /file or folder path/)
  assert.match(stderr, /quackback import inspect \.\/export/)
  assert.match(stderr, /quackback import inspect --help/)
  assert.doesNotMatch(stderr, /command schema/)
  const extra = await cli(['posts', 'list', 'private-value', '--human'], { code: 2 })
  assert.match(extra.stderr, /takes no (positional )?arguments/)
  assert.doesNotMatch(extra.stderr, /private-value/)
})

test('a blocked row gives the same first fix in JSON and on stderr', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('posts.csv', 'source_id,title,content,author_name\nabc,,Test post,Avery\n')
  const args = ['import', 'inspect', 'posts.csv']
  const { data, error, meta } = await cli(args, { code: 1 })
  assert.equal(error.code, 'validation_failed')
  assert.equal(error.retryable, false)
  assert.equal(error.issueCode, 'missing_title')
  assert.match(error.hint, /row 2/i)
  assert.match(error.hint, /In a text editor, go to line 2/)
  assert.equal(data.issues[0].line, 2)
  assert.match(error.hint, /title/i)
  assert.equal(data.readiness.blocked, 1)
  assert.equal(meta.uploaded, false)
  const { stderr, stdout } = await cli([...args, '--human'], { code: 1 })
  assert.match(stdout, /posts\.csv · row 2 · line 2 · title/)
  assert.ok(stderr.includes(error.hint))
})

test('CSV row numbers count the header, skip blank records and keep multiline fields together', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'posts.csv',
    'source_id,title,content,author_name\n\na,Title,"one\ntwo",Avery\nb,,Text,Sky\n'
  )
  const { error, data } = await cli(['import', 'inspect', 'posts.csv'], { code: 1 })
  assert.equal(data.issues[0].row, 3)
  assert.equal(data.issues[0].line, 5)
  assert.match(error.hint, /^In a text editor, go to line 5\. Add a title\. This is row 3\./)
  assert.match(error.hint, /counts the header and skips empty rows.*quoted field/)
  await file('posts.jsonl', '{"source_id":"b","title":"","content":"Text","author_name":"Sky"}\n')
  const json = await cli(['import', 'inspect', 'posts.jsonl'], { code: 1 })
  assert.match(json.error.hint, /Check row 1/)
  assert.doesNotMatch(json.error.hint, /text editor/i)
  assert.equal(json.data.issues[0].line, undefined)
})

test('file lines count skipped records, escaped quotes and all supported line endings', async (t) => {
  const { cli, file } = await sandbox(t)
  for (const [ext, sep, eol] of [
    ['csv', ',', '\r\n'],
    ['tsv', '\t', '\n'],
    ['csv', ',', '\r'],
  ]) {
    const source = 'posts.' + ext
    const rows = [
      '',
      ['source_id', 'title', 'author_name'].join(sep),
      '""',
      ['one', '"a ""quoted""' + eol + 'title"', 'Jo'].join(sep),
      '',
      ['private-record-id', '', 'Private name'].join(sep),
    ]
    await file(source, rows.join(eol))
    const { data, error } = await cli(['import', 'inspect', source], { code: 1 })
    assert.equal(data.issues[0].row, 3)
    assert.equal(data.issues[0].line, 7)
    assert.match(error.hint, /line 7.*row 3/)
    assert.doesNotMatch(JSON.stringify({ data, error }), /private-record-id|Private name/)
  }
})

test('a blank line with a different line ending points to the visible CSV record', async (t) => {
  const { cli, file } = await sandbox(t)
  for (const blank of ['\n', '\r']) {
    const rows = [
      'source_id,title,author_name',
      'one,OK,Jo',
      blank + 'private-record-id,,Private name',
      'three,,Jo',
    ]
    await file('posts.csv', rows.join('\r\n') + '\r\n')
    const { data, error } = await cli(['import', 'inspect', 'posts.csv'], { code: 1 })
    assert.deepEqual(
      data.issues.map(({ row, line }) => [row, line]),
      [
        [3, 4],
        [4, 5],
      ]
    )
    assert.match(error.hint, /line 4.*row 3.*Review the Issues list/)
    assert.doesNotMatch(JSON.stringify({ data, error }), /private-record-id|Private name/)
  }
})

test('the 1 MiB CSV limit applies to each physical line in UTF-8', async (t) => {
  const { cli, file } = await sandbox(t)
  const inspect = ['import', 'inspect', 'posts.csv']
  const header = 'source_id,title,author_name,content'
  const size = 1024 * 1024
  const rows = Array.from({ length: 1200 }, (_, i) => `${i},Title ${i},Jo,${'x'.repeat(900)}`)
  await file('posts.csv', [header, ...rows, 'last,,Jo,Text'].join('\r'))
  const { data } = await cli(inspect, { code: 1 })
  assert.equal(data.readiness.ready, rows.length)
  assert.equal(data.issues[0].line, rows.length + 2)
  for (const end of ['\r', '\n', '\r\n']) {
    const start = 'one,,Jo,'
    const line = start + 'é'.repeat((size - start.length) / 2)
    assert.equal(Buffer.byteLength(line), size)
    await file('posts.csv', header + end + line + end)
    const atLimit = await cli(inspect, { code: 1 })
    assert.equal(atLimit.data.issues[0].line, 2)
    await file('posts.csv', header + end + line + 'x' + end)
    const over = await cli(inspect, { code: 11 })
    assert.equal(over.error.code, 'incomplete_scan')
    assert.equal(over.error.issueCode, 'line_too_long')
    assert.equal(over.error.line, 2)
    assert.equal(over.error.file, 'posts.csv')
    assert.match(over.error.message, /Line 2 in posts.csv exceeds 1 MiB.*stopped without results/)
    assert.match(
      over.error.hint,
      /Keep the original file.*copy.*line breaks.*data owner.*shorten.*Removed text.*import.*Check the copy/
    )
    assert.equal(over.data, null)
    assert.equal(over.meta.complete, false)
    assert.equal(over.error.retryable, false)
  }
})

test('an oversized TSV line reports its location without showing private fields or credentials', async (t) => {
  const { cli, file } = await sandbox(t)
  const source = 'data/private@example.test/qb_PRIVATE_TOKEN_123.tsv'
  const text =
    'source_id\ttitle\r\n\r\nfirst\t"two\nlines"\rhidden-name\t' + 'x'.repeat(1024 * 1024)
  await file(source, text)
  const args = ['import', 'inspect', 'data']
  const result = await cli(args, { code: 11 })
  assert.equal(result.error.file, '[address]/[credential].tsv')
  assert.equal(result.error.line, 5)
  const { stderr } = await cli([...args, '--human'], { code: 11 })
  assert.match(stderr, /Line 5.*exceeds 1 MiB.*stopped/)
  assert.match(stderr, /Keep the original file/)
  assert.doesNotMatch(JSON.stringify(result) + stderr, /hidden-name|private@|PRIVATE_TOKEN/)
})

test('warnings cannot hide the reason the import failed', async (t) => {
  const { cli, file } = await sandbox(t)
  const rows = Array.from({ length: 100 }, (_, i) => ',Idea ' + i + ',Avery')
  await file('posts.csv', ['source_id,title,author_name', ...rows, 'last,,Avery'].join('\n'))
  const args = ['import', 'inspect', 'posts.csv']
  const { data, error } = await cli(args, { code: 1 })
  assert.equal(data.issueCounts.missing_source_ids, 100)
  assert.equal(data.issueCounts.missing_title, 1)
  assert.equal(data.issuesTruncated, true)
  assert.equal(data.issues.length, 100)
  assert.equal(data.issues[0].code, 'missing_title')
  assert.equal(error.issueCode, data.issues[0].code)
  assert.match(error.hint, /row 102/i)
  assert.equal(data.issues[0].line, 102)
  const { stdout } = await cli([...args, '--human'], { code: 1 })
  assert.match(stdout, /row 102.*title/)
})

test('help for an invalid write stays offline and contains no user arguments', async (t) => {
  const { cli } = await sandbox(t)
  const { error } = await cli(
    ['--profile', 'private-name', 'import', 'plan', 'private-folder', '--private-value'],
    { code: 2 }
  )
  assert.deepEqual(error.helpArgs, ['commands', 'import', 'plan', '--json'])
  assert.doesNotMatch(JSON.stringify(error), /private-|--yes|Use quackback import plan/)
  assert.equal(
    error.hint,
    'Run quackback import plan --help. For the command schema, run quackback commands import plan --json.'
  )
  const schema = await cli(error.helpArgs)
  assert.deepEqual(schema.data.path, ['import', 'plan'])
  assert.equal(schema.data.effect, 'stage')
})

test('an unsupported local format leads to the right offline guide or format list', async (t) => {
  const { cli } = await sandbox(t)
  for (const id of ['zendesk-support', 'zip', 'website']) {
    const args = ['import', 'inspect', 'private-folder', '--from', id]
    const { error } = await cli(args, { code: 2 })
    assert.equal(error.code, 'invalid_usage')
    assert.deepEqual(error.helpArgs, ['guide', 'import', id, '--json'])
    if (id === 'zip') assert.match(error.message, /Leave out --from zip/)
    assert.equal((await cli(error.helpArgs)).data.id, id)
    const { stderr } = await cli([...args, '--human'], { code: 2 })
    assert.ok(stderr.includes('quackback guide import ' + id))
    assert.doesNotMatch(stderr, /private-folder/)
  }
  const { error } = await cli(['import', 'inspect', 'private-folder', '--from', 'private-value'], {
    code: 2,
  })
  assert.deepEqual(error.helpArgs, ['import', 'sources', '--search', 'inspect', '--json'])
  assert.doesNotMatch(JSON.stringify(error), /private-|guide-only|Supported values/)
  const choices = await cli(error.helpArgs)
  const all = await cli(['import', 'sources'])
  assert.deepEqual(
    choices.data,
    all.data.filter((item) => item.support === 'inspect')
  )
})

test('pasted URLs and --from website lead to the same offline guide', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({}, 403))
  for (const source of [
    ['https://docs.example.invalid/private-input?key=private-value'],
    ['https://docs.example.invalid/private-input?key=private-value', '--from', 'website'],
    ['./private-input', '--from', 'website'],
  ]) {
    const args = ['import', 'inspect', ...source]
    const { error } = await cli(args, { env, code: 2 })
    assert.equal(error.code, 'invalid_usage')
    assert.deepEqual(error.helpArgs, ['guide', 'import', 'website', '--json'])
    assert.match(error.message, /local files and folders/)
    if (source[0].startsWith('./')) assert.match(error.message, /Remove --from website/)
    else assert.doesNotMatch(error.message, /--from/)
    assert.match(error.hint, /quackback guide import website.*workspace server/)
    const { stderr } = await cli([...args, '--human'], { env, code: 2 })
    assert.ok(stderr.includes(error.hint))
    assert.doesNotMatch(stderr + JSON.stringify(error), /private-input|private-value|qb_TEST/)
  }
  for (const source of ['website', 'mintlify', 'docusaurus']) {
    const args = ['guide', 'import', source]
    const { data, meta } = await cli(args, { env })
    const { stdout } = await cli([...args, '--human'], { env })
    assert.equal(meta.offline, true)
    assert.match(data.websitePlan.setup, /quackback categories list.*quackback members list/)
    assert.ok(data.websitePlan.setup.includes('Replace ' + data.websitePlan.mapping.source))
    assert.match(data.websitePlan.setup, /with docs: followed by a unique, permanent name/)
    assert.match(
      data.websitePlan.setup,
      /Keep the field names.*targetCategoryId value.*authorId value/
    )
    if (source === 'website') assert.match(stdout, /quackback guide import markdown/)
    assert.match(data.websitePlan.files, /quackback import apply --help/)
    assert.doesNotMatch(stdout, /mintlify\.com\/docs\/migration/)
    assert.ok(stdout.includes(JSON.stringify(data.websitePlan.mapping, null, 2)))
    assert.ok(stdout.includes(data.websitePlan.example))
    assert.ok(data.websitePlan.example.includes('--from ' + source + ' --map articles.json'))
  }
  const help = ['import', 'apply', '--help']
  assert.match((await cli(help, { env })).stdout, /quackback import apply/)
  assert.match((await cli([...help, '--json'], { env })).data.help, /quackback import apply/)
  assert.equal(calls.length, 0)
})

test('website guide placeholders stop planning before the CLI contacts the workspace', async (t) => {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({}, 403))
  const { data } = await cli(['guide', 'import', 'website'], { env })
  const map = data.websitePlan.mapping
  assert.equal(map.source, 'docs:replace-me')
  assert.equal(map.targetCategoryId, '<category-id>')
  assert.equal(map.authorId, '<member-id>')
  const readme = await readFile(new URL('../docs/reference.md', import.meta.url), 'utf8')
  assert.ok(readme.includes(JSON.stringify(map, null, 2)))
  const args = [
    'import',
    'plan',
    'https://docs.example.org/',
    '--from',
    'website',
    '--map',
    'articles.json',
    '--report',
    'urls.json',
    '--out',
    'plan.json',
  ]
  for (const [values, expected] of [
    [{}, /Replace the source value.*permanent name/],
    [{ source: 'docs:one' }, /quackback categories list.*targetCategoryId/],
    [
      { targetCategoryId: 'kb_category_01h455vb4pex5vsknk084sn02q' },
      /quackback members list.*authorId/,
    ],
  ]) {
    Object.assign(map, values)
    await file('articles.json', JSON.stringify(map))
    const { error } = await cli(args, { env, code: 2 })
    assert.match(error.message, expected)
  }
  assert.equal(calls.length, 0)
})

test('restricted rows cannot be treated as ready feedback posts', async (t) => {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({}, 403))
  for (const [key, value] of [
    ['visibility', 'team'],
    ['is_private', 'true'],
  ]) {
    await file('posts.csv', 'source_id,title,author_name,' + key + '\n1,Test,Jo,' + value)
    const result = await cli(['import', 'inspect', 'posts.csv', '--from', 'csv'], { env })
    assert.equal(result.data.readiness.ready, 0)
    assert.equal(result.data.issueCounts.restricted_record, 1)
    assert.equal(result.meta.planning.status, 'needs_review')
    assert.equal(result.meta.uploaded, false)
  }
  assert.equal(calls.length, 0)
})

test('broken links and missing images explain how to fix the source', async (t) => {
  const { cli, file } = await sandbox(t)
  for (const [id, link, fix] of [
    ['broken_link', '[Next](./absent.md)', /link path/],
    ['missing_image', '![Diagram](./absent.png)', /add the image/i],
  ]) {
    const path = id + '/start.md'
    await file(path, '# Start\n\n' + link + '\n')
    const result = await cli(['import', 'inspect', id], { code: 1 })
    assert.equal(result.error.issueCode, id)
    assert.match(result.error.hint, fix)
    assert.doesNotMatch(result.error.hint, /absent/)
    assert.equal(result.meta.uploaded, false)
  }
})
