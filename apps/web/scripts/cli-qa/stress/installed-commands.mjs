// Compare the generated cases with the installed program, including the JSON
// envelope and the process exit. The default generator stays in-process.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installCli } from '../runtime.mjs'

export async function installedCommands(dir, counters) {
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    USERPROFILE: dir,
    TMPDIR: dir,
    XDG_CONFIG_HOME: join(dir, 'config'),
    NO_COLOR: '1',
    LANG: 'C.UTF-8',
    CI: 'true',
  }
  const run = (args) => {
    const response = spawnSync('node', args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
    })
    assert.ok(!response.error && response.signal === null, 'installed CLI did not finish')
    assert.equal(response.stderr, '', 'unexpected stderr')
    assert.equal(response.stdout.trimEnd().split('\n').length, 1, 'one JSON result')
    return { exit: response.status, json: JSON.parse(response.stdout) }
  }
  const { exe, version, sha256 } = await installCli(dir, env, true)
  const runtime = run(['-p', 'JSON.stringify([process.version,process.platform,process.arch])'])
  assert.equal(runtime.exit, 0)
  const [node, platform, arch] = runtime.json
  const guard = fileURLToPath(new URL('../offline.mjs', import.meta.url))
  const inputs = createHash('sha256')
  const proof = { version, sha256, node, platform, arch, calls: 0, valid: 0, rejected: 0 }
  counters.installed = proof
  return {
    compare(argv, expected, failure) {
      assert.ok(argv.some((arg) => arg === '--dry-run'))
      const result = run(['--import', guard, exe, ...argv, '--json', '--no-input'])
      inputs.update(JSON.stringify(argv.map((arg) => arg.replaceAll(dir, '<fixture>'))) + '\n')
      proof.calls++
      assert.equal(result.json.schemaVersion, 1)
      if (failure) {
        assert.equal(result.exit, failure.exit, 'exit for rejected input')
        assert.equal(result.json.data, null)
        assert.equal(result.json.error.code, failure.code, 'rejection code')
        assert.equal(result.json.error.message, failure.message, 'rejection message')
        proof.rejected++
      } else {
        assert.equal(result.exit, expected.exit ?? 0)
        const wire = {
          schemaVersion: 1,
          data: expected.data,
          meta: expected.meta ?? {},
          error: expected.error ?? null,
        }
        assert.deepEqual(
          result.json,
          JSON.parse(JSON.stringify(wire)),
          'installed command matches source'
        )
        proof.valid++
      }
      if (proof.calls % 250 === 0) console.log('Compared', proof.calls, 'installed commands')
    },
    finish() {
      proof.inputs = inputs.digest('hex')
      assert.equal(proof.valid, counters.named + counters.raw)
      assert.equal(proof.rejected, counters.dedicated + counters.omissions)
      assert.equal(proof.calls, proof.valid + proof.rejected)
    },
  }
}
