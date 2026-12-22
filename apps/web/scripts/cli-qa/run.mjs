import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { open, readFile, writeFile, lstat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { runLab, safeDiagnostic } from './runtime.mjs'
import { coverage, observer } from './stress/coverage.mjs'
import { terminal, supportsProfiles } from './terminal.mjs'
import { authority } from './authority.mjs'
import { operations } from './operations.mjs'
import { scenarios } from './scenarios.mjs'
import { scale } from './scale.mjs'
import { platforms, spreadsheets } from './platforms.mjs'
import { published } from './published.mjs'
import { compiled } from './compiled.mjs'
import { recipes } from './recipes.mjs'
import { rollback } from './rollback.mjs'
import { livePublic } from './rendered.mjs'
import { verifyPriorImport } from './upgrade.mjs'

function argumentsForRun() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        report: { type: 'string' },
        scale: { type: 'string' },
        mix: { type: 'boolean' },
        operations: { type: 'boolean' },
        authority: { type: 'boolean' },
        platforms: { type: 'boolean' },
        upgrade: { type: 'boolean' },
        published: { type: 'string' },
        'live-public': { type: 'string' },
        compiled: { type: 'string' },
        sheets: { type: 'string' },
        recipes: { type: 'boolean' },
        rollback: { type: 'boolean' },
        client: { type: 'string' },
        packed: { type: 'boolean' },
        'observe-routes': { type: 'boolean' },
        list: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch {
    console.error('Invalid options. Use --help for usage or --report <new-file> to save results.')
    process.exit(2)
  }
}
const { values, positionals } = argumentsForRun()
if (values.help) {
  console.log(
    'Usage: bun run cli:test:workspaces [scenario ...] [--list] [--upgrade | --operations | --authority | --platforms | --published <projects-dir> | --live-public <rendered-dir> | --compiled <builds-dir> | --sheets <calc-dir> | --recipes | --rollback | --scale <batches> [--mix]] [--packed] [--observe-routes] [--client <node-wrapper>] [--report <new-file>]\n\nBuild the web app and set a local TEST_DATABASE_URL first.\nUse --observe-routes to count HTTP responses by operation in local Node CLI processes. Use --authority for generated access checks across every bearer route. Use --operations for workspace administration, subscription and role tests. Use --list for available scenarios or --packed to reuse the verified tarball.\nThe default runs the standard suite. With --upgrade, populate each workspace on schema 0366 and apply the receipt migrations before starting the server. Use --platforms for the verified export matrix and --published with the projects directory from upstream.py. Only --live-public contacts the six public documentation pages in public-pages.json. It takes the rendered directory from upstream.py as a comparison. Use --compiled with the site directory from vendor-projects.mjs after building all five projects. Use --sheets with the output of spreadsheets.py to verify CSV files saved through LibreOffice. Use --recipes for two reviewed issue tracker mappings. Use --rollback to rehearse failure of the final import receipt in disposable databases. Use --scale 200 alone for 100,000 posts plus 10,000 drafts. Add --mix to rotate across all writable file readers. This paced test can take over an hour.'
  )
  process.exit(0)
}
const live = values['live-public']
const exclusive = [
  values.operations,
  values.authority,
  values.upgrade,
  values.compiled,
  values.sheets,
  values.recipes,
  values.rollback,
  values.published,
  values.platforms,
  values.scale,
  live,
]
if (exclusive.includes('') || exclusive.filter((v) => v !== undefined).length > 1) {
  console.error('Choose a single suite and provide its argument. See --help for usage.')
  process.exit(2)
}
if (
  values.client !== undefined &&
  (!values.client ||
    !(
      values.operations ||
      values.authority ||
      values.platforms ||
      values.published ||
      values.compiled ||
      values.sheets ||
      values.recipes ||
      values.rollback ||
      values.scale
    ))
) {
  console.error(
    'Use --client <node-wrapper> with --platforms, --published, --compiled, --sheets, --recipes, --rollback or --scale.'
  )
  process.exit(2)
}
if (values.client && values['observe-routes']) {
  console.error('Route observations are available only on the local Node runtime.')
  process.exit(2)
}
const client = values.client ? resolve(values.client) : process.execPath
const startup = values['observe-routes'] ? ['--import', observer] : []
const batches = values.scale
if (values.mix && (!batches || Number(batches) < 8)) {
  console.error('Use --mix with --scale 8 or more to exercise every post format.')
  process.exit(2)
}
if (
  batches !== undefined &&
  (positionals.length ||
    values.list ||
    values.platforms ||
    !/^(?:[1-9]\d?|1\d\d|200)$/.test(batches))
) {
  console.error('Use --scale with 1 to 200 batches and no scenario names or --list.')
  process.exit(2)
}
function selectedSuite() {
  if (values.operations) return operations
  if (values.authority) return authority()
  if (batches) return { scale }
  if (live) return livePublic(live)
  if (values.compiled) return compiled(values.compiled)
  if (values.published) return published(values.published)
  if (values.sheets) return spreadsheets(resolve(values.sheets))
  if (values.recipes) return recipes
  if (values.rollback) return rollback
  return values.platforms ? platforms : scenarios
}
const suites = selectedSuite()
if (values.list) {
  console.log(Object.keys(suites).join('\n'))
  process.exit(0)
}
const selected = positionals.length ? positionals : Object.keys(suites)
if (selected.some((s) => !Object.hasOwn(suites, s)) || new Set(selected).size !== selected.length) {
  console.error('Choose unique scenarios. Use --list for names.')
  process.exit(2)
}

