import assert from 'node:assert/strict'

export async function oprolelimits({ api, cli, check, accessMember }) {
  const key = 'access'
  const run = async (...args) => (await cli(args, { key })).data
  const spec = await api('openapi/json', { key: null })
  const roles = await run('roles', 'list')
  const roleId = roles.find((row) => row.name === 'Triage').id
  const preset = roles.find((row) => row.key === 'contributor').id
  const invitationId = (await run('invitations', 'list'))[0].id
  const { id: keyId } = await run(
    'keys',
    'create',
    '--name',
    'Reader',
    '--role-id',
    preset,
    '--scopes',
    'read:feedback',
    '--yes'
  )
  const ids = { roleId, principalId: accessMember, keyId, invitationId }
  const grant = { role: 'member', roleId }
  const previousRoleId = roles.find((row) => row.key === 'previous').id
  for (const [method, path, body] of [
    ['POST', '/roles', { name: 'Another role', permissionKeys: ['post.create'] }],
    ['PATCH', '/roles/{roleId}', { name: 'Renamed' }],
    ['DELETE', '/roles/{roleId}', { reassignToRoleId: roleId }],
    ['PATCH', '/principals/{principalId}', grant],
    ['PATCH', '/members/{principalId}', grant],
    ['POST', '/keys', { name: 'Another key', roleId, scopes: ['read:feedback'] }],
    ['PUT', '/keys/{keyId}/role', { roleId }],
    ['POST', '/invitations', { ...grant, email: 'new@example.test' }],
    ['POST', '/invitations/{invitationId}/resend'],
  ]) {
    await check(method + ' ' + path + ' returns the documented custom role limit', async () => {
      const params = method === 'DELETE' ? { roleId: previousRoleId } : ids
      const url = path.slice(1).replace(/\{(\w+)\}/g, (_, param) => params[param])
      const result = await api(url, { key, method, body, status: 402 })
      assert.equal(result.error, 'tier_limit_exceeded')
      assert.equal(result.limit, 'maxCustomRoles')
      assert.ok(result.message)
      const response = spec.paths[path][method.toLowerCase()].responses['402']
      const schema = response?.content['application/json'].schema
      const match = (schema?.anyOf ?? [schema]).find(
        (s) => s?.properties.limit.const === result.limit
      )
      assert.ok(match, 'Missing custom role limit in the API description')
      assert.equal(match.properties.error.const, result.error)
      assert.deepEqual([...match.required].sort(), Object.keys(result).sort())
      if (path === '/roles') {
        assert.equal(result.current, 2)
        assert.equal(result.max, 0)
      } else {
        assert.equal(result.current, undefined)
        assert.equal(result.max, undefined)
      }
    })
  }
  await check(
    'A refused reassignment preserves the role and allows a built-in replacement',
    async () => {
      const previous = await run('roles', 'get', previousRoleId)
      assert.equal(previous.memberCount, 1)
      const result = await run('roles', 'delete', previousRoleId, '--reassign-to', preset, '--yes')
      assert.equal(result.reassignedCount, 1)
      assert.ok(!(await run('roles', 'list')).some((role) => role.id === previousRoleId))
    }
  )
}

export async function oplimits({ cli, check, authorId, closedId, publicId, signedId }) {
  const show = async (key = 'billing', area = 'billing') =>
    (await cli([area, 'limits'], { key })).data
  const get = async (choice) => (await show()).choices.find((row) => row.key === choice)
  const apply = async (area, key, choice, revision, args, serverCode) => {
    const result = await cli([area, 'keep-' + choice, ...args, '--revision', revision, '--yes'], {
      key,
      code: serverCode ? 1 : 0,
    })
    if (serverCode) assert.equal(result.error.serverCode, serverCode)
    else assert.equal(result.data.ok, true)
  }
  await check(
    'Resource managers and billing managers can review limits independently, without cross-granting authority',
    async () => {
      const summary = await show('readBilling')
      assert.equal(summary.phase, 'grace')
      assert.match(summary.deadlineDay, /^\d{4}-\d{2}-\d{2}$/)
      assert.equal(summary.choices.length, 4)
      for (const choice of summary.choices) {
        assert.ok(choice.candidates.length > choice.cap)
        assert.equal(choice.selectedIds.length, choice.cap)
      }
      assert.equal((await show('caps', 'workspace')).choices.length, 4)
      assert.deepEqual(
        (await show('seats', 'workspace')).choices.map((row) => row.key),
        ['seats']
      )
      for (const key of ['caps', 'seats', 'admin', 'automation'])
        await cli(['billing', 'limits'], { key, code: 1 })
      for (const key of ['billing', 'manageSettings', 'automation'])
        await cli(['workspace', 'limits'], { key, code: 1 })
      assert.deepEqual((await cli(['members', 'seats'], { key: 'seats' })).data, {
        members: 4,
        pendingInvites: 0,
        used: 4,
        limit: 2,
        available: 0,
      })
    }
  )
  await check(
    'Preserve guaranteed seats and reject too many selections or changes with read permission alone',
    async () => {
      const seats = await get('seats')
      assert.deepEqual(seats.lockedIds, [authorId])
      const choices = seats.candidates
        .filter((row) => !seats.selectedIds.includes(row.id))
        .map((row) => row.id)
      await apply(
        'billing',
        'readBilling',
        'seats',
        seats.revision,
        ['--members', choices[0]],
        'FORBIDDEN'
      )
      await apply(
        'workspace',
        'seats',
        'seats',
        seats.revision,
        ['--members', choices.join(',')],
        'LIMIT_TOO_MANY'
      )
      await apply('workspace', 'seats', 'seats', seats.revision, ['--members', choices[0]])
      assert.deepEqual((await get('seats')).selectedIds, [authorId, choices[0]])
    }
  )
  await check(
    'Reject read-only boards and prevent a stale selection from overwriting a colleague’s update',
    async () => {
      const board = await get('board')
      const chosen = board.selectedIds.includes(publicId) ? signedId : publicId
      assert.ok(board.candidates.find((row) => row.id === closedId).disabled)
      await apply(
        'billing',
        'billing',
        'board',
        board.revision,
        ['--board', closedId],
        'LIMIT_READ_ONLY'
      )
      await apply(
        'workspace',
        'manageSettings',
        'board',
        board.revision,
        ['--board', chosen],
        'FORBIDDEN'
      )
      await apply('billing', 'billing', 'board', board.revision, ['--board', chosen])
      await apply(
        'workspace',
        'caps',
        'board',
        board.revision,
        ['--board', board.selectedIds[0]],
        'STALE_LIMITS'
      )
      assert.deepEqual((await get('board')).selectedIds, [chosen])
    }
  )
  await check(
    'Control which status components are public and which sending domains stay active',
    async () => {
      for (const [key, choice] of [
        ['statusComponents', 'components'],
        ['sendingDomains', 'domains'],
      ]) {
        const row = await get(key),
          id = row.candidates.find((c) => !row.selectedIds.includes(c.id)).id
        await apply('workspace', 'seats', choice, row.revision, ['--' + choice, id], 'FORBIDDEN')
        await apply('workspace', 'caps', choice, row.revision, ['--' + choice, id])
        const updated = await get(key)
        assert.ok(updated.selectedIds.includes(id))
        await apply('billing', 'billing', choice, updated.revision, [
          '--' + choice,
          row.selectedIds.join(','),
        ])
        assert.deepEqual((await get(key)).selectedIds, row.selectedIds)
      }
    }
  )
}
