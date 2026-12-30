import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import pkg from '../package.json' with { type: 'json' }
import { sandbox } from './helpers.mjs'

const root = new URL('../', import.meta.url)
const read = (path) => readFile(new URL(path, root), 'utf8')

test('the public preview builds only at prepack and ships the CLI license', async () => {
  assert.equal(pkg.private, undefined)
  assert.deepEqual(pkg.publishConfig, { access: 'public', tag: 'next' })
  assert.equal(pkg.repository.directory, 'packages/cli')
  assert.ok(pkg.repository.url && pkg.homepage && pkg.bugs && pkg.keywords.length)
  assert.equal(pkg.scripts.prepack, pkg.scripts.build)
  for (const hook of [
    'prepublish',
    'prepublishOnly',
    'prepare',
    'postpack',
    'publish',
    'postpublish',
  ])
    assert.equal(pkg.scripts[hook], undefined)
  assert.equal(pkg.license, 'MIT')
  const license = await read('../widget/LICENSE')
  assert.equal(await read('LICENSE'), license)
  assert.equal(await read('dist/LICENSE'), license)
})

test('the package includes a short quick start and links to the full reference', async () => {
  const readme = await read('README.md')
  assert.ok(Buffer.byteLength(readme) <= 6000)
  assert.ok(readme.includes('npm install -g @quackback/cli@next'))
  assert.ok(readme.includes('docs/reference.md'))
  assert.ok(!pkg.files.includes('docs/reference.md'))
})

for (const sha of ['1234567890abcdef'.repeat(2) + '12345678', '']) {
  const commit = sha.slice(0, 12) || 'unknown'
  test('build outside git reports ' + commit + ' even with a different runtime SHA', async (t) => {
    const { cwd } = await sandbox(t)
    execFileSync(process.execPath, ['scripts/build.mjs', cwd], {
      cwd: root,
      env: { ...process.env, GIT_DIR: join(cwd, 'missing'), GITHUB_SHA: sha },
    })
    const output = execFileSync(
      process.execPath,
      [join(cwd, 'quackback.js'), '--version', '--json'],
      {
        env: { ...process.env, GITHUB_SHA: 'a'.repeat(40) },
      }
    )
    assert.deepEqual(JSON.parse(output).data, { version: pkg.version, commit })
  })
}
