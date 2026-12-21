import test from 'node:test'
import { strict as assert } from 'node:assert'
import { sandbox } from './helpers.mjs'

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
  const { error } = await cli(['private-value'], { code: 2 })
  assert.deepEqual(error.helpArgs, ['--help', '--json'])
  assert.match((await cli(error.helpArgs)).data.help, /Usage/)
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
  assert.match(error.hint, /title/i)
  assert.equal(data.readiness.blocked, 1)
  assert.equal(meta.uploaded, false)
  const { stderr } = await cli([...args, '--human'], { code: 1 })
  assert.ok(stderr.includes(error.hint))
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
