import assert from 'node:assert/strict'
import test from 'node:test'
import { verify } from './verify.mjs'

const pkg = {
  version: '1.0.0-test',
  sha256: 'a'.repeat(64),
  manifest: { 'POST /files': {}, 'GET /posts': {} },
  allRoutes: true,
}

const run = {
  version: pkg.version,
  sha256: pkg.sha256,
  node: 'v24',
  started: '2026-01-01T00:00:00Z',
  completed: '2026-01-01T00:01:00Z',
  schema: 1,
  start: 1,
  rounds: 1,
  passed: 1,
  failed: 0,
  workspaces: 1,
  apiCalls: 0,
  cases: ['upload'],
  cliCalls: 3,
  steps: [
    { name: 'upload', seed: 1, ok: true, checked: { storageFailures: 1 }, calls: 3, apiCalls: 0 },
  ],
  observedRoutes: { 'POST /files': { 500: 1, 201: 1 }, 'GET /posts': { 200: 1 } },
}

test('combines only observed template responses and reports gaps', () => {
  const extra = { ...run, started: '2026-01-01T00:00:01Z' }
  const result = verify([run, extra], pkg)
  assert.equal(result.ok, 2)
  assert.equal(result.totals.workflows, 2)
  assert.deepEqual(result.routes['POST /files'], { 201: 2, 500: 2 })
  const rejected = { ...run.observedRoutes, 'GET /posts': { 403: 1 } }
  const partial = verify([{ ...run, observedRoutes: rejected }], { ...pkg, allRoutes: false })
  assert.deepEqual(partial.missing, ['GET /posts'])
  assert.throws(() => verify([{ ...run, observedRoutes: rejected }], pkg), /missing successful/)
  assert.throws(() => verify([run, run], pkg), /duplicate run/)
})

test('each round needs a distinct seed even when the totals match', () => {
  const twoRounds = {
    ...run,
    rounds: 2,
    passed: 2,
    workspaces: 2,
    cliCalls: 6,
    steps: [run.steps[0], { ...run.steps[0], seed: 2 }],
    observedRoutes: { 'POST /files': { 500: 2, 201: 2 }, 'GET /posts': { 200: 2 } },
  }
  assert.equal(verify([twoRounds], pkg).totals.workflows, 2)
  twoRounds.steps[1].seed = 1
  assert.throws(() => verify([twoRounds], pkg), /duplicate scenario or seed/)
})

for (const [reason, edit] of Object.entries({
  'digest mismatch': (r) => (r.sha256 = 'b'.repeat(64)),
  'zero checks': (r) => (r.passed = 0),
  'missing seed': (r) => (r.rounds = 2),
  'incomplete run': (r) => (r.partial = true),
  'unreported failure': (r) => (r.steps[0].ok = false),
  'wrong seed': (r) => (r.steps[0].seed = 9),
  'wrong calls': (r) => (r.steps[0].calls = 0),
  'unrecognized operation': (r) => (r.observedRoutes['GET /missing'] = { 200: 1 }),
  'unexpected fault': (r) => (r.observedRoutes['GET /posts'][503] = 1),
  'extra storage failure': (r) => r.observedRoutes['POST /files'][500]++,
  'missing expected fault': (r) => delete r.observedRoutes['POST /files'][500],
  'zero receipts': (r) => (r.observedRoutes['GET /posts'][200] = 0),
  'no CLI observations': (r) => delete r.observedRoutes,
})) {
  test('rejects ' + reason, () => {
    const copy = structuredClone(run)
    edit(copy)
    assert.throws(() => verify([copy], pkg), { name: 'AssertionError' })
  })
}

test('cross-checks regular workspace suites, including the second profile', () => {
  const suite = {
    ...run,
    schemaVersion: 1,
    steps: undefined,
    workspaces: 2,
    calls: 3,
    skipped: [],
    scenarios: [{ name: 'profiles', checks: [{ ok: true }], calls: 3, apiCalls: 0 }],
    observedRoutes: {
      'GET /posts': { 200: 1, 404: 1 },
      'POST /files': { 201: 1 },
      other: { 200: 1 },
    },
  }
  const result = verify([suite], pkg)
  assert.equal(result.totals.checks, 1)
  assert.equal(result.totals.workspaces, 2)
  assert.equal(result.other, 1)
  assert.throws(() => verify([{ ...suite, skipped: ['profiles'] }], pkg), /skipped checks/)
  assert.throws(() => verify([{ ...suite, workspaces: 1 }], pkg), /workspace count/)
  suite.scenarios[0].checks = []
  assert.throws(() => verify([suite], pkg))
})

test('each pagination seed must demonstrate all cursors across full, resumed and named reads', () => {
  const opts = {
    ...pkg,
    allCursors: true,
    manifest: { ...pkg.manifest, 'GET /posts': { pagination: 'cursor' } },
  }
  const data = structuredClone(run)
  data.cases = ['pagecontent']
  data.steps[0].name = 'pagecontent'
  data.steps[0].checked = {
    collections: [{ path: '/posts', generated: 13, returned: 15, pages: 2, namedPages: 1 }],
  }
  data.observedRoutes['POST /files'] = { 201: 1 }
  data.observedRoutes['GET /posts'] = { 200: 5 }
  assert.equal(verify([data], opts).collections.lists, 1)
  const manifest = { ...opts.manifest, 'GET /users': { pagination: 'cursor' } }
  assert.throws(
    () => verify([data], { ...opts, manifest, allRoutes: false }),
    /missing cursor collection/
  )
  data.observedRoutes['GET /posts'][200] = 4
  assert.throws(() => verify([data], opts), /missing page observations/)
  data.steps[0].checked.collections[0].returned = 12
  assert.throws(() => verify([data], opts), /partial collection check/)
})
