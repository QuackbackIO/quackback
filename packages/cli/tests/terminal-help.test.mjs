import test from 'node:test'
import { strict as assert } from 'node:assert'
import { sandbox } from './helpers.mjs'

// Exercise terminal help without depending on a physical terminal in CI.
function terminal(columns) {
  const setup =
    'Object.defineProperties(process.stdout, { isTTY: {value: true}, columns: {value: ' +
    columns +
    '} })'
  return { env: { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(setup) } }
}

const tidy = (value) => value.trim().replace(/\s+/g, ' ')

test('an interactive inspection keeps the source fix ahead of optional sign-in', async (t) => {
  const { cli, file } = await sandbox(t)
  const args = ['import', 'inspect', 'export', '--human']
  const tty = terminal(80)
  const prefix = 'source_id,title,content,author_name\n1,First,"Line 1\nLine 2",Jo\n'
  await file('export/posts.csv', prefix + '2,,Body,Jo\n')
  for (const options of [tty, {}]) {
    const { stdout, stderr } = await cli(args, { ...options, code: 1 })
    assert.match(stdout, /posts\.csv · row 3 · line 4 · title/)
    assert.match(tidy(stdout), /same source/)
    assert.doesNotMatch(stdout, /Optional destinations|auth login|quackback import inspect again/)
    assert.match(stderr, /In a text editor, go to line 4\. Add a title\. This is row 3\./)
    assert.match(stderr, /The CLI counts the header and skips empty rows\./)
  }
  const explicit = await cli([...args, '--destinations'], { ...tty, code: 1 })
  assert.match(explicit.stdout, /Optional destinations/)
  await file('export/posts.csv', prefix)
  assert.match((await cli(args, tty)).stdout, /Optional destinations/)
  assert.doesNotMatch((await cli([...args, '--no-input'], tty)).stdout, /Optional destinations/)
  assert.doesNotMatch(
    (await cli(args, { env: { ...tty.env, CI: '1' } })).stdout,
    /Optional destinations/
  )
})

test('narrow help stacks flag descriptions while preserving each copyable example', async (t) => {
  const { cli } = await sandbox(t)
  for (const path of [
    ['monitors', 'update'],
    ['workflows', 'create'],
    ['maintenance', 'create'],
    ['articles', 'get'],
    ['billing', 'upgrade'],
  ]) {
    const args = [...path, '--help']
    const piped = (await cli(args)).stdout
    const { data } = await cli(['commands', ...path])
    assert.match(
      tidy(piped),
      /--profile <name> .*Include this option when you copy a workspace example/
    )
    for (const width of [48, 80, 120]) {
      const { stdout } = await cli(args, terminal(width))
      assert.equal(tidy(stdout), tidy(piped))
      assert.ok(stdout.split('\n').includes('  ' + data.example))
      const rows = stdout.split('\n').filter((s) => !s.startsWith('  quackback '))
      assert.ok(rows.length > 1)
      for (const row of rows) {
        if (row.length > width)
          assert.ok(
            row
              .trim()
              .split(/\s+/)
              .some((s) => s.length > width - 4)
          )
      }
      if (width === 48 && path[0] === 'monitors') assert.match(stdout, /  --check <json>\n    \S/)
    }
  }
})

test('root examples stay on copyable lines at every terminal width', async (t) => {
  const { cli } = await sandbox(t)
  const args = ['--help']
  const examples = (text) => text.split('\n').filter((line) => line.startsWith('  quackback '))
  const piped = (await cli(args)).stdout
  assert.ok(examples(piped).length >= 5)
  assert.match(
    tidy(piped),
    /--profile <name> .*Include this option when you copy a workspace example/
  )
  const guide = await cli(['guide', '--human'])
  assert.match(guide.stdout, /add --profile followed by your profile name/)
  for (const width of [32, 48, 80, 120]) {
    const { stdout } = await cli(args, terminal(width))
    assert.equal(tidy(stdout), tidy(piped))
    assert.deepEqual(examples(stdout), examples(piped))
  }
})

test('JSON help is identical at a terminal and in a pipe', async (t) => {
  const { cli } = await sandbox(t)
  for (const args of [
    ['--help', '--json'],
    ['import', '--help', '--json'],
    ['--json', 'monitors', 'update', '--help'],
  ]) {
    const baseline = await cli(args)
    for (const width of [40, 128]) assert.deepEqual(await cli(args, terminal(width)), baseline)
  }
})

test('help, guides and unattended examples name the workspace selector', async (t) => {
  const { cli } = await sandbox(t)
  const { data } = await cli(['commands'])
  const examples = []
  for (const group of new Set(data.map((spec) => spec.path[0]))) {
    const details = [(await cli(['commands', group])).data].flat()
    examples.push(...details.filter((spec) => spec.example?.includes('--yes')))
  }
  assert.ok(examples.length)
  for (const spec of examples) assert.match(spec.example, /--profile work --yes/)
  for (const args of [
    ['posts', 'delete', '--help'],
    ['guide', '--human'],
    ['guide', 'import', 'csv', '--human'],
  ]) {
    const { stdout } = await cli(args)
    assert.match(tidy(stdout), /--yes.*--profile.*QUACKBACK_PROFILE/)
  }
})
