import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sandbox } from './helpers.mjs'

const list = ['auth', 'list', '--json', '--no-input']
const state = (active) =>
  JSON.stringify({
    version: 1,
    active,
    profiles: ['first', 'second'].map((name, i) => ({
      name,
      origin: 'https://' + name + '.example',
      workspaceId: 'workspace_01h455vb4pex5vsknk084sn02' + (i ? 'q' : 'r'),
      handle: 'test-' + name,
    })),
  })

// Simulate an ordinary save landing in the interval between metadata and open.
// Run the fixture only in the single, isolated CLI process. No timing assumptions.
async function replacements(t, contents, names = ['config', 'quackback', 'profiles.json']) {
  const { cwd, cli, file } = await sandbox(t)
  const target = join(cwd, ...names)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  for (const [i, text] of contents.entries()) {
    await writeFile(i ? target + '.' + i : target, text, { mode: 0o600 })
  }
  const hook = await file(
    'switch-between-checks.mjs',
    `import fs from 'node:fs/promises'
     import { syncBuiltinESMExports } from 'node:module'
     import { resolve } from 'node:path'
     const name = ${JSON.stringify(target)}
     const aliases = new Set([name, await fs.realpath(name)])
     const original = fs.open
     let attempts = 0
     fs.open = async (path, ...args) => {
       if (typeof path === 'string' && aliases.has(resolve(path))) {
         attempts++
         if (attempts < ${contents.length}) await fs.rename(name + '.' + attempts, name)
         await fs.writeFile('opens.txt', String(attempts))
       }
       return original(path, ...args)
     }
     syncBuiltinESMExports()`
  )
  return {
    cli: (args, code) =>
      cli(args, { env: { NODE_OPTIONS: '--import=' + pathToFileURL(hook).href }, code }),
    attempts: async () => Number(await readFile(join(cwd, 'opens.txt'), 'utf8')),
    target,
    file,
  }
}

for (const changes of [0, 1, 2]) {
  test(`profile discovery reads a complete snapshot after ${changes} switches`, async (t) => {
    const configs = Array.from({ length: changes + 1 }, (_, i) => state(i % 2 ? 'second' : 'first'))
    const f = await replacements(t, configs)
    const { data } = await f.cli(list, 0)
    assert.deepEqual(
      data.map((x) => x.name),
      ['first', 'second']
    )
    assert.deepEqual(
      data.filter((x) => x.active).map((x) => x.name),
      [changes % 2 ? 'second' : 'first']
    )
    assert.equal(await f.attempts(), changes + 1)
  })
}

test('constant profile updates stop with an actionable busy error', async (t) => {
  const f = await replacements(
    t,
    Array.from({ length: 9 }, () => state('second'))
  )
  const { error } = await f.cli(list, 1)
  assert.equal(error.code, 'config_busy')
  assert.match(error.message, /try again/i)
  assert.equal(await f.attempts(), 4)
})

test('a malformed profile snapshot fails immediately', async (t) => {
  const f = await replacements(t, ['{ invalid'])
  const { error } = await f.cli(list, 2)
  assert.equal(error.code, 'invalid_file')
  assert.equal(await f.attempts(), 1)
})

test(
  'each newly opened profile snapshot must still be private',
  { skip: !process.getuid },
  async (t) => {
    const f = await replacements(t, [state('first'), state('second')])
    await chmod(f.target + '.1', 0o644)
    const { error } = await f.cli(list, 1)
    assert.equal(error.code, 'invalid_config')
    assert.equal(await f.attempts(), 1)
  }
)

test('an import mapping that changes before open is never automatically retried', async (t) => {
  const f = await replacements(t, ['{}', '{}'], ['selection.json'])
  await f.file('sample.csv', 'title,content\nFeature,Details\n')
  const { error } = await f.cli(
    [
      'import',
      'inspect',
      'sample.csv',
      '--from',
      'csv',
      '--map',
      'selection.json',
      '--json',
      '--no-input',
    ],
    2
  )
  assert.equal(error.code, 'invalid_file')
  assert.equal(await f.attempts(), 1)
})
