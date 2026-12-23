import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const workspace = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: 'principal_' + suffix,
  keyKind: 'personal',
  scopes: ['write:settings', 'write:access'],
}
const invite = (n) => 'invite_' + suffix.slice(0, -1) + n

test('listing expired invitations keeps the status filter across all pages', async (t) => {
  const { cli } = await sandbox(t)
  const rows = ['b', 'a'].map((n) => ({ id: invite(n), status: 'expired' }))
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') {
      return send({
        data: { ...workspace, scopes: ['read:settings', 'read:access'], capabilities: {} },
      })
    }
    const first = !url.searchParams.has('cursor')
    return send({
      data: [rows[first ? 0 : 1]],
      meta: { pagination: { hasMore: first, cursor: first ? rows[0].id : null } },
    })
  })
  const result = await cli(
    ['portal-invitations', 'list', '--all', '--limit', '1', '--status', 'expired', '--json'],
    { env }
  )
  assert.deepEqual(result.data, rows)
  assert.equal(result.meta.complete, true)
  assert.equal(result.meta.pagination.hasMore, false)
  const pages = calls.filter((c) => c.url.pathname === '/api/v1/portal/invitations')
  assert.equal(pages.length, 2)
  for (const { url } of pages) {
    assert.equal(url.searchParams.get('status'), 'expired')
    assert.equal(url.searchParams.get('limit'), '1')
  }
  assert.equal(pages[1].url.searchParams.get('cursor'), rows[0].id)
})

async function create(t, results, { human = false, api = false } = {}) {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
    assert.equal(url.pathname, '/api/v1/portal/invitations')
    return send({ data: { results } })
  })
  const emails = results.map((result) => result.email)
  const command = api ? ['api', 'post', '/portal/invitations'] : ['portal-invitations', 'create']
  const result = await cli([...command, '--data', '-', '--yes', human ? '--human' : '--json'], {
    env,
    code: 11,
    input: JSON.stringify({ emails }),
  })
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1)
  return result
}

const held = {
  email: 'held@example.test',
  ok: true,
  inviteId: invite('a'),
  emailSent: false,
  held: true,
}
const failed = { email: 'failed@example.test', ok: false, code: 'DELIVERY_UNKNOWN' }

test('a held resend explains automatic delivery without suggesting another try', async (t) => {
  const { cli } = await sandbox(t)
  const id = invite('a')
  const path = '/portal/invitations/' + id + '/resend'
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
    assert.equal(url.pathname, '/api/v1' + path)
    return send({ error: { code: 'INVITE_HELD', message: 'held@example.test' } }, 409)
  })
  const result = await cli(['portal-invitations', 'resend', id, '--yes', '--json'], {
    env,
    code: 1,
  })
  assert.equal(result.error.code, 'conflict')
  assert.equal(result.error.serverCode, 'INVITE_HELD')
  assert.match(result.error.message, /held/)
  assert.match(result.error.hint, /Do not resend.*automatically.*daily limit.*before it expires/)
  assert.doesNotMatch(JSON.stringify(result.error), /@example\.test/)
  const { stderr } = await cli(['api', 'post', path, '--yes', '--human'], { env, code: 1 })
  assert.ok(stderr.includes(result.error.hint))
  assert.equal(calls.filter((c) => c.method === 'POST').length, 2)
})

for (const status of [400, 409]) {
  test('expired portal invitation guidance after HTTP ' + status, async (t) => {
    const { cli } = await sandbox(t)
    const { env, calls } = await mock(t, ({ url }, send) => {
      if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
      return send({ error: { code: 'INVITE_EXPIRED', message: 'held@example.test' } }, status)
    })
    const result = await cli(['portal-invitations', 'resend', invite('a'), '--yes'], {
      env,
      code: 1,
    })
    assert.equal(result.error.serverCode, 'INVITE_EXPIRED')
    assert.match(result.error.message, /expired/)
    assert.match(result.error.hint, /Cancel.*held.*pending.*new invitation/)
    assert.doesNotMatch(JSON.stringify(result.error), /automatically|@example\.test/)
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1)
  })
}

test('a cancellation conflict helps the caller check for an already expired invitation', async (t) => {
  const { cli } = await sandbox(t)
  const id = invite('a')
  const path = '/portal/invitations/' + id
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
    assert.equal(url.pathname, '/api/v1' + path)
    return send({ error: { code: 'CONFLICT', message: 'expired@example.test' } }, 409)
  })
  const result = await cli(['portal-invitations', 'cancel', id, '--yes', '--json'], {
    env,
    code: 1,
  })
  assert.equal(result.error.code, 'conflict')
  assert.equal(result.error.serverCode, 'CONFLICT')
  assert.match(
    result.error.hint,
    /quackback portal-invitations list --json --all --limit 100.*expired.*no need to cancel/
  )
  assert.doesNotMatch(JSON.stringify(result.error), /@example\.test|try again/i)
  const { stderr } = await cli(['api', 'delete', path, '--yes', '--human'], { env, code: 1 })
  assert.ok(stderr.includes(result.error.hint))
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 2)
})

test('a missing invitation on resend points back to the list without assuming expiry', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
    return send({ error: { code: 'NOT_FOUND', message: 'expired@example.test' } }, 404)
  })
  const result = await cli(['portal-invitations', 'resend', invite('a'), '--yes'], { env, code: 1 })
  assert.equal(result.error.code, 'not_found')
  assert.match(
    result.error.hint,
    /quackback portal-invitations list --json --all --limit 100.*pending/
  )
  assert.doesNotMatch(JSON.stringify(result.error), /@example\.test|has expired/i)
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1)
})

test('a held portal invitation is reported as held, not as a delivery to check', async (t) => {
  const result = await create(t, [
    { email: 'sent@example.test', ok: true, inviteId: invite('a'), emailSent: true },
    { ...held, inviteId: invite('b') },
  ])
  assert.equal(result.error.code, 'portal_invite_held')
  assert.match(result.error.message, /daily invitation limit/)
  assert.match(result.error.message, /do not resend held invitations/i)
  assert.match(result.error.message, /sent automatically/)
  assert.equal(result.meta.complete, false)
  assert.deepEqual(
    result.data.results.map((row) => row.held ?? false),
    [false, true]
  )
})

test('a failed invitation takes priority and the held row keeps its retry guidance', async (t) => {
  const result = await create(t, [held, failed])
  assert.equal(result.error.code, 'portal_invite_incomplete')
  assert.equal(result.meta.complete, false)
  assert.deepEqual(result.data.results, [held, failed])
  assert.match(result.error.message, /mail settings/)
  assert.match(result.error.message, /do not resend held invitations/i)
  assert.match(result.error.message, /sent automatically if the limit allows before they expire/)
})

test('the human API output explains mixed results even when the failed row comes first', async (t) => {
  const { stdout, stderr } = await create(t, [failed, held], { human: true, api: true })
  assert.match(stdout, /"held": true/)
  assert.match(stderr, /portal_invite_incomplete/)
  assert.match(stderr, /do not resend held invitations/i)
})

test('an ordinary unconfirmed delivery still calls for checking mail settings', async (t) => {
  const result = await create(t, [
    { email: 'unsent@example.test', ok: true, inviteId: invite('c'), emailSent: false },
  ])
  assert.equal(result.error.code, 'portal_invite_incomplete')
  assert.match(result.error.message, /mail settings/)
  assert.doesNotMatch(result.error.message, /held|automatically/i)
})
