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

test('narrow help stacks flag descriptions while preserving each copyable example', async (t) => {
  const { cli } = await sandbox(t)
  for (const path of [
    ['monitors', 'update'],
    ['workflows', 'create'],
    ['maintenance', 'create'],
  ]) {
    const args = [...path, '--help']
    const piped = (await cli(args)).stdout
    const { data } = await cli(['commands', ...path])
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
