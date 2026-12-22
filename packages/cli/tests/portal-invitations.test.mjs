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

async function create(t, results) {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...workspace, capabilities: {} } })
    assert.equal(url.pathname, '/api/v1/portal/invitations')
    return send({ data: { results } })
  })
  const emails = results.map((result) => result.email)
  return cli(['portal-invitations', 'create', '--data', '-', '--yes'], {
    env,
    code: 11,
    input: JSON.stringify({ emails }),
  })
}

test('a held portal invitation is reported as held, not as a delivery to check', async (t) => {
  const result = await create(t, [
    { email: 'sent@example.test', ok: true, inviteId: invite('a'), emailSent: true },
    { email: 'held@example.test', ok: true, inviteId: invite('b'), emailSent: false, held: true },
  ])
  assert.equal(result.error.code, 'portal_invite_held')
  assert.match(result.error.message, /sent automatically/)
  assert.equal(result.meta.complete, false)
  assert.deepEqual(
    result.data.results.map((row) => row.held ?? false),
    [false, true]
  )
})

test('a failed portal invitation beside a held one is still reported as unconfirmed', async (t) => {
  const result = await create(t, [
    { email: 'held@example.test', ok: true, inviteId: invite('a'), emailSent: false, held: true },
    { email: 'failed@example.test', ok: false, code: 'DELIVERY_UNKNOWN' },
  ])
  assert.equal(result.error.code, 'portal_invite_incomplete')
})
