// Isolated QA only. Uses the same production server, generated fixtures and
// offline installation path as run.mjs in the parent directory.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { open, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { runLab } from '../runtime.mjs'
import { random, timing } from './generate.mjs'
import { coverage, observer } from './coverage.mjs'
import { models } from './models.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    start: { type: 'string', default: '1' },
    rounds: { type: 'string', default: '1' },
    report: { type: 'string' },
    'observe-routes': { type: 'boolean' },
    list: { type: 'boolean' },
  },
})
if (values.list) {
  console.log(Object.keys(models).join('\n'))
  process.exit(0)
}
const start = Number(values.start),
  rounds = Number(values.rounds)
assert.ok(Number.isSafeInteger(start) && start > 0 && start <= 1e8)
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 100)
const cases = positionals.length ? positionals : Object.keys(models).filter((k) => !models[k].optIn)
assert.ok(
  cases.length &&
    new Set(cases).size === cases.length &&
    cases.every((k) => Object.hasOwn(models, k)),
  'Use --list to see the available scenarios.'
)
const stream = values.report ? await open(values.report, 'wx', 0o600) : null
const startup = values['observe-routes'] ? ['--import', observer] : []
const timer = new AbortController()
for (const event of ['SIGINT', 'SIGTERM']) process.on(event, () => timer.abort())
const { signal } = timer
const results = {
  schema: 1,
  started: new Date().toISOString(),
  node: process.version,
  start,
  rounds,
  cases,
  passed: 0,
  failed: 0,
  cliCalls: 0,
  apiCalls: 0,
  steps: [],
}
const samples = new Map()
function record(name, ms) {
  if (!samples.has(name)) samples.set(name, [])
  samples.get(name).push(ms)
}

function client(lab, w, step) {
  assert.match(w.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const env = { ...lab.env, HOME: w.dir, XDG_CONFIG_HOME: join(w.dir, 'config') }
  const file = (name, value) =>
    writeFile(
      join(w.dir, name),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
      { mode: 0o600 }
    )
  const credentials = Object.values(w.keys)
  function clean(output) {
    if (credentials.some((k) => k && output.includes(k)))
      throw Error('Unexpected credential in output')
  }
  async function cli(args, { input = '', key = 'admin', exit = 0, metric, keyring } = {}) {
    signal.throwIfAborted()
    if (key) assert.ok(w.keys[key], 'Expected synthetic key')
    const auth = key ? { QUACKBACK_URL: w.origin, QUACKBACK_API_KEY: w.keys[key] } : {}
    const start = args[0] === '--profile' ? 2 : 0
    const name = args.slice(start, start + 2).join(' ')
    assert.match(name, /^[a-z][a-z0-9-]* [a-z][a-z0-9-]*$/)
    step.calls++
    results.cliCalls++
    const now = performance.now()
    const response = await new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [...startup, lab.exe, ...args, '--json', '--no-input'],
        {
          cwd: w.dir,
          env: { ...env, ...auth, ...keyring },
          timeout: 40000,
          signal,
          maxBuffer: 16 * 1024 * 1024,
        },
        (err, stdout, stderr) =>
          resolve({
            code: err?.code ?? (err ? 1 : 0),
            killed: err?.killed || err?.signal,
            stdout,
            stderr,
          })
      )
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    })
    const ms = performance.now() - now
    signal.throwIfAborted()
    clean(response.stdout + response.stderr)
    assert.ok(!response.killed, name + ' did not finish')
    assert.ok(!response.stderr, name + ' wrote to stderr')
    assert.equal(response.stdout.trimEnd().split('\n').length, 1, name + ' stdout framing')
    let json
    try {
      json = JSON.parse(response.stdout)
    } catch {
      throw Error(name + ' missing JSON response')
    }
    assert.deepEqual(
      Object.keys(json).sort(),
      ['data', 'error', 'meta', 'schemaVersion'],
      'result envelope'
    )
    assert.equal(json.schemaVersion, 1)
    const allowed = Array.isArray(exit) ? exit : [exit]
    if (!allowed.includes(response.code)) {
      const code = [json.error?.code, json.error?.serverCode]
        .filter((c) => /^[\w-]+$/.test(c ?? ''))
        .join(' ')
      throw Error(name + ' expected exit ' + exit + ', got ' + response.code + ' ' + code)
    }
    if (response.code === 0) assert.equal(json.error, null, name + ' unexpected error')
    else assert.ok(json.error?.code, name + ' expected structured error')
    record(metric ?? 'cli · ' + name, ms)
    return json
  }
  const write = async (...args) => (await cli([...args, '--yes'])).data
  async function get(path, { key = 'admin', metric } = {}) {
    const url = new URL('/api/v1/' + path, w.origin)
    assert.equal(url.origin, w.origin)
    assert.ok(w.keys[key])
    results.apiCalls++
    step.apiCalls++
    const now = performance.now()
    const r = await fetch(url, {
      redirect: 'error',
      headers: { authorization: 'Bearer ' + w.keys[key] },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    })
    const text = await r.text()
    const ms = performance.now() - now
    clean(text)
    assert.equal(r.status, 200, 'API read returned ' + r.status)
    record(metric ?? 'api · ' + path.split(/[/?]/)[0], ms)
    return JSON.parse(text).data
  }
  const phase = (label) => {
    step.phase = label
  }
  const read = async (path) => JSON.parse(await readFile(join(w.dir, path), 'utf8'))
  // Nest workspaces so all their servers are alive when the same operator
  // runs several explicit profiles at once. All four keys are test-only.
  const multi = async (fixtures, test) => {
    const workspaces = [w]
    async function more(i) {
      if (i === fixtures.length) return test(workspaces)
      return lab.workspace(fixtures[i], async (next) => {
        assert.match(next.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
        credentials.push(...Object.values(next.keys))
        workspaces.push(next)
        await more(i + 1)
      })
    }
    await more(0)
  }
  return {
    ...w,
    signal,
    env,
    file,
    read,
    cli,
    write,
    get,
    phase,
    multi,
    seed: step.seed,
    r: random(step.seed),
  }
}