const controller = new AbortController()
const { signal } = controller
for (const event of ['SIGINT', 'SIGTERM'])
  process.on(event, () =>
    controller.abort(Error('Interrupted. Cleaning up the local test workspaces.'))
  )
const report = {
  schemaVersion: 1,
  node: process.version,
  started: new Date().toISOString(),
  scenarios: [],
  skipped: [],
  apiCalls: 0,
  passed: 0,
  failed: 0,
  calls: 0,
}
let progress
// A scale run can exceed an hour. Keep incomplete measurements separate
// from the final report so interrupted work cannot be read as a pass.
async function checkpoint(measurements) {
  if (!progress) return
  const current = { ...report, partial: true, updated: new Date().toISOString(), measurements }
  const content = Buffer.from(JSON.stringify(current) + '\n')
  let offset = 0
  while (offset < content.length) {
    const { bytesWritten } = await progress.write(content, offset, content.length - offset, offset)
    if (!bytesWritten) throw Error('Failed to write the partial report.')
    offset += bytesWritten
  }
  await progress.truncate(content.length)
  await progress.sync()
}
const durations = new Map()
function recordCall(args, start) {
  const path = ['commands', 'doctor', 'guide'].includes(args[0])
    ? args[0]
    : args.slice(0, 2).join(' ')
  const name = args[0] === 'help' || args.includes('--help') ? '--help' : path
  if (!durations.has(name)) durations.set(name, [])
  durations.get(name).push(Math.round(performance.now() - start))
}
function measurements(values) {
  const times = [...values].sort((a, b) => a - b)
  const percentile = (f) => times[Math.ceil(f * times.length) - 1]
  return {
    calls: times.length,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    maxMs: times.at(-1),
  }
}
async function exercise(lab) {
  const info = await promisify(execFile)(
    client,
    ['-p', 'JSON.stringify([process.platform,process.arch,process.version])'],
    { env: lab.env, cwd: lab.dir, timeout: 60000 }
  )
  const [platform, arch, node] = JSON.parse(info.stdout)
  assert.match(node, /^v\d+\.\d+\.\d+$/)
  report.client = { platform, arch, node }
  report.version = lab.version
  report.runtime = lab.runtime
  if (values.upgrade) report.upgrades = lab.upgrades
  report.sha256 = lab.sha256
  for (const name of selected) {
    signal.throwIfAborted()
    if (name === 'profiles' && !supportsProfiles) {
      if (positionals.length)
        throw Error(
          'Profile tests need Linux, script, dbus-run-session, a GNOME keyring and secret-tool.'
        )
      report.skipped.push(name)
      console.log('SKIP profiles (requires Linux Secret Service and script)')
      continue
    }
    const suite = { name, checks: [], calls: 0, apiCalls: 0 }
    report.scenarios.push(suite)
    async function check(title, run) {
      signal.throwIfAborted()
      const start = performance.now()
      try {
        await run()
        report.passed++
        suite.checks.push({ title, ok: true, ms: Math.round(performance.now() - start) })
      } catch (e) {
        signal.throwIfAborted()
        const reason = safeDiagnostic(e)
        report.failed++
        suite.checks.push({ title, ok: false, reason })
        console.error('FAIL', name, title, reason)
      }
    }
    const start = performance.now()
    try {
      await lab.workspace(name, async (w) => {
        const env = { ...lab.env, HOME: w.dir, XDG_CONFIG_HOME: join(w.dir, 'config') }
        const file = (path, data) =>
          writeFile(
            join(w.dir, path),
            typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data),
            {
              mode: 0o600,
            }
          )
        const read = async (path) => JSON.parse(await readFile(join(w.dir, path), 'utf8'))
        async function cli(
          args,
          {
            code = 0,
            key = 'admin',
            human = false,
            input = '',
            env: extra = {},
            argsOnly = false,
          } = {}
        ) {
          suite.calls++
          report.calls++
          const token = w.keys[key]
          if (key) assert.ok(token, 'Missing fixture credential')
          const credentials = key ? { QUACKBACK_URL: w.origin, QUACKBACK_API_KEY: token } : {}
          const flags = argsOnly ? [] : [human ? '--human' : '--json', '--no-input']
          const begin = performance.now()
          const timeout = batches || values.client ? 180000 : 35000
          const { actual, stdout, stderr, stopped } = await new Promise((resolve) => {
            const child = execFile(
              client,
              [...startup, lab.exe, ...args, ...flags],
              {
                cwd: w.dir,
                env: { ...env, ...credentials, ...extra },
                signal,
                timeout,
                maxBuffer: 40 * 1024 * 1024,
              },
              (err, stdout, stderr) =>
                resolve({
                  actual: err?.code ?? (err ? 1 : 0),
                  stopped: err?.signal ?? (err?.killed ? 'killed' : undefined),
                  stdout,
                  stderr,
                })
            )
            child.stdin.on('error', () => {})
            child.stdin.end(input)
          })
          recordCall(args, begin)
          const path = args.slice(0, 2).join(' ')
          assert.ok(
            ![
              ...Object.values(w.keys),
              path === 'workspace setup' || path === 'auth login' || input.trim().startsWith('qb_')
                ? input.trim()
                : null,
              extra.QUACKBACK_API_KEY,
            ]
              .filter((s) => s && s.length > 20)
              .some((secret) => stdout.includes(secret) || stderr.includes(secret)),
            path + ' echoed a credential'
          )
          // Fail before decoding an empty or truncated response. Do not include
          // the command arguments, credentials or response body in diagnostics.
          if (stopped)
            throw Error(
              `${path} stopped (${stopped}) after ${Math.round(performance.now() - begin)} ms. Runner timeout ${timeout} ms.`
            )
          if (human) {
            assert.equal(actual, code, path)
            return { stdout, stderr }
          }
          assert.equal(stderr, '', path + ' wrote stderr')
          assert.equal(stdout.trimEnd().split('\n').length, 1, path + ' wrote multiple records')
          assert.ok(stdout.trim(), `${path} produced no JSON (exit ${actual})`)
          let result
          try {
            result = JSON.parse(stdout)
          } catch {
            throw Error(`${path} produced invalid JSON (exit ${actual})`)
          }
          assert.equal(result.schemaVersion, 1)
          assert.deepEqual(Object.keys(result).sort(), ['data', 'error', 'meta', 'schemaVersion'])
          assert.equal(
            actual,
            code,
            `${path} expected ${code}, got ${actual} (${result.error?.code ?? 'success'} ${result.error?.serverCode ?? ''})`
          )
          if ([0, 10, 13].includes(code)) assert.equal(result.error, null)
          else assert.ok(result.error?.code)
          return result
        }
        if (name !== 'opsetup')
          await check('Identity matches this database', async () => {
            const result = await cli(['auth', 'status'])
            assert.equal(result.data.identity.workspaceId, w.workspaceId)
            assert.equal(result.data.status, 'verified')
          })
        async function api(path, { key = 'admin', status = 200, method = 'GET', body } = {}) {
          if (key) assert.ok(w.keys[key], 'Missing API fixture credential for ' + key)
          const url = new URL('/api/v1/' + path, w.origin)
          assert.equal(url.origin, w.origin)
          suite.apiCalls++
          report.apiCalls++
          const response = await fetch(url, {
            method,
            body: body === undefined ? undefined : JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: {
              ...(key ? { Authorization: 'Bearer ' + w.keys[key] } : {}),
              ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
          })
          if (Array.isArray(status))
            assert.ok(status.includes(response.status), path + ' received ' + response.status)
          else assert.equal(response.status, status, path)
          const text = await response.text()
          assert.ok(
            !Object.values(w.keys).some((secret) => text.includes(secret)),
            'Credential in response'
          )
          return JSON.parse(text)
        }
        const tty = (args, session, opts) => {
          suite.calls++
          report.calls++
          const begin = performance.now()
          return terminal(lab.exe, args, { ...env, ...session }, opts).finally(() =>
            recordCall(args, begin)
          )
        }
        const result = await suites[name]({
          ...w,
          check,
          cli,
          file,
          read,
          lab,
          env,
          tty,
          api,
          signal,
          batches: Number(batches),
          mix: !!values.mix,
          checkpoint,
        })
        if (name === 'scale') suite.measurements = result
        if (
          (values.platforms ||
            values.published ||
            values.compiled ||
            values.sheets ||
            values.recipes ||
            values.rollback ||
            live) &&
          result
        )
          suite.source = result
        if (name === 'integration' && result) suite.httpTests = result
        if (values.upgrade && name === 'docs')
          await check('Prior CSV import history survives a reviewed draft import', () =>
            verifyPriorImport(w.sql)
          )
      })
    } catch (error) {
      await check('Fixture and workspace lifecycle', async () => {
        throw error
      })
    }
    suite.ms = Math.round(performance.now() - start)
    const passing = suite.checks.filter((x) => x.ok).length
    console.log(
      name,
      `${passing}/${suite.checks.length} passed · ${suite.calls} CLI calls · ${suite.ms} ms`
    )
  }
  if (values['observe-routes']) report.observedRoutes = await coverage(lab.dir)
}

try {
  if (values.report !== undefined) {
    if (!values.report) throw Error('Choose a new filename for --report.')
    if (
      await lstat(values.report).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    )
      throw Error('Report already exists. Choose a new file for --report.')
  }
  if (batches && values.report) {
    const h = await open(values.report + '.partial', 'wx', 0o600)
    progress = h
    await checkpoint()
  }
  report.workspaces = await runLab(exercise, signal, values.packed, values.upgrade)
  signal.throwIfAborted()
  report.completed = new Date().toISOString()
  report.commands = Object.fromEntries(
    [...durations.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, times]) => [name, measurements(times)])
  )
  report.timing = measurements([...durations.values()].flat())
  console.log(
    `${report.passed} checks passed, ${report.failed} failed · ${report.calls} CLI calls · ${report.workspaces} workspaces`
  )
  if (values.report)
    await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
  if (progress) {
    await progress.close()
    progress = undefined
    await unlink(values.report + '.partial')
  }
  if (report.failed) process.exitCode = 1
} catch (e) {
  await progress?.close()
  console.error(safeDiagnostic(e))
  process.exitCode = signal.aborted ? 130 : 1
}
