// Aggregate only finished, successful, instrumented local runs of the
// same tarball. This measures 2xx responses, not branch coverage.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

function count(value, positive = false) {
  assert.ok(Number.isSafeInteger(value) && value >= (positive ? 1 : 0), 'invalid count')
  return value
}

function checkRun(data, version, sha256) {
  assert.equal(data.version, version, 'package version changed')
  assert.equal(data.sha256, sha256, 'different tarball')
  assert.ok(
    !data.partial && Date.parse(data.completed) >= Date.parse(data.started),
    'unfinished run'
  )
  assert.equal(data.failed, 0, 'failed run')
  count(data.passed, true)
  const stress = Array.isArray(data.steps)
  const items = stress ? data.steps : data.scenarios
  const names = new Set()
  if (stress) {
    assert.equal(data.schema, 1)
    count(data.rounds, true)
    count(data.start, true)
    assert.equal(data.cases.length, new Set(data.cases).size, 'duplicate scenario')
    assert.equal(items.length, data.rounds * data.cases.length, 'missing seeds')
    assert.equal(data.passed, items.length)
  } else {
    assert.equal(data.schemaVersion, 1)
    assert.deepEqual(data.skipped, [], 'skipped checks')
    assert.equal(
      data.passed,
      items.reduce((n, item) => n + item.checks.length, 0)
    )
  }
  let workspaces = 0
  let calls = 0
  let apiCalls = 0
  const expected = new Map()
  function fixture(key) {
    expected.set(key, (expected.get(key) ?? 0) + 1)
  }
  for (const item of items) {
    const { name, seed } = item
    assert.match(name, /^[a-z][a-z0-9-]*$/)
    const id = stress ? name + '-' + seed : name
    assert.ok(!names.has(id), 'duplicate scenario or seed')
    names.add(id)
    if (stress) {
      assert.ok(data.cases.includes(name))
      assert.ok(count(seed, true) >= data.start && seed < data.start + data.rounds, 'seed range')
      assert.equal(item.ok, true)
      assert.ok(item.checked && Object.keys(item.checked).length, 'missing observations')
      if (name === 'upload') {
        assert.equal(item.checked.storageFailures, 1)
        fixture('POST /files 500')
      }
      if (name === 'billing') fixture('POST /billing/changes 503')
    } else {
      assert.ok(item.checks.length > 0 && item.checks.every((c) => c.ok === true), 'missing check')
      if (name === 'cloudpaid') fixture('POST /billing/changes 503')
      if (['rollbackposts', 'rollbackdrafts'].includes(name)) fixture('POST /imports/runs 500')
    }
    calls += count(item.calls, true)
    apiCalls += count(item.apiCalls)
    workspaces += name === 'profiles' ? (stress ? 4 : 2) : 1
  }
  assert.equal(workspaces, data.workspaces, 'workspace count')
  assert.equal(calls, stress ? data.cliCalls : data.calls, 'CLI count')
  assert.equal(apiCalls, data.apiCalls, 'direct API count')
  return { stress, expected, calls, apiCalls, workspaces }
}

function checkCollections(reports, manifest) {
  const expected = Object.keys(manifest)
    .filter((key) => manifest[key].pagination === 'cursor')
    .sort()
  const measured = { seeds: 0, lists: 0, generated: 0, returned: 0, pages: 0, namedPages: 0 }
  for (const report of reports) {
    const seeds = new Map()
    const requests = new Map()
    for (const step of report.steps ?? []) {
      const results = step.checked.collections
      if (!Array.isArray(results)) continue
      if (!seeds.has(step.seed)) seeds.set(step.seed, [])
      for (const row of results) {
        const key = 'GET ' + row.path
        assert.ok(expected.includes(key), 'unknown cursor operation')
        assert.ok(row.pages >= 2 && row.returned >= row.generated, 'partial collection check')
        requests.set(key, (requests.get(key) ?? 0) + row.pages * 2 + row.namedPages)
        seeds.get(step.seed).push(key)
        measured.lists++
        for (const field of ['generated', 'returned', 'pages', 'namedPages'])
          measured[field] += count(row[field], true)
      }
    }
    for (const [key, total] of requests) {
      const hits = Object.entries(report.observedRoutes[key] ?? {}).reduce(
        (n, [status, c]) => n + (status.startsWith('2') ? c : 0),
        0
      )
      assert.ok(hits >= total, 'missing page observations')
    }
    for (const keys of seeds.values()) {
      assert.deepEqual(keys.sort(), expected, 'missing cursor collection')
      measured.seeds++
    }
  }
  assert.ok(measured.seeds > 0 && expected.length > 0, 'no pagination runs')
  return measured
}