async function run(lab) {
  results.sha256 = lab.sha256
  results.version = lab.version
  results.runtime = lab.runtime
  for (let seed = start; seed < start + rounds; seed++)
    for (const name of cases) {
      signal.throwIfAborted()
      const model = models[name]
      const now = performance.now()
      const step = { name, seed, calls: 0, apiCalls: 0, phase: 'start', ok: false }
      results.steps.push(step)
      try {
        await lab.workspace(
          model.fixture,
          async (w) => {
            step.phase = 'identity'
            const ctx = client(lab, w, step)
            const { data } = await ctx.cli(['auth', 'status'])
            assert.equal(data.identity.workspaceId, w.workspaceId, 'Workspace identity')
            step.phase = 'workflow'
            step.checked = await model.run(ctx)
            step.phase = 'cleanup'
          },
          { withModel: model.withModel, withServices: model.withServices, withMail: model.withMail }
        )
        delete step.phase
        step.ok = true
        results.passed++
      } catch (err) {
        signal.throwIfAborted()
        results.failed++
        // Only record our assertion labels, never API data, argv or fixture values.
        const message =
          err?.name === 'AssertionError' && err.generatedMessage
            ? 'Assertion failed'
            : String(err.message ?? '').split('\n')[0]
        step.reason = /^[\w .·():,-]{1,120}$/.test(message)
          ? message
          : (err.code ?? 'Scenario failed')
        step.line = err.stack?.match(/\/stress\/([\w.-]+:\d+):\d+/)?.[1]
      }
      step.ms = Math.round(performance.now() - now)
      console.log(
        step.ok ? 'PASS' : 'FAIL',
        name,
        seed,
        step.calls,
        'calls',
        step.ms + 'ms',
        step.ok ? '' : [step.phase, step.reason, step.line].join(' ')
      )
    }
  if (values['observe-routes']) results.observedRoutes = await coverage(lab.dir)
}
try {
  results.workspaces = await runLab(run, signal, true)
  results.completed = new Date().toISOString()
  results.timings = Object.fromEntries([...samples].map(([name, s]) => [name, timing(s)]))
  results.samples = Object.fromEntries(
    [...samples]
      .filter(([name]) => /^(serial|parallel)\//.test(name))
      .map(([name, s]) => [name, s.map((x) => Math.round(x * 100) / 100)])
  )
  assert.equal(results.passed + results.failed, rounds * cases.length)
  await stream?.writeFile(JSON.stringify(results, null, 2) + '\n')
  console.log(
    results.passed,
    'passed,',
    results.failed,
    'failed,',
    results.cliCalls,
    'CLI calls,',
    results.apiCalls,
    'API reads'
  )
  if (results.failed) process.exitCode = 1
} finally {
  await stream?.close()
}
