import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const roleId = 'role_' + suffix
const person = 'principal_' + suffix
const invite = 'invite_' + suffix
const key = 'api_key_' + suffix
const me = {
  workspaceId: 'workspace_' + suffix,
  principalId: person,
  scopePrincipalId: person,
  keyKind: 'personal',
  scopes: ['write:access', 'read:feedback'],
  capabilities: {},
}
const grant = ['--role', 'member', '--role-id', roleId]
const roleList = /quackback roles list/
const memberRoles =
  /quackback roles list.*permissions.*built-in role other than Owner.*only the access this person needs.*administrator/
const keyRoles =
  /quackback keys roles.*isSystem.*grantable.*quackback roles get.*permissions.*only the access the key needs.*administrator/

for (const [path, args, advice] of [
  ['roles/' + roleId, ['roles', 'update', roleId, '--name', 'Triage'], /keep their access/],
  [
    'roles/' + roleId,
    ['roles', 'delete', roleId, '--reassign-to', 'role_01h455vb4pex5vsknk084sn02r'],
    /quackback roles list.*permissions.*--reassign-to.*built-in role other than Owner.*isSystem.*true/,
  ],
  ['principals/' + person, ['members', 'update', person, ...grant], memberRoles],
  [
    'members/' + person,
    ['api', 'patch', '/members/' + person, '--data', JSON.stringify({ role: 'member', roleId })],
    memberRoles,
  ],
  [
    'keys',
    ['keys', 'create', '--name', 'Reader', '--scopes', 'read:feedback', '--role-id', roleId],
    keyRoles,
  ],
  ['keys/' + key + '/role', ['keys', 'role', key, '--role-id', roleId], keyRoles],
  ['invitations', ['invitations', 'create', '--email', 'user@example.test', ...grant], memberRoles],
  [
    'invitations/' + invite + '/resend',
    ['invitations', 'resend', invite],
    /pending invitation.*resend.*links.*daily limit/i,
  ],
]) {
  test('a locked custom role gives a next step for ' + args.slice(0, 2).join(' '), async (t) => {
    const { cli } = await sandbox(t)
    const { env, calls } = await mock(t, ({ url }, send) => {
      if (url.pathname === '/api/v1/me') return send({ data: me })
      assert.equal(url.pathname, '/api/v1/' + path)
      send({ error: 'tier_limit_exceeded', limit: 'maxCustomRoles', message: 'server text' }, 402)
    })
    const { error } = await cli([...args, '--json', '--yes'], { env, code: 1 })
    assert.equal(error.code, 'tier_limit_exceeded')
    assert.equal(error.limit, 'maxCustomRoles')
    assert.equal(error.retryable, false)
    assert.equal(error.max, undefined)
    assert.equal(error.current, undefined)
    assert.match(error.message, /custom roles/)
    assert.match(error.hint, advice)
    assert.equal(error.serverMessage, 'server text')
    assert.equal(error.untrusted, true)
    assert.doesNotMatch(error.message + error.hint, /server text|24 hours|billing usage/)
    assert.equal(calls.filter((call) => call.method !== 'GET').length, 1)
  })
}

test('the custom role count stays visible when creating another role', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: me })
    assert.equal(url.pathname, '/api/v1/roles')
    send({ error: 'tier_limit_exceeded', limit: 'maxCustomRoles', current: 2, max: 2 }, 402)
  })
  const { stderr } = await cli(
    ['roles', 'create', '--name', 'Triage', '--permissions', 'post.create', '--human', '--yes'],
    { env, code: 1 }
  )
  assert.match(stderr, /custom role limit of 2.*Current usage is 2/)
  assert.match(stderr, roleList)
  assert.doesNotMatch(stderr, /locked|pending invitation/)
})

test(
  'key creation and role deletion suggest checks on the selected profile',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { cli } = await sandbox(t)
    const env = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
    const role = {
      id: 'role_' + suffix.slice(0, -1) + 'r',
      key: 'contributor',
      name: 'Contributor',
      isSystem: true,
    }
    const selected = await mock(t, ({ url, method }, send) => {
      if (url.pathname === '/api/v1/me') return send({ data: me })
      if (url.pathname === '/api/v1/keys/roles')
        return send({
          data: [
            {
              id: 'role_' + suffix.slice(0, -1) + 's',
              key: 'owner',
              name: 'Owner',
              isSystem: true,
              grantable: true,
              highImpact: true,
            },
            { ...role, grantable: true, highImpact: false },
          ],
        })
      const detail = {
        ...role,
        description: null,
        permissionKeys: ['post.view_private'],
        newPermissionKeys: [],
        memberCount: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      if (url.pathname === '/api/v1/roles/' + role.id) return send({ data: detail })
      if (url.pathname === '/api/v1/roles') {
        assert.equal(method, 'GET')
        return send({ data: [detail] })
      }
      if (url.pathname === '/api/v1/roles/' + roleId) {
        assert.equal(method, 'DELETE')
        return send({ error: 'tier_limit_exceeded', limit: 'maxCustomRoles' }, 402)
      }
      assert.equal(url.pathname, '/api/v1/keys')
      assert.equal(method, 'POST')
      send({ error: 'tier_limit_exceeded', limit: 'maxCustomRoles' }, 402)
    })
    // A period copied after the profile name must not select the default workspace.
    const other = await mock(t, (_, send) =>
      send({ data: { ...me, workspaceId: me.workspaceId.slice(0, -1) + 'r' } })
    )
    for (const [name, origin] of [
      ['work.', other.origin],
      ['work', selected.origin],
    ]) {
      await cli(['auth', 'login', '--profile', name, '--url', origin, '--with-token'], {
        input: 'qb_SYNTHETIC_LOGIN\n',
        env,
      })
    }
    const before = other.calls.length
    const { error } = await cli(
      [
        'keys',
        'create',
        '--name',
        'Reader',
        '--role-id',
        roleId,
        '--scopes',
        'read:feedback',
        '--yes',
        '--profile',
        'work',
        '--json',
      ],
      { env, code: 1 }
    )
    const commands = [...error.hint.matchAll(/quackback (.+?) to /g)].map((m) => m[1])
    assert.deepEqual(commands, [
      'keys roles --profile work --json',
      'roles get "$ROLE_ID" --profile work --json',
    ])
    const { data: roles } = await cli(commands[0].split(' '), { env })
    const builtIn = roles.find(
      (item) => item.key === 'contributor' && item.isSystem && item.grantable
    )
    assert.equal(builtIn.highImpact, false)
    const { data } = await cli(commands[1].replace('"$ROLE_ID"', builtIn.id).split(' '), { env })
    assert.deepEqual(data.permissionKeys, ['post.view_private'])
    const removal = await cli(
      [
        'roles',
        'delete',
        roleId,
        '--reassign-to',
        'role_' + suffix.slice(0, -1) + 't',
        '--yes',
        '--profile',
        'work',
        '--json',
      ],
      { env, code: 1 }
    )
    assert.equal(removal.error.code, 'tier_limit_exceeded')
    const suggestion = removal.error.hint.match(/quackback (.+?) to /)?.[1]
    assert.equal(suggestion, 'roles list --profile work --json')
    const listed = await cli(suggestion.split(' '), { env })
    assert.equal(listed.data[0].id, builtIn.id)
    assert.deepEqual(listed.data[0].permissionKeys, ['post.view_private'])
    assert.equal(other.calls.length, before)
  }
)