export function verify(reports, { manifest, version, sha256, allRoutes, allCursors }) {
  assert.ok(reports.length > 0, 'supply one or more report files')
  const routes = Object.fromEntries(
    Object.keys(manifest)
      .sort()
      .map((op) => [op, {}])
  )
  assert.ok(Object.keys(routes).length, 'empty manifest')
  const totals = { workspaces: 0, calls: 0, apiCalls: 0, checks: 0, workflows: 0 }
  const seen = new Set()
  let other = 0
  for (const data of reports) {
    const { stress, expected, calls, apiCalls, workspaces } = checkRun(data, version, sha256)
    const id = [data.started, data.node, data.completed].join(' ')
    assert.ok(!seen.has(id), 'duplicate run')
    seen.add(id)
    totals.workspaces += workspaces
    totals.calls += calls
    totals.apiCalls += apiCalls
    totals[stress ? 'workflows' : 'checks'] += data.passed
    assert.ok(
      data.observedRoutes && Object.keys(data.observedRoutes).length,
      'use --observe-routes'
    )
    const faults = new Map()
    for (const [op, counts] of Object.entries(data.observedRoutes)) {
      assert.ok(op === 'other' || Object.hasOwn(routes, op), 'unknown route')
      assert.ok(Object.keys(counts).length, 'no status codes')
      for (const [status, n] of Object.entries(counts)) {
        count(n, true)
        assert.match(status, /^[2-5][0-9]{2}$/)
        if (op === 'other') {
          assert.equal(status, '200', 'unexpected unmapped reply')
          other += n
          continue
        }
        if (Number(status) >= 500) faults.set(op + ' ' + status, n)
        routes[op][status] = (routes[op][status] ?? 0) + n
      }
    }
    assert.deepEqual(faults, expected, 'unexpected or missing fault response')
  }
  const missing = Object.keys(routes).filter(
    (key) => !Object.keys(routes[key]).some((s) => s.startsWith('2'))
  )
  const total = Object.keys(routes).length
  const ok = total - missing.length
  if (allRoutes)
    assert.equal(ok, total, 'missing successful operations, e.g. ' + missing.slice(0, 4))
  const collections = allCursors ? checkCollections(reports, manifest) : undefined
  return {
    version,
    sha256,
    runs: reports.length,
    totals,
    ok,
    total,
    missing,
    other,
    routes,
    collections,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    options: {
      'all-routes': { type: 'boolean' },
      'all-cursors': { type: 'boolean' },
      report: { type: 'string' },
    },
    allowPositionals: true,
  })
  const root = new URL('../../../../../packages/cli/', import.meta.url)
  const { version } = JSON.parse(await readFile(new URL('package.json', root)))
  const archive = new URL('out/quackback-cli-' + version + '.tgz', root)
  const sha256 = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex')
  assert.equal((await readFile(new URL(archive.href + '.sha256'), 'utf8')).split(' ')[0], sha256)
  const manifest = JSON.parse(await readFile(new URL('src/api/manifest.json', root)))
  const data = await Promise.all(positionals.map(async (path) => JSON.parse(await readFile(path))))
  const result = verify(data, {
    manifest,
    version,
    sha256,
    allRoutes: values['all-routes'],
    allCursors: values['all-cursors'],
  })
  if (values.report)
    await writeFile(values.report, JSON.stringify(result, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
  console.log(
    result.ok + '/' + result.total,
    'operations with a 2xx response in',
    result.runs,
    'runs'
  )
  console.log(JSON.stringify(result.totals))
  if (result.collections) console.log(JSON.stringify(result.collections))
}
