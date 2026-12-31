import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const id = 'invite_' + suffix
const me = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: 'principal_' + suffix,
  keyKind: 'personal',
  scopes: ['write:settings', 'write:access'],
  capabilities: {},
}

async function refused(t, args, path, limit, current, max) {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: me })
    assert.equal(url.pathname, '/api/v1/' + path)
    send({ error: 'tier_limit_exceeded', limit, current, max, message: 'server text' }, 402)
  })
  const result = await cli([...args, '--yes'], {
    env,
    code: 1,
    input: args.includes('--data') ? JSON.stringify({ email: 'pat@example.test' }) : '',
  })
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1)
  assert.doesNotMatch(JSON.stringify(result), /billing (status|usage)/i)
  if (args.includes('--human')) assert.match(result.stderr, /Server \(untrusted\) +server text/)
  else {
    assert.equal(result.error.serverMessage, 'server text')
    assert.equal(result.error.untrusted, true)
    assert.doesNotMatch(result.error.message + result.error.hint, /server text/)
  }
  return result
}

test('a refused team invitation explains the rolling limit without retrying', async (t) => {
  const { error } = await refused(
    t,
    ['invitations', 'create', '--data', '-', '--json'],
    'invitations',
    'teamInvitesPerDay',
    5,
    5
  )
  assert.equal(error.code, 'tier_limit_exceeded')
  assert.equal(error.limit, 'teamInvitesPerDay')
  assert.equal(error.current, 5)
  assert.equal(error.max, 5)
  assert.equal(error.retryable, false)
  assert.match(error.message, /daily team invitation limit of 5/)
  assert.match(error.hint, /24 hours/)
  assert.match(error.hint, /below the limit/i)
  assert.match(error.hint, /cancel/i)
})

test('a refused portal resend explains how to proceed after a lower limit', async (t) => {
  const { stderr } = await refused(
    t,
    ['portal-invitations', 'resend', id, '--human'],
    'portal/invitations/' + id + '/resend',
    'portalInvitesPerDay',
    4,
    2
  )
  assert.match(stderr, /daily portal invitation limit of 2/)
  assert.match(stderr, /24 hours/)
  assert.match(stderr, /below the limit/i)
  assert.doesNotMatch(stderr, /held|queued|midnight/i)
})

test('a zero team invitation limit directs the sender to an administrator', async (t) => {
  const { error } = await refused(
    t,
    ['invitations', 'resend', id, '--json'],
    'invitations/' + id + '/resend',
    'teamInvitesPerDay',
    0,
    0
  )
  assert.equal(error.max, 0)
  assert.match(error.hint, /invitation/i)
  assert.match(error.hint, /administrator/i)
  assert.doesNotMatch(error.hint, /wait|try again|retry/i)
})

test('a missing portal limit does not promise a later send', async (t) => {
  const path = 'portal/invitations/' + id + '/resend'
  const { error } = await refused(
    t,
    ['api', 'post', '/' + path, '--json'],
    path,
    'portalInvitesPerDay',
    1,
    undefined
  )
  assert.equal(error.limit, 'portalInvitesPerDay')
  assert.equal(error.max, undefined)
  assert.match(error.hint, /administrator/i)
  assert.doesNotMatch(error.hint, /wait|try again|retry/i)
})
