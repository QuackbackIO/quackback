import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const flow = 'workflow_' + suffix
const version = 'workflow_version_' + suffix
const workspace = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: 'principal_' + suffix,
  keyKind: 'personal',
  scopes: ['write:chat', 'write:access', 'write:settings'],
}
const revision = { updatedAt: '2026-05-20T11:15:00.001Z', status: 'draft' }
const input = JSON.stringify(revision)
const old = 'before@example.test'
const to = 'after@example.test'
const cases = [
  [
    ['workflows', 'update', flow, '--name', 'Edited', '--revision', input],
    { name: 'Edited', revision },
  ],
  [
    ['workflows', 'status', flow, '--status', 'paused', '--revision', input],
    { status: 'paused', revision },
  ],
  [['workflows', 'restore', flow, version, '--revision', input], { revision }],
  [
    [
      'api',
      'post',
      '/workflows/' + flow + '/versions/' + version + '/restore',
      '--data',
      JSON.stringify({ revision }),
    ],
    { revision },
  ],
  [
    ['email', 'set-forwarding', '--target', to, '--add', 'true'],
    { forwardingTarget: to, add: true },
  ],
  [
    ['email', 'set-forwarding', '--target', to, '--previous', old],
    { forwardingTarget: to, previous: old },
  ],
  [['email', 'clear-forwarding', '--address', to], { address: to }],
  [
    ['api', 'delete', '/settings/email/forwarding', '--data', JSON.stringify({ address: to })],
    { address: to },
  ],
]

test('guarded writes stay offline during dry runs and stop before sending a change to an older server', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    assert.equal(url.pathname, '/api/v1/me')
    return send({ data: { ...workspace, capabilities: {} } })
  })
  for (const [args, data] of cases) {
    const dry = await cli([...args, '--dry-run'], { env })
    assert.deepEqual(dry.data.bodyFields, Object.keys(data).sort())
    assert.equal(dry.meta.sent, false)
    assert.ok(!JSON.stringify(dry).includes(to))
    const blocked = await cli([...args, '--yes'], { env, code: 1 })
    assert.equal(
      blocked.error.code,
      data.revision ? 'workflow_revision_unavailable' : 'inbound_addresses_unavailable'
    )
  }
  assert.equal(calls.length, cases.length)
})

test('workflow status prints a separate resume warning and keeps the structured JSON', async (t) => {
  const { cli } = await sandbox(t)
  const resumeWarning = {
    code: 'WORKFLOW_SETUP_REQUIRED',
    choice: 'assign_team',
    message: 'Choose a team for each assignment.',
  }
  const { env } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: workspace })
    return send({ data: { id: flow, status: 'live', resumeWarning } })
  })
  const args = ['workflows', 'status', flow, '--status', 'live', '--yes']
  const { stdout } = await cli([...args, '--human'], { env })
  assert.match(stdout, /^Warning +This workflow is live\. Choose a team for each assignment\.$/m)
  assert.doesNotMatch(stdout, /resumeWarning|WORKFLOW_SETUP_REQUIRED/)
  assert.deepEqual((await cli([...args, '--json'], { env })).data.resumeWarning, resumeWarning)
})

test('stale workflow hints cover named commands and direct requests without a retry', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({ data: { ...workspace, capabilities: { workflowRevisions: true } } })
    return send({ error: { code: 'REVISION_MISMATCH' } }, 412)
  })
  const writes = cases.filter(([, data]) => data.revision)
  for (const [args] of writes) {
    const { error } = await cli([...args, '--yes'], { env, code: 1 })
    assert.equal(error.code, 'stale_plan')
    assert.equal(error.serverCode, 'REVISION_MISMATCH')
    assert.match(error.message, /workflow.*revision/)
    assert.match(error.hint, /Set WORKFLOW_ID to the workflow ID/)
    assert.ok(error.hint.includes('quackback workflows get "$WORKFLOW_ID"'))
    assert.match(error.hint, /status and updatedAt as JSON.*--revision.*revision field/)
    assert.doesNotMatch(error.hint, /--profile|--yes|--show-secrets/)
  }
  assert.equal(calls.filter((request) => request.method !== 'GET').length, writes.length)
})

