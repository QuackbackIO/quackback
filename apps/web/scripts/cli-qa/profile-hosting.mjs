// A Cloud and a self-hosted workspace in the same disposable Secret Service.
// All credentials belong to fixtures created and removed by this process.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, parseArgs } from 'node:util'
import { runLab } from './runtime.mjs'
import { withKeyring, supportsProfiles } from './terminal.mjs'

const {
  values: { report },
} = parseArgs({ options: { report: { type: 'string' } } })
assert.ok(
  report && supportsProfiles,
  'Pass --report FILE on Linux with Secret Service tools installed.'
)
process.umask(0o077)
const command = promisify(execFile)
const controller = new AbortController()
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => controller.abort())
const results = { started: new Date().toISOString(), node: process.version, calls: 0, checks: [] }
let phase = 'provision'
async function check(lab, first, second) {
  const group = [first, second]
  assert.notEqual(first.origin, second.origin)
  assert.notEqual(first.workspaceId, second.workspaceId)
  const hosting = (w) => (w === first ? 'self-hosted' : 'cloud')
  const home = first.dir
  const base = { ...lab.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config') }
  const preload = fileURLToPath(new URL('./login-requests.cjs', import.meta.url))
  await withKeyring(base, async (bus) => {
    const invoke = async (w, args, { human = false, input = '', events = [], extra = {} } = {}) => {
      controller.signal.throwIfAborted()
      const ledger = join(home, 'profile-check-' + ++results.calls)
      await writeFile(ledger, '', { flag: 'wx', mode: 0o600 })
      const env = {
        ...base,
        ...bus,
        ...extra,
        NODE_OPTIONS: '--require ' + JSON.stringify(preload),
        QB_CLI_EXPECT_LOOPBACK: w.origin,
        QB_CLI_REQUEST_LEDGER: ledger,
      }
      const processResult = command(
        process.execPath,
        [lab.exe, ...args, '--no-input', human ? '--human' : '--json'],
        { cwd: home, env, timeout: 30000 }
      )
      processResult.child.stdin.on('error', () => {})
      processResult.child.stdin.end(input)
      const { stdout, stderr } = await processResult
      assert.ok(!stderr && group.every((item) => !stdout.includes(item.keys.readBilling)))
      const ledgerText = await readFile(ledger, 'utf8')
      assert.deepEqual(ledgerText.trim().split('\n').filter(Boolean), events)
      return human ? stdout : JSON.parse(stdout).data
    }
    const step = (label) => {
      phase = label
      console.log(label)
    }
    const done = () => results.checks.push(phase)
    const status = async (w, args = [], extra = {}) => {
      const r = await invoke(w, ['auth', 'status', ...args], { extra, events: ['identity'] })
      assert.equal(r.origin, w.origin)
      assert.equal(r.identity.workspaceId, w.workspaceId)
      assert.equal(r.identity.deployment.hosting, hosting(w))
      assert.deepEqual(r.identity.scopes, ['read:billing'])
    }
    const list = async () => invoke(first, ['auth', 'list'])
    step('save one scoped profile per hosting mode over stdin')
    assert.deepEqual(await list(), [])
    for (const w of group) {
      const result = await invoke(
        w,
        ['auth', 'login', '--profile', w.name, '--url', w.origin, '--with-token'],
        { input: w.keys.readBilling + '\n', events: ['identity'] }
      )
      assert.equal(result.workspaceId, w.workspaceId)
      assert.equal(result.hosting, hosting(w))
    }
    done()
    step('show exact origins, hosting and workspace names without requests')
    const all = await list()
    assert.equal(all.length, 2)
    assert.equal(all.filter((x) => x.active).length, 1)
    const human = await invoke(first, ['auth', 'list'], { human: true })
    for (const w of group) {
      const p = all.find((x) => x.name === w.name)
      assert.equal(p.origin, w.origin)
      assert.equal(p.workspaceName, 'QA ' + w.name)
      assert.equal(p.workspaceId, w.workspaceId)
      assert.equal(p.hosting, hosting(w))
      for (const value of [p.workspaceName, p.origin, p.hosting]) assert.ok(human.includes(value))
    }
    done()
    for (const w of group) {
      step('switch to ' + hosting(w) + ' and override the default for one command')
      const other = group.find((x) => x !== w)
      const msg = await invoke(w, ['auth', 'switch', w.name], { human: true })
      assert.ok(
        msg.includes(w.origin) &&
          msg.includes('QA ' + w.name) &&
          msg.includes(w === first ? 'Self-hosted' : 'Cloud')
      )
      await status(w)
      await status(other, ['--profile', other.name])
      await status(other, [], { QUACKBACK_PROFILE: other.name })
      await status(w, ['--profile', w.name], { QUACKBACK_PROFILE: other.name })
      assert.equal((await list()).find((x) => x.active).name, w.name)
      const local = await invoke(w, [
        'import',
        'inspect',
        join(lab.examples, 'feedback', 'posts.csv'),
        '--destinations',
      ])
      assert.ok(local)
      await status(w)
      done()
    }
    step('log out of the inactive workspace without changing the active one')
    await invoke(first, ['auth', 'logout', '--profile', first.name])
    const remaining = await list()
    assert.equal(remaining.length, 1)
    assert.equal(remaining[0].name, second.name)
    await status(second)
    await invoke(second, ['auth', 'logout'])
    assert.deepEqual(await list(), [])
    done()
  })
}
try {
  results.workspaces = await runLab(
    async (lab) => {
      results.version = lab.version
      results.sha256 = lab.sha256
      await lab.workspace('selfbilling', (first) =>
        lab.workspace('cloudfree', (second) => check(lab, first, second))
      )
    },
    controller.signal,
    true
  )
  results.completed = new Date().toISOString()
  await writeFile(report, JSON.stringify(results, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(results.checks.length, 'passed,', results.calls, 'CLI calls')
} catch (error) {
  const line = /profile-hosting\.mjs:(\d+)/.exec(error.stack)?.[1]
  console.error({ phase, line, kind: error.name, code: error.code })
  process.exitCode = 1
}
