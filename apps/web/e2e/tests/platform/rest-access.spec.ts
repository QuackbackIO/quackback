import { expect } from '../../support/fixtures'
import type { Wire } from '../../support/api-client'
import { expectForbidden, keyApi, keyRow, roleIdOf } from '../../product/api-rest-keys'
import { client, collections, test } from '../../product/rest-journeys'

test(
  'API-R-185 a personal key renames a workspace key without exposing its secret',
  { tag: '@core' },
  async ({ playwright, baseURL, people, rest: { writer, reader }, marker }) => {
    const key = await keyApi(playwright, baseURL, {
      creatorEmail: people.people.admin.email,
      kind: 'workspace',
      roleKey: 'contributor',
      name: marker,
      scopes: ['read:feedback'],
    })
    const path = `keys/${key.id}`
    try {
      const { scopePrincipalId, keyKind, capabilities } = await reader.get('me')
      expect({ scopePrincipalId, keyKind }).toEqual({
        scopePrincipalId: people.people.admin.principalId,
        keyKind: 'personal',
      })
      expect(capabilities).toMatchObject({ exportRead: true, exportCreate: false })
      const grants = (await reader.get('me/permissions')).filter(
        (row: Wire) => row.permission === 'api_key.manage'
      )
      expect(grants).toEqual([
        {
          permission: 'api_key.manage',
          category: 'workspace',
          scope: 'write:access',
          permissionHeld: true,
          scopeHeld: false,
          allowed: false,
        },
      ])
      expect(await reader.get('keys/policy')).toEqual({ enabled: true })
      const roles = await reader.get('keys/roles')
      expect(roles.filter((row: Wire) => row.key === 'contributor')).toMatchObject([
        { id: await roleIdOf('contributor'), grantable: true },
      ])
      const original = await reader.get(path)
      expect(original).toMatchObject({
        id: key.id,
        name: marker,
        kind: 'workspace',
        scopes: ['read:feedback'],
        revokedAt: null,
      })
      const change = { name: `Renamed ${marker}` }
      await reader.refused('PATCH', path, change, 'write:access', 'api_key.manage')
      expect(await reader.get(path)).toEqual(original)
      await writer.request('PATCH', path, change)
      expect(await reader.get(path)).toEqual({ ...original, ...change })
      expect((await keyRow(key.id)).name).toBe(change.name)
    } finally {
      await key.api.dispose()
      await writer.remove(path)
    }
  }
)

collections([
  {
    title: 'API-R-186 a custom role keeps exactly the permissions granted',
    path: 'roles',
    scope: 'write:access',
    permission: 'role.manage',
    detail: true,
    fields: (name) => ({
      name,
      description: 'Read the inbox',
      permissionKeys: ['conversation.view'],
    }),
    expected: { isSystem: false, memberCount: 0 },
  },
  {
    title: 'API-R-187 a team keeps its assignment method and starts empty',
    path: 'teams',
    scope: 'write:access',
    permission: 'team.manage',
    detail: true,
    fields: (name) => ({
      name,
      description: 'Returns',
      assignmentMethod: 'round_robin',
      color: '#145abc',
    }),
    expected: { isDefault: false, memberCount: 0 },
  },
  {
    title: 'API-R-188 a support macro keeps its reply and action',
    path: 'macros',
    scope: 'write:chat',
    permission: 'conversation.manage',
    detail: true,
    fields: (name) => ({
      name,
      body: 'We will check today.',
      scope: 'support',
      actions: [{ type: 'set_priority', priority: 'high' }],
    }),
  },
  {
    title: 'API-R-189 a private inbox view keeps its rules and sort',
    path: 'inbox-views',
    scope: 'write:chat',
    permission: 'conversation.manage_views',
    fields: (name) => ({
      name,
      filters: { rules: [{ field: 'status', value: 'snoozed' }] },
      sort: 'oldest',
      isShared: false,
    }),
  },
  {
    title: 'API-R-190 a feedback view keeps its vote threshold',
    path: 'post-views',
    scope: 'write:feedback',
    permission: 'post.edit',
    fields: (name) => ({ name, filters: { minVotes: 17, sort: 'votes' }, isShared: false }),
  },
])

test(
  'API-R-237 a workspace key loses access as soon as its role changes',
  { tag: '@core' },
  async ({ playwright, baseURL, people, rest: { writer, reader }, marker }) => {
    const role = await writer.create('roles', {
      name: marker,
      permissionKeys: ['conversation.view'],
    })
    const key = await keyApi(playwright, baseURL, {
      creatorEmail: people.people.admin.email,
      kind: 'workspace',
      roleKey: 'contributor',
      scopes: ['read:feedback'],
      name: marker,
    })
    const board = await writer.create('boards', { name: marker })
    const boardPath = `boards/${board.id}`
    const delegated = client(key)
    const path = `keys/${key.id}/role`
    const access = async () =>
      (await delegated.get('me/permissions')).filter(
        (row: Wire) => row.permission === 'post.view_private'
      )
    const listed = async () => (await reader.get('keys')).filter((row: Wire) => row.id === key.id)
    try {
      const held = {
        permission: 'post.view_private',
        scope: 'read:feedback',
        scopeHeld: true,
        permissionHeld: true,
        allowed: true,
      }
      expect(await access()).toMatchObject([held])
      const original = await delegated.get(boardPath)
      expect(original).toMatchObject({ id: board.id, name: marker })
      const data = { roleId: role.id }
      await reader.refused('PUT', path, data, 'write:access', 'api_key.manage')
      expect(await access()).toMatchObject([held])
      expect(await listed()).toMatchObject([{ role: { id: await roleIdOf('contributor') } }])
      await writer.request('PUT', path, data)
      expect(await access()).toMatchObject([{ ...held, permissionHeld: false, allowed: false }])
      await expectForbidden(
        await delegated.send('GET', boardPath),
        "Requires the 'post.view_private' permission",
        { requiredPermission: 'post.view_private' }
      )
      expect(await reader.get(boardPath)).toEqual(original)
      expect(await listed()).toMatchObject([
        { name: marker, scopes: ['read:feedback'], role: { id: role.id, name: marker } },
      ])
    } finally {
      await key.api.dispose()
      await writer.remove(`keys/${key.id}`)
      await writer.remove(`roles/${role.id}`)
      await writer.request('DELETE', boardPath, undefined, 204)
    }
  }
)

test(
  'API-R-238 replacing team members deduplicates a teammate and updates the count',
  { tag: '@core' },
  async ({ rest: { writer, reader }, marker, newTeammate }) => {
    const { principalId, name, email } = await newTeammate({ roleKey: 'contributor' })
    const { id } = await writer.create('teams', { name: marker })
    const path = `teams/${id}/members`
    const change = { principalIds: [principalId, principalId] }
    try {
      await reader.refused('PUT', path, change, 'write:access', 'team.manage')
      expect(await reader.get(path)).toEqual([])
      expect(await writer.request('PUT', path, change)).toEqual({ id, principalIds: [principalId] })
      expect(await reader.get(path)).toEqual([{ principalId, name, email }])
      expect(await reader.get(`teams/${id}`)).toMatchObject({ name: marker, memberCount: 1 })
    } finally {
      await writer.remove(`teams/${id}`)
    }
  }
)