if (process.platform === 'linux') {
  test('stale workflow hints keep the selected profile in the terminal', async (t) => {
    const { cli } = await sandbox(t)
    const { origin } = await mock(t, ({ url }, send) => {
      if (url.pathname === '/api/v1/me')
        return send({ data: { ...workspace, capabilities: { workflowRevisions: true } } })
      return send({ error: { code: 'REVISION_MISMATCH' } }, 412)
    })
    const env = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
    const flag = ['--profile', 'work']
    await cli(['auth', 'login', ...flag, '--url', origin, '--with-token'], {
      env,
      input: 'qb_SYNTHETIC_LOGIN\n',
    })
    const { stderr } = await cli([...cases[0][0], ...flag, '--yes', '--human'], { env, code: 1 })
    assert.ok(stderr.includes('quackback workflows get "$WORKFLOW_ID" --profile work'))
    assert.doesNotMatch(stderr, /qb_SYNTHETIC_LOGIN|--yes|--show-secrets/)
  })
}

test('explicit selectors reach the chosen server and never appear in the URL', async (t) => {
  const { cli } = await sandbox(t)
  const changes = []
  const { env } = await mock(t, ({ url, body, method }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: { ...workspace, capabilities: { workflowRevisions: true, inboundAddresses: true } },
      })
    assert.equal(url.search, '')
    assert.ok(['POST', 'PATCH', 'PUT', 'DELETE'].includes(method))
    changes.push(body)
    if (url.pathname.endsWith('/email/forwarding')) {
      return send({
        data:
          method === 'DELETE'
            ? { route: null }
            : { id: 'channel_account_' + suffix, forwardingTarget: to },
      })
    }
    return send({ data: { id: flow, status: 'draft', name: 'Edited' } })
  })
  for (const [args, data] of cases) {
    await cli([...args, '--yes'], { env })
    assert.deepEqual(changes.at(-1), data)
  }
  for (const args of [
    ['workflows', 'restore', flow, version],
    ['email', 'clear-forwarding'],
  ]) {
    await cli([...args, '--yes'], { env })
    assert.equal(changes.at(-1), null)
  }
  assert.equal(changes.length, cases.length + 2)
})

test('ambiguous selections stop locally', async (t) => {
  const { cli } = await sandbox(t)
  for (const args of [
    ['email', 'set-forwarding', '--target', to, '--add', 'true', '--previous', old],
    ['email', 'set-forwarding', '--target', to, '--add', 'false'],
    ['email', 'clear-forwarding', '--data', '{}'],
    ['workflows', 'restore', flow, version, '--data', '{}'],
    ['workflows', 'update', flow, '--revision', input],
    ['workflows', 'status', flow, '--status', 'draft', '--revision', '{"status":"draft"}'],
    [
      'workflows',
      'restore',
      flow,
      version,
      '--revision',
      '{"status":"unknown","updatedAt":"2025-01-01"}',
    ],
  ]) {
    const failure = await cli([...args, '--dry-run'], { code: 2 })
    assert.equal(failure.error.code, 'invalid_usage')
  }
})

test('an unexpected response leaves the outcome unknown and never retries a change', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({ data: { ...workspace, capabilities: { workflowRevisions: true } } })
    return send({ data: { updated: true } })
  })
  const result = await cli([...cases[0][0], '--yes'], { env, code: 12 })
  assert.equal(result.error.code, 'outcome_unknown')
  assert.equal(result.error.retryable, false)
  assert.match(result.error.message, /Do not repeat/)
  assert.doesNotMatch(result.error.hint, /posts list|board/)
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 1)
})
