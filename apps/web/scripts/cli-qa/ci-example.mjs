// Rehearse the two checked-in Bash steps against a disposable workspace.
// Never execute a script supplied in a tarball or a source export.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { uuid } from './common.mjs'
import { runLab, safeDiagnostic } from './runtime.mjs'

const { values } = parseArgs({
  options: { report: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
})
if (values.help) {
  console.log(
    'Usage: node ci-example.mjs [--report <new-file>]\nRun the trusted example with a local test database and existing tarball.'
  )
  process.exit(0)
}
const root = fileURLToPath(new URL('../../../../packages/cli/', import.meta.url))
const { parse } = createRequire(join(root, 'package.json'))('yaml')
const controller = new AbortController()
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => controller.abort())
const checks = []
let stage = 'setup'
async function rehearse({ env, workspace, dir, version, sha256, examples }) {
  const file = 'ci/read-feedback.yml'
  const text = await readFile(join(root, 'examples', file), 'utf8')
  assert.equal(
    text,
    await readFile(join(examples, file), 'utf8'),
    'Rebuild the CLI after changes to the example.'
  )
  const { steps } = parse(text)
  assert.deepEqual(
    steps.map((s) => s.shell),
    ['bash', 'bash']
  )
  const cwd = join(dir, 'workspace with spaces')
  const temp = join(dir, 'temp with spaces')
  await mkdir(cwd)
  await mkdir(temp)
  const archive = 'quackback-cli-' + version + '.tgz'
  await copyFile(join(root, 'out', archive), join(cwd, archive))
  function bash(i, extra) {
    controller.signal.throwIfAborted()
    const result = spawnSync(
      'bash',
      ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', steps[i].run],
      {
        cwd,
        env: { ...env, RUNNER_TEMP: temp, ...extra },
        timeout: 60000,
        encoding: 'utf8',
      }
    )
    if (result.error) throw result.error
    assert.equal(result.signal, null)
    return result
  }
  const binary = join(temp, 'qb/node_modules/.bin/quackback')
  for (const [name, vars] of Object.entries({
    missing: {},
    malformed: { EXPECTED_SHA256: 'bad' },
    mismatched: { EXPECTED_SHA256: '0'.repeat(64) },
  })) {
    stage = name + ' checksum'
    assert.notEqual(bash(0, vars).status, 0)
    await assert.rejects(stat(binary), { code: 'ENOENT' })
    checks.push('Reject ' + stage + ' before installation')
  }
  stage = 'install'
  assert.equal(bash(0, { EXPECTED_SHA256: sha256 }).status, 0)
  assert.ok((await stat(binary)).isFile())
  checks.push('Install pinned package offline in a path containing spaces')
  await workspace('roles', async ({ origin, keys, sql }) => {
    const report = join(temp, 'top-feedback.json')
    async function read(key, ok) {
      stage = 'read with ' + key + ' scope'
      const { status, stdout, stderr } = bash(1, {
        QUACKBACK_URL: origin,
        QUACKBACK_API_KEY: keys[key],
      })
      assert.equal(status === 0, ok)
      const data = await readFile(report, 'utf8')
      assert.ok(!(stdout + stderr + data).includes(keys[key]), 'Key in example output')
      assert.equal((await stat(report)).mode & 0o777, 0o600)
      return JSON.parse(data)
    }
    const valid = await read('feedback', true)
    const expected =
      await sql`select id, title, vote_count as "voteCount" from posts order by vote_count desc limit 3`
    assert.equal(expected.length, 3)
    assert.deepEqual(
      valid.data.map(({ id, ...post }) => ({ id: uuid(id), ...post })),
      Array.from(expected, ({ id, ...post }) => ({ id: id.replaceAll('-', ''), ...post }))
    )
    checks.push('Feedback key returns the three highest vote counts in database order')
    const denied = await read('chat', false)
    assert.equal(denied.error?.code, 'missing_scope')
    assert.equal(denied.data, null)
    checks.push('Unrelated scope exits nonzero and replaces stale results with an error')
    checks.push('No key in output and saved file has private Unix permissions')
    assert.equal(
      (await sql`select count(*)::int n from audit_log where event_type='api.write'`)[0].n,
      0
    )
    checks.push('No API writes during read-only steps')
  })
  if (values.report) {
    stage = 'save report'
    const report = { version, sha256, checks, failedOutput: 'error-envelope' }
    await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
  }
}
try {
  await runLab(rehearse, controller.signal, true)
  console.log(checks.length, 'CI example checks passed.')
} catch (error) {
  // Never include raw subprocess output or environment variables.
  console.error(
    'Failed during',
    stage,
    stage === 'setup' ? safeDiagnostic(error) : (error.code ?? error.name)
  )
  process.exitCode = 1
}
