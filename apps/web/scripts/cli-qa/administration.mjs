import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'

export async function opidentity({ check, cli, api, sql, file }) {
  const key = 'hostManager',
    record = {
      clientId: 'example-client',
      label: 'Engineering',
      registrationId: 'oidc_engineering',
      autoProvisionRole: 'user',
      enabled: false,
    }
  const call = (args, opts) => cli(['identity', ...args], { key, ...opts })
  const read = async (...args) => (await call(args, { key: 'hostReader' })).data
  const write = async (...args) => (await call([...args, '--yes'])).data
  const data = (item) => ['--data', JSON.stringify(item)]
  const secret = 'synthetic-provider-key-for-private-input',
    captured = 'qa-captured@example.invalid'
  const clean = (result) => {
    const value = JSON.stringify(result)
    for (const withheld of [secret, captured, 'lastTestCapture', 'clientSecret'])
      assert.equal(value.includes(withheld), false)
    return result
  }
  let id, domainId
  await check(
    'Identity reads require both personal access and settings grants, writes require both write scopes',
    async () => {
      for (const k of ['automation', 'admin', 'hostAccess', 'hostSettings']) {
        for (const path of ['identity/providers', 'identity/domains', 'identity/methods'])
          await api(path, { key: k, status: 403 })
        await api('identity/providers', { key: k, method: 'PUT', body: record, status: 403 })
      }
      await api('identity/providers', {
        key: 'hostReader',
        method: 'PUT',
        body: record,
        status: 403,
      })
      assert.deepEqual(await read('providers'), [])
    }
  )
  await check(
    'Stored switches, effective methods and the last working sign-in check agree',
    async () => {
      const before = await read('methods')
      assert.equal(before.oauth.password, true)
      const config = await write(
        'update',
        '--open-signup',
        'false',
        '--two-factor',
        '{"required":true}'
      )
      assert.equal(config.openSignup, false)
      assert.equal(config.twoFactor.required, true)
      await write('update', '--two-factor', '{"required":false}')
      const allOff = Object.fromEntries(
        ['google', 'github', 'magicLink', 'password'].map((k) => [k, false])
      )
      await api('identity/methods', { key, method: 'PATCH', body: { oauth: allOff }, status: 409 })
      assert.equal((await read('methods')).oauth.password, true)
      for (const body of [
        { ssoOidc: { lastSuccessfulTestAt: new Date().toISOString() } },
        { oauth: { invented: true } },
        { twoFactor: {} },
      ]) {
        await api('identity/methods', { key, method: 'PATCH', body, status: 400 })
      }
    }
  )
  await check(
    'A limited personal key cannot grant Admin by default or by a claim rule, even with acknowledgement',
    async () => {
      const claimMapping = {
        role: { claimPath: 'groups', rules: [{ whenContains: 'engineering', role: 'admin' }] },
      }
      for (const patch of [
        { autoProvisionRole: 'admin' },
        { claimMapping, acknowledgeAdminRules: true },
      ]) {
        const denial = await call(['save-provider', ...data({ ...record, ...patch }), '--yes'], {
          code: 1,
        })
        assert.equal(denial.error.serverCode, 'GRANT_CEILING')
      }
      await api('identity/providers', {
        key: 'ownerGrants',
        method: 'PUT',
        body: { ...record, claimMapping },
        status: 400,
      })
      const provider = clean(await write('save-provider', ...data(record)))
      id = provider.id
      assert.match(id, /^idp_/)
      assert.equal(provider.configured, false)
      assert.equal(provider.claimMapping, null)
      assert.equal((await write('save-provider', ...data(record))).id, id)
      assert.equal((await read('get-provider', id)).linkedIdentities, 0)
    }
  )
  await check(
    'Claim changes use a compare-and-set and redirects follow the selected callback style',
    async () => {
      const initial = {
        expectedClaimMapping: null,
        operations: [{ op: 'setProfileSync', syncOnSignIn: true }],
      }
      const saved = await write('mapping', id, ...data(initial))
      assert.equal(saved.claimMapping.profile.syncOnSignIn, true)
      await api('identity/providers/' + id + '/mapping', {
        key,
        method: 'PATCH',
        body: initial,
        status: 409,
      })
      const oldStyle = await write('redirect-style', id, '--style', 'legacy')
      const nextStyle = await write('redirect-style', id, '--style', 'current')
      assert.notEqual(oldStyle.callbackPath, nextStyle.callbackPath)
      assert.equal(nextStyle.redirectStyle, 'current')
    }
  )
  await check(
    'Credentials stay out of flags, response bodies, command previews, test capture and audit rows',
    async () => {
      await file('private.json', JSON.stringify({ clientSecret: secret }))
      const plain = JSON.stringify({ clientSecret: secret })
      for (const cmd of [
        ['identity', 'set-secret', id],
        ['api', 'put', '/identity/providers/' + id + '/credentials'],
      ]) {
        clean(await cli([...cmd, '--data', plain, '--yes'], { key, code: 2 }))
        const preview = await cli([...cmd, '--data', '@private.json', '--dry-run'], { key })
        assert.equal(JSON.stringify(preview).includes(secret), false)
      }
      const response = clean(await write('set-secret', id, '--data', '@private.json'))
      assert.equal(response.success, true)
      const [stored] =
        await sql`select secrets from integration_platform_credentials where integration_type='auth_oidc_engineering'`
      assert.ok(stored.secrets && !stored.secrets.includes(secret))
      const capture = {
        registrationId: record.registrationId,
        capturedAt: new Date().toISOString(),
        identity: { email: captured, id: '123' },
        claims: { email: captured },
      }
      await sql`update identity_provider set last_test_capture=${JSON.stringify(capture)}::jsonb where registration_id=${record.registrationId}`
      const provider = clean(await read('get-provider', id))
      assert.equal(provider.configured, true)
      clean(await read('providers'))
      clean(await cli(['api', 'get', '/identity/providers/' + id], { key }))
      clean(await write('save-provider', ...data({ ...record, id, label: 'Development' })))
      clean(await write('redirect-style', id, '--style', 'current'))
      const audit = await cli(['audit', 'list'], { key })
      assert.ok(!JSON.stringify(audit).includes(secret))
    }
  )
  await check(
    'Domain verification can reuse ownership while enforcement still requires a provider test',
    async () => {
      const name = 'idp.example.com'
      const row = await write('add-domain', id, '--name', name)
      domainId = row.id
      assert.equal(row.record.host, '_quackback-verify.' + name)
      assert.match(row.record.value, /^qb-domain-verify=/)
      assert.equal((await read('domains'))[0].providerId, id)
      await sql`update domains set status='verified',verified_at=now() where name=${name}`
      const result = await write('verify-domain', id, domainId)
      assert.equal(result.verified, true)
      const denied = await call(['enforce-domain', domainId, '--enforced', 'true', '--yes'], {
        code: 1,
      })
      assert.equal(denied.error.serverCode, 'SSO_TEST_REQUIRED')
      const changed = await write('enforce-domain', domainId, '--enforced', 'false')
      assert.equal(changed.enforced, false)
      assert.equal(changed.record, null)
    }
  )
  await check(
    'Deleting an unused provider removes its stored encrypted credential and linked domain',
    async () => {
      await write('remove-domain', domainId)
      assert.deepEqual(await read('domains'), [])
      await write('delete-provider', id)
      assert.deepEqual(await read('providers'), [])
      assert.equal(
        (
          await sql`select 1 from integration_platform_credentials where integration_type='auth_oidc_engineering'`
        ).length,
        0
      )
    }
  )
}

export async function opdevelopers({ check, cli, api, origin, sql }) {
  const key = 'hostManager'
  const read = async (...args) => (await cli(args, { key: 'hostReader' })).data
  const write = (...args) => cli([...args, '--yes'], { key })
  const secret = async (result, name) => {
    assert.equal(result.data[name], undefined)
    const file = result.meta.secretFile
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const stored = JSON.parse(await readFile(file, 'utf8'))
    const value = stored.secrets[0][name]
    assert.ok(
      typeof value === 'string' && value.length > 16 && !JSON.stringify(result).includes(value)
    )
    return value
  }
  const redeem = async (code, status = 200) => {
    assert.equal(new URL(origin).hostname, '127.0.0.1')
    const res = await fetch(origin + '/api/widget/install-context', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    })
    assert.equal(res.status, status)
    return res.json()
  }
  await check(
    'A personal key can disable future personal keys without disabling existing keys',
    async () => {
      assert.equal((await read('keys', 'policy')).enabled, true)
      const updated = await write('keys', 'set-policy', '--enabled', 'false')
      assert.equal(updated.data.enabled, false)
      assert.equal((await read('keys', 'policy')).enabled, false)
      await write('keys', 'set-policy', '--enabled', 'true')
      assert.equal((await read('keys', 'policy')).enabled, true)
    }
  )
  await check('Disable registration and MCP independently and verify both persisted', async () => {
    await write('developers', 'update', '--allow-registration', 'false')
    await write('developers', 'update', '--mcp-enabled', 'false')
    const after = await read('developers', 'get')
    assert.equal(after.mcpEnabled, false)
    assert.equal(after.oauthDynamicClientRegistrationEnabled, false)
    await write('developers', 'update', '--allow-registration', 'true', '--mcp-enabled', 'true')
    assert.equal((await read('developers', 'get')).mcpEnabled, true)
    await api('developers', {
      key,
      method: 'PATCH',
      status: 400,
      body: { personalApiKeysEnabled: false },
    })
  })
  await check(
    'Neither a general workspace key nor either single scope can change registration or retrieve credentials',
    async () => {
      for (const k of ['automation', 'admin', 'hostSettings', 'hostAccess', 'hostReader']) {
        for (const path of ['widget/pair', 'widget/secret', 'widget/secret/rotate'])
          await api(path, { key: k, method: 'POST', status: 403 })
        await api('developers', {
          key: k,
          method: 'PATCH',
          status: 403,
          body: { mcpEnabled: true },
        })
        await api('identity/oauth', { key: k, method: 'PUT', status: 403, body: {} })
      }
    }
  )
  await check(
    'Social login credentials travel by stdin and never appear in the listing or the audit log',
    async () => {
      const clientSecret = 'synthetic-testing-social-sign-in'
      const provider = 'github',
        data = JSON.stringify({ provider, credentials: { clientSecret, clientId: 'qa' } })
      const every = await read('identity', 'oauth')
      assert.equal(every.length, 10)
      assert.ok(
        every
          .find((row) => row.provider === provider)
          .fields.find((field) => field.key === 'clientSecret').sensitive
      )
      await cli(['identity', 'set-oauth', '--data', data, '--yes'], { key, code: 2 })
      const saved = await cli(['identity', 'set-oauth', '--data', '-', '--yes'], {
        key,
        input: data,
      })
      assert.equal(saved.data.success, true)
      const providers = await read('identity', 'oauth')
      assert.equal(providers.find((row) => row.provider === provider).configured, true)
      const [row] =
        await sql`select secrets from integration_platform_credentials where integration_type='auth_github'`
      assert.ok(row.secrets && !row.secrets.includes(clientSecret))
      const audit = await read('audit', 'list')
      assert.ok(!JSON.stringify({ audit, providers, saved }).includes(clientSecret))
      await write('identity', 'remove-oauth', '--provider', provider)
      assert.equal(
        (await read('identity', 'oauth')).find((row) => row.provider === provider).configured,
        false
      )
      assert.equal((await read('identity', 'methods')).oauth.github, false)
    }
  )
  await check('Widget pairing exchanges a code twice and refuses the next use', async () => {
    const result = await write('widget', 'pair')
    assert.equal(result.data.maxUses, 2)
    assert.equal(result.data.expiresInSeconds, 900)
    const code = await secret(result, 'code')
    const signer = await secret(await write('widget', 'secret'), 'signingSecret')
    for (let i = 0; i < 2; i++) {
      const exchanged = await redeem(code)
      assert.ok(exchanged.signingSecret === signer)
      assert.equal(exchanged.sdkUrl, result.data.sdkUrl)
    }
    assert.equal((await redeem(code, 404)).error.code, 'CODE_INVALID')
  })
  await check(
    'Widget rotation retires unused pairing codes and all new methods agree on the replacement secret',
    async () => {
      const old = await secret(await write('widget', 'secret'), 'signingSecret')
      const code = await secret(await write('api', 'post', '/widget/pair'), 'code')
      const next = await secret(await write('widget', 'rotate-secret'), 'signingSecret')
      assert.ok(old !== next)
      const denial = await redeem(code, 404)
      assert.ok(!JSON.stringify(denial).includes(next))
      const fresh = await secret(await write('widget', 'pair'), 'code')
      assert.ok((await redeem(fresh)).signingSecret === next)
      assert.ok(
        (await write('api', 'post', '/widget/secret', '--show-secrets')).data.signingSecret === next
      )
      const audit = await read('audit', 'list')
      assert.ok([old, next, code, fresh].every((s) => !JSON.stringify(audit).includes(s)))
    }
  )
}

export async function opaccount({ check, cli, api, sql, authorId }) {
  const own = 'accountFull',
    other = 'accountOther',
    only = 'account'
  const list = async (key, ...args) => (await cli(['notifications', 'list', ...args], { key })).data
  const count = async (key) => (await cli(['notifications', 'unread'], { key })).data.count
  const write = async (key, ...args) => (await cli([...args, '--yes'], { key })).data
  await check(
    'Account scopes are never implicit and cannot target a different person',
    async () => {
      for (const key of ['admin', 'automation']) {
        const denial = await cli(['access', 'explain', 'profile', 'get'], { key, code: 3 })
        assert.equal(denial.data.status, 'denied')
        for (const route of ['profile', 'notifications', 'notifications/preferences'])
          await api(route, { key, status: 403 })
      }
      assert.equal(
        (await cli(['access', 'explain', 'profile', 'get'], { key: 'accountRead' })).data.status,
        'eligible'
      )
      await cli(['access', 'explain', 'profile', 'update'], { key: 'accountRead', code: 3 })
      await api('profile', {
        key: 'accountRead',
        method: 'PATCH',
        body: { name: 'Forbidden' },
        status: 403,
      })
      await api('profile', {
        key: other,
        method: 'PATCH',
        body: { principalId: authorId, name: 'Forbidden' },
        status: 400,
      })
      await api('notifications/read', { key: 'accountRead', method: 'POST', status: 403 })
      assert.equal(
        (await cli(['profile', 'get'], { key: 'accountRead' })).data.principalId,
        authorId
      )
      assert.notEqual((await cli(['profile', 'get'], { key: other })).data.principalId, authorId)
    }
  )
  await check('Simultaneous first-time preferences upserts preserve disjoint fields', async () => {
    await Promise.all(
      ['--email-status-change', '--email-new-comment', '--email-muted'].map((flag) =>
        write(
          other,
          'notifications',
          'set-preferences',
          flag,
          flag === '--email-muted' ? 'true' : 'false'
        )
      )
    )
    const current = (await cli(['notifications', 'preferences'], { key: other })).data
    assert.equal(current.emailStatusChange, false)
    assert.equal(current.emailNewComment, false)
    assert.equal(current.emailMuted, true)
  })
  await check(
    'Profile updates reach the person record and preferences stay per account',
    async () => {
      const profile = await write(
        only,
        'profile',
        'update',
        '--name',
        'New editor',
        '--language',
        'pt-BR'
      )
      assert.equal(profile.name, 'New editor')
      assert.equal(profile.language, 'pt-BR')
      assert.equal(profile.principalId, authorId)
      const reset = await write(only, 'profile', 'update', '--data', '{"language":null}')
      assert.equal(reset.preferredLanguage, null)
      const before = (await cli(['notifications', 'preferences'], { key: other })).data
      const prefs = await write(
        only,
        'notifications',
        'set-preferences',
        '--email-muted',
        'true',
        '--matrix',
        '{"comment_created":{"email":false}}'
      )
      assert.equal(prefs.emailMuted, true)
      assert.equal(prefs.matrix.comment_created.email, false)
      assert.deepEqual((await cli(['notifications', 'preferences'], { key: other })).data, before)
      assert.equal(
        (await cli(['notifications', 'preferences'], { key: 'accountRead' })).data.emailMuted,
        true
      )
    }
  )
  await check(
    'Account scope alone does not reveal or dismiss feedback and support records',
    async () => {
      assert.deepEqual(await list(only), [])
      assert.equal(await count(only), 0)
      assert.equal((await write(only, 'notifications', 'read-all')).count, 0)
      assert.equal(await count(own), 1501)
    }
  )
  await check(
    'All 1,501 visible items page through timestamp ties and omit private event metadata',
    async () => {
      const items = await list('accountRead', '--limit', '81', '--all', '--unread-only', 'true')
      assert.equal(items.length, 1501)
      assert.equal(new Set(items.map((row) => row.id)).size, 1501)
      assert.ok(!JSON.stringify(items).includes('private metadata'))
      const first = items.find((row) => row.title === 'Admin note')
      assert.match(first.id, /^notification_/)
      await api('notifications/' + first.id + '/archive', {
        key: other,
        method: 'POST',
        status: 404,
      })
      await api('notifications?cursor=' + first.id, { key: other, status: 400 })
      assert.equal((await write(own, 'notifications', 'read', first.id)).count, 1)
      assert.equal(await count(own), 1500)
      assert.equal((await write(own, 'notifications', 'archive', first.id)).count, 1)
      const next = await list(own, '--limit', '2', '--cursor', first.id)
      assert.equal(next[0].id, items[1].id)
    }
  )
  await check(
    'Live role, private comments, deleted references and scoped assignments control both badge and list',
    async () => {
      const items = await list(other)
      assert.deepEqual(items.map((row) => row.title).sort(), [
        'Chat preview',
        'Ticket note',
        'Visible feedback',
      ])
      assert.equal(await count(other), 3)
      assert.equal(await count('accountChat'), 2)
      const ticket = items.find((row) => row.title === 'Ticket note')
      const chat = items.find((row) => row.title === 'Chat preview')
      assert.match(ticket.ticketId, /^ticket_/)
      assert.match(chat.conversationId, /^conversation_/)
      await sql`update tickets set assignee_principal_id=requester_principal_id`
      await sql`update conversations set assigned_agent_principal_id=visitor_principal_id`
      assert.equal(await count(other), 1)
      assert.equal(await count('accountChat'), 0)
      assert.equal((await list(other))[0].title, 'Visible feedback')
      for (const id of [chat.id, ticket.id])
        await api('notifications/' + id + '/read', { key: other, method: 'POST', status: 404 })
      assert.equal((await write(other, 'notifications', 'read-all')).count, 1)
      assert.equal((await write(other, 'notifications', 'archive-read')).count, 1)
      const [row] =
        await sql`select count(*)::int as n from in_app_notifications where title in ('Private comment','Chat preview','Ticket note') and read_at is null and archived_at is null`
      assert.equal(row.n, 3)
    }
  )
  await check(
    'Bulk operations affect only visible alerts owned by the selected account',
    async () => {
      assert.equal((await write(own, 'notifications', 'archive-read')).count, 0)
      assert.equal((await write(own, 'notifications', 'read-all')).count, 1500)
      assert.equal(await count(own), 0)
      assert.equal((await write(own, 'notifications', 'archive-read')).count, 1500)
      assert.deepEqual(await list(own), [])
      const [row] =
        await sql`select count(*)::int as n from in_app_notifications where archived_at is null`
      assert.equal(row.n, 5)
    }
  )
}

export async function opinbox({ cli, api, check }) {
  const run = async (key, ...args) => (await cli(args, { key })).data
  const write = (key, ...args) => run(key, ...args, '--yes')
  const list = (key, ...args) => run(key, 'inbox', 'list', ...args)
  const counts = (key) => run(key, 'inbox', 'counts')
  const allViews = (key) => run(key, 'inbox-views', 'list')
  await check(
    'Keyset pagination returns one row per customer pair across all queue sorts',
    async () => {
      for (const sort of ['recent', 'oldest', 'created', 'priority', 'sla', 'waiting']) {
        const rows = await list('admin', '--all', '--limit', '2', '--sort', sort)
        assert.equal(rows.length, 10)
        assert.equal(new Set(rows.map((r) => r.id)).size, 10)
        assert.equal(rows.filter((item) => item.linkedTicket?.title === 'Linked title').length, 1)
      }
      const filtered = await list('admin', '--linked-pairs-only', 'true')
      assert.equal(filtered.length, 1)
      assert.equal(filtered[0].linkedTicket.title, 'Linked title')
      assert.equal((await counts('admin')).ticketsByType.customer, 5)
      await api('inbox?cursor=invalid', { status: 400 })
      await api('inbox?limit=2&limit=3', { status: 400 })
    }
  )
  await check(
    'Split workspace roles independently gate conversations, tickets, counts, filters and previews',
    async () => {
      const conversations = await list('conversations')
      assert.equal(conversations.length, 6)
      assert.ok(conversations.every((r) => r.kind === 'conversation' && r.linkedTicket === null))
      assert.equal((await counts('conversations')).ticketsByType.customer, 0)
      for (const q of [
        'kind=ticket',
        'linkedPairsOnly=true',
        'type=customer',
        'assignee=me',
        'mentions=true',
      ])
        await api('inbox?' + q, { status: 403, key: 'conversations' })
      const tickets = await list('tickets')
      assert.equal(tickets.length, 4)
      assert.ok(tickets.every((r) => r.kind === 'ticket'))
      assert.equal((await counts('tickets')).unassigned, 0)
      for (const q of ['kind=conversation', 'linkedPairsOnly=true', 'channel=messenger'])
        await api('inbox?' + q, { status: 403, key: 'tickets' })
      for (const path of ['inbox', 'inbox/counts', 'inbox-views'])
        await api(path, { key: 'feedback', status: 403 })
    }
  )
  await check(
    'Personal access follows live assignment, including nested tickets and paired filters',
    async () => {
      const scoped = await list('narrowed')
      assert.equal(scoped.length, 5)
      assert.ok(scoped.every((r) => r.kind === 'conversation' && r.linkedTicket === null))
      assert.equal((await list('narrowed', '--linked-pairs-only', 'true')).length, 0)
      assert.equal((await counts('narrowed')).ticketsByType.customer, 0)
      assert.equal((await list('narrowed', '--assignee', 'me')).length, 0)
      assert.equal((await list('admin', '--assignee', 'me')).length, 5)
      assert.equal((await list('admin', '--mentions', 'true')).length, 0)
      const row = (await list('admin', '--kind', 'conversation', '--assignee', 'me'))[0]
      await write('admin', 'conversations', 'assign', row.id, '--unassign')
      assert.equal((await list('narrowed')).length, 6)
    }
  )
  await check(
    'Private queues stay private from other view managers and pins follow sharing',
    async () => {
      const { id } = await write(
        'admin',
        'inbox-views',
        'create',
        '--name',
        'My queue',
        '--filters',
        '{"rules":[{"field":"priority","value":"urgent"}]}',
        '--is-shared',
        'false'
      )
      const path = 'inbox-views/' + id
      assert.equal(
        (await allViews('shared')).some((v) => v.id === id),
        false
      )
      for (const [method, suffix, body] of [
        ['PUT', '/pin'],
        ['PATCH', '', { isShared: true }],
        ['DELETE', ''],
      ])
        await api(path + suffix, { method, key: 'shared', body, status: 404 })
      await write('admin', 'inbox-views', 'update', id, '--is-shared', 'true')
      await api(path + '/pin', { method: 'PUT', key: 'chat', status: 403 })
      await api(path, { method: 'PATCH', body: { isShared: false }, key: 'shared', status: 404 })
      const pinned = async (key) => (await allViews(key)).find((v) => v.id === id)?.isPinned
      await write('shared', 'inbox-views', 'pin', id)
      assert.equal(await pinned('shared'), true)
      assert.equal(await pinned('admin'), false)
      await write('shared', 'inbox-views', 'unpin', id)
      assert.equal(await pinned('shared'), false)
      await write('shared', 'inbox-views', 'pin', id)
      await write('admin', 'inbox-views', 'update', id, '--is-shared', 'false')
      assert.equal(await pinned('shared'), undefined)
      await write('admin', 'inbox-views', 'update', id, '--is-shared', 'true')
      assert.equal(await pinned('shared'), false)
      await write('shared', 'inbox-views', 'delete', id)
      assert.equal(await pinned('admin'), undefined)
    }
  )
  await check(
    'Personal feedback filters are creator-only even against a workspace admin',
    async () => {
      const { id } = await write(
        'shared',
        'post-views',
        'create',
        '--name',
        'Private ideas',
        '--filters',
        '{"minVotes":5}',
        '--is-shared',
        'false'
      )
      assert.equal(
        (await run('shared', 'post-views', 'list')).find((v) => v.id === id).filters.minVotes,
        5
      )
      assert.ok(!(await run('admin', 'post-views', 'list')).some((v) => v.id === id))
      await api('post-views/' + id, { method: 'DELETE', status: 404 })
      await write('shared', 'post-views', 'delete', id)
    }
  )
}

export async function opfields({ check, cli, api, file }) {
  const group = 'conversation-attributes'
  const run = async (key, ...args) => (await cli(args, { key })).data
  const write = (...args) => run('admin', ...args, '--yes')
  const count = async (key) =>
    (await run(key, group, 'counts', '--key', 'region')).map((row) => row.count)
  const hidden = (
    await run('admin', 'inbox', 'list', '--assignee', 'me', '--kind', 'conversation')
  )[0].id
  const visible = (await run('narrowed', 'inbox', 'list', '--kind', 'conversation'))[0].id
  const ticket = (await run('admin', 'tickets', 'list'))[0].id
  let id, option
  await check(
    'Create, rename and expand a shared ticket and conversation dropdown with stable IDs',
    async () => {
      const created = await write(
        group,
        'create',
        '--key',
        'region',
        '--label',
        'Region',
        '--field-type',
        'select',
        '--options',
        '[{"label":"North"}]'
      )
      id = created.id
      option = created.options[0].id
      const changed = await write(
        group,
        'update',
        id,
        '--options',
        JSON.stringify([{ id: option, label: 'Northern' }, { label: 'South' }])
      )
      assert.deepEqual(
        changed.options.map((o) => o.label),
        ['Northern', 'South']
      )
      assert.equal(changed.options[0].id, option)
      assert.equal(
        (await run('chat', group, 'list')).find((v) => v.id === id).options[0].id,
        option
      )
      await api(group + '/' + id, {
        method: 'PATCH',
        body: { options: [{ label: 'Wrong' }] },
        status: 400,
      })
      await api(group + '/' + id, {
        key: 'chat',
        method: 'PATCH',
        body: { label: 'No' },
        status: 403,
      })
    }
  )
  await check(
    'Assignment is checked on the write and on the distribution, including the unset bucket',
    async () => {
      const patch = JSON.stringify({ key: 'region', value: option })
      await write('conversations', 'set-attribute', hidden, '--data', patch)
      assert.deepEqual(await count('admin'), [1, 0, 5])
      assert.deepEqual(await count('narrowed'), [0, 0, 5])
      await run('narrowed', 'conversations', 'set-attribute', visible, '--data', patch, '--yes')
      assert.deepEqual(await count('narrowed'), [1, 0, 4])
      const value = (await run('narrowed', 'conversations', 'attributes', visible)).customAttributes
        .region
      assert.equal(value.v, option)
      assert.equal(value.src, 'teammate')
      assert.equal(
        (await write('tickets', 'set-attribute', ticket, '--data', patch)).customAttributes.region
          .v,
        option
      )
      assert.equal(
        (await run('admin', 'tickets', 'attributes', ticket)).customAttributes.region.v,
        option
      )
      assert.deepEqual(await count('narrowed'), [1, 0, 4])
      for (const path of [
        'tickets/' + ticket + '/attributes',
        'conversations/' + hidden + '/attributes',
      ]) {
        await api(path, { key: 'narrowed', status: 404 })
        await api(path, { key: 'narrowed', method: 'PATCH', body: JSON.parse(patch), status: 404 })
        await api(path, { key: 'chat', method: 'PATCH', body: JSON.parse(patch), status: 403 })
      }
      await write('tickets', 'set-attribute', ticket, '--data', '{"key":"region","value":null}')
      assert.ok(
        !Object.hasOwn(
          (await run('admin', 'tickets', 'attributes', ticket)).customAttributes,
          'region'
        )
      )
    }
  )
  await check(
    'Archiving preserves definitions, reserves the key and stops writes until restore',
    async () => {
      await write(group, 'archive', id)
      assert.equal(
        (await run('chat', group, 'list')).some((d) => d.id === id),
        false
      )
      assert.ok(
        (await run('chat', group, 'list', '--include-archived', 'true')).find((d) => d.id === id)
          .archivedAt
      )
      await api('conversations/' + visible + '/attributes', {
        method: 'PATCH',
        body: { key: 'region', value: null },
        status: 400,
      })
      await api(group, {
        method: 'POST',
        body: { key: 'region', label: 'Region', fieldType: 'text' },
        status: 409,
      })
      await write(group, 'restore', id)
      await write(
        'conversations',
        'set-attribute',
        visible,
        '--data',
        '{"key":"region","value":null}'
      )
      assert.deepEqual(await count('narrowed'), [0, 0, 5])
    }
  )
  await check(
    'AI field previews need explicit confirmation, private inputs and configured AI',
    async () => {
      for (const [verb, body] of [
        ['draft', { label: 'Region', optionLabels: ['North', 'South'] }],
        [
          'preview',
          {
            definition: { label: 'Region', options: [{ label: 'North' }, { label: 'South' }] },
            sampleMessage: 'Northern cities',
          },
        ],
      ]) {
        await file('sample.json', JSON.stringify(body))
        await api(group + '/' + verb, { method: 'POST', body, key: 'conversations', status: 403 })
        await cli([group, verb, '--data', JSON.stringify(body), '--yes'], { code: 2 })
        await cli([group, verb, '--data', '@sample.json', '--dry-run'])
        await api(group + '/' + verb, { method: 'POST', body, status: 400 })
      }
    }
  )
}

export async function opsubscribers({ check, cli, api, sql, file, accessMember }) {
  const addresses = Array.from({ length: 4998 }, (_, i) => 'reader' + i + '@example.test')
  const csv =
    [
      'Display Name,Email',
      ...[...addresses, ' READER0@example.test ', 'unknown@example.test'].map(
        (address) => '"Reader, Synthetic",' + address
      ),
    ].join('\r\n') + '\r\n'
  await file('readers.csv', csv)
  const status = 'status-subscribers'
  const changelog = ['changelog', 'import-subscribers']
  const run = async (key, ...args) => (await cli(args, { key })).data
  const counts = () => run('feedback', status, 'counts')
  const batch = ['--file', 'readers.csv', '--consent']
  const importData = { total: 4999, skipped: 1, optedOut: 1, imported: 4997 }
  await check(
    'A publisher cannot access subscriber identity, counts, requests or follows',
    async () => {
      for (const path of ['', '/counts', '/pending', '/follows'])
        await api('status/subscribers' + path, { key: 'publisher', status: 403 })
      for (const key of ['feedback', 'publisher', 'changelogWrite'])
        await api('status/subscribers/import', {
          key,
          method: 'POST',
          body: { emails: [addresses[1]], consent: true },
          status: 403,
        })
      await api('changelog/subscribers/import', {
        key: 'statusWrite',
        method: 'POST',
        body: { emails: [addresses[1]], consent: true },
        status: 403,
      })
      for (const path of ['status/subscribers/import', 'changelog/subscribers/import']) {
        for (const consent of [undefined, false])
          await api(path, {
            method: 'POST',
            body: { emails: [addresses[1]], consent },
            status: 400,
          })
      }
      for (const command of [[status, 'import'], changelog]) {
        const preview = await run('admin', ...command, ...batch, '--dry-run')
        assert.equal(preview.records, 5000)
        assert.equal(preview.uniqueAddresses, 4999)
        assert.ok(!JSON.stringify(preview).includes('@example.test'))
        await cli([...command, '--file', 'readers.csv', '--yes'], { code: 2 })
      }
      assert.equal((await counts()).active, 0)
    }
  )
  await check(
    'Five thousand CSV records preserve opt-outs with case duplicates, unknowns and repeated imports',
    async () => {
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(await run('statusWrite', status, 'import', ...batch, '--yes'), importData)
        assert.deepEqual(await run('changelogWrite', ...changelog, ...batch, '--yes'), importData)
      }
      assert.equal((await run('feedback', 'users', 'changelog', accessMember)).subscribed, false)
      assert.deepEqual(await counts(), { active: 4997, unsubscribed: 1, total: 4998, pending: 203 })
      const [row] =
        await sql`select count(*)::int as n from changelog_subscriptions where unsubscribed_at is null`
      assert.equal(row.n, 4997)
    }
  )
  await check(
    'Subscribers and pending requests page across tied times without duplicating or omitting records',
    async () => {
      const list = await run('feedback', status, 'list', '--limit', '100', '--all')
      assert.equal(list.length, 4998)
      assert.equal(new Set(list.map((i) => i.email)).size, 4998)
      const filtered = await run('feedback', status, 'list', '--search', 'reader23@')
      assert.equal(filtered.length, 1)
      assert.deepEqual(await run('feedback', status, 'follows', '--all'), [])
      const requests = await run('feedback', status, 'pending', '--limit', '37', '--all')
      assert.equal(new Set(requests.map((i) => i.id)).size, 203)
      assert.ok(!JSON.stringify(requests).includes('fixture-request'))
      assert.equal((await run('admin', status, 'withdraw', requests[0].id, '--yes')).removed, true)
      assert.equal((await counts()).pending, 202)
      await api('status/subscribers/pending?cursor=' + requests[0].id, { status: 400 })
    }
  )
}

export async function opchoices({ check, cli, api, file, accessMember }) {
  const status = 'status-subscribers'
  const run = async (key, ...args) => (await cli(args, { key })).data
  const subscribed = async () =>
    (await run('feedback', 'users', 'changelog', accessMember)).subscribed
  const batch = ['--file', 'readers.csv', '--consent']
  await file(
    'readers.csv',
    'Email\nreader0@example.test\nreader43@example.test\nreader44@example.test\n'
  )
  await check(
    'Manual removals record opt-outs. Reimport and add leave them untouched',
    async () => {
      assert.equal((await run('admin', status, 'import', ...batch, '--yes')).imported, 2)
      const row = (await run('feedback', status, 'list', '--search', 'reader43@'))[0]
      assert.equal((await run('admin', status, 'remove', row.principalId, '--yes')).removed, true)
      assert.equal((await run('admin', status, 'remove', row.principalId, '--yes')).removed, false)
      for (const [email, expected] of [
        ['reader43@example.test', false],
        ['reader999@example.test', true],
      ]) {
        const response = await cli([status, 'add', '--data', '-', '--yes'], {
          input: JSON.stringify({ email, consent: true }),
        })
        assert.equal(response.data.subscribed, expected)
      }
      assert.deepEqual(await run('admin', status, 'import', ...batch, '--yes'), {
        total: 3,
        skipped: 0,
        imported: 1,
        optedOut: 2,
      })
    }
  )
  await check(
    'People and self-service changelog subscriptions remain separate, with explicit restoration consent',
    async () => {
      await api('users/' + accessMember + '/changelog', {
        method: 'PATCH',
        body: { subscribed: true },
        status: 400,
      })
      await api('profile/changelog', { key: 'admin', status: 403 })
      await cli(['users', 'set-changelog', accessMember, '--subscribed', 'true', '--yes'], {
        code: 2,
      })
      await run(
        'admin',
        'users',
        'set-changelog',
        accessMember,
        '--subscribed',
        'true',
        '--consent',
        'true',
        '--yes'
      )
      assert.equal(await subscribed(), true)
      await run('admin', 'users', 'set-changelog', accessMember, '--subscribed', 'false', '--yes')
      assert.equal(await subscribed(), false)
      for (const desired of [true, false]) {
        await run('account', 'profile', 'set-changelog', '--subscribed', String(desired), '--yes')
        assert.equal((await run('account', 'profile', 'changelog')).subscribed, desired)
      }
    }
  )
}

export async function opmonitors({ check, cli, api, sql, workspaceId }) {
  const read = async (...args) => (await cli(args)).data
  const write = (...args) => read(...args, '--yes')
  const publish = async (...args) => (await cli(args, { key: 'publisher' })).data
  const groups = 'monitor-groups',
    templates = 'incident-templates'
  const monitor = await write('monitors', 'create', '--name', 'Platform')
  const second = await write('monitors', 'create', '--name', 'Engine')
  const affected = JSON.stringify([{ componentId: monitor.id, componentStatus: 'partial_outage' }])
  let template
  await check(
    'Group, reorder and ungroup monitors, including per-monitor uptime and publisher redaction',
    async () => {
      const a = await write(groups, 'create', '--name', 'Production')
      const b = await write(groups, 'create', '--name', 'Staging', '--collapsed', 'true')
      await write(groups, 'update', a.id, '--share-incident', 'false')
      await write('monitors', 'update', monitor.id, '--group', a.id)
      await write(groups, 'reorder', '--groups', b.id + ',' + a.id)
      const current = await read(groups, 'list')
      assert.deepEqual(
        current.map((r) => r.id),
        [b.id, a.id]
      )
      assert.deepEqual(current[1].monitorIds, [monitor.id])
      assert.equal(current[1].shareIncident, false)
      await write('monitors', 'reorder', '--monitors', second.id + ',' + monitor.id)
      const uptime = await read('monitors', 'uptime', monitor.id, '--days', '14')
      assert.equal(uptime.componentId, monitor.id)
      assert.equal(uptime.days.length, 14)
      const summary = await publish('status', 'overview')
      assert.equal(summary.monitors.length, 2)
      assert.ok(!JSON.stringify(summary).includes('rootCause'))
      for (const path of ['status/monitors/' + monitor.id + '/uptime', 'status/groups'])
        await api(path, { key: 'publisher', status: 403 })
      await api('status/groups/order', {
        method: 'PUT',
        body: { groupIds: [a.id, a.id] },
        status: 400,
      })
      await write(groups, 'delete', a.id)
      await write(groups, 'delete', b.id)
      assert.equal((await read('monitors', 'get', monitor.id)).groupId, null)
    }
  )
  await check(
    'Publishers can use incident templates without editing them or accidentally emailing subscribers',
    async () => {
      const fields = [
        '--name',
        'Delays',
        '--title',
        'Some delays',
        '--body',
        'Investigating.',
        '--components',
        monitor.id,
      ]
      template = await write(templates, 'create', ...fields)
      assert.deepEqual(template.componentIds, [monitor.id])
      assert.equal((await publish(templates, 'list'))[0].name, 'Delays')
      await write(templates, 'update', template.id, '--name', 'Delays update')
      await api('status/templates/' + template.id, {
        key: 'publisher',
        method: 'DELETE',
        status: 403,
      })
      const create = [
        'incidents',
        'create',
        '--kind',
        'incident',
        '--status',
        'investigating',
        '--title',
        template.title,
        '--body',
        template.body,
        '--affected-components',
        affected,
        '--template',
        template.id,
      ]
      await cli([...create, '--yes'], { code: 2 })
      const item = await publish(...create, '--notify', 'false', '--yes')
      await publish('incidents', 'edit', item.id, '--title', 'Delayed processing', '--yes')
      assert.equal((await publish('incidents', 'get', item.id)).title, 'Delayed processing')
      const update = [
        'incidents',
        'update',
        item.id,
        '--status',
        'monitoring',
        '--body',
        'Back online.',
        '--template',
        template.id,
      ]
      await publish(...update, '--notify', 'false', '--yes')
      assert.equal((await publish(templates, 'list'))[0].usageCount, 2)
      await write(templates, 'delete', template.id)
      await api('status/incidents/' + item.id + '/updates', {
        method: 'POST',
        body: { status: 'monitoring', body: 'No template', templateId: template.id },
        status: 404,
      })
      await publish(
        'incidents',
        'resolve',
        item.id,
        '--body',
        'Resolved.',
        '--notify',
        'false',
        '--yes'
      )
    }
  )
  await check('Start and complete a maintenance incident immediately and delete it', async () => {
    const at = (minutes) => new Date(Date.now() + minutes * 60000).toISOString()
    const impact = JSON.stringify([
      { componentId: second.id, componentStatus: 'under_maintenance' },
    ])
    const item = await write(
      'incidents',
      'create',
      '--kind',
      'maintenance',
      '--status',
      'scheduled',
      '--title',
      'Upgrades',
      '--body',
      'Maintenance due.',
      '--scheduled-start-at',
      at(60),
      '--scheduled-end-at',
      at(120),
      '--affected-components',
      impact,
      '--notify',
      'false'
    )
    const started = await write('incidents', 'start-maintenance', item.id)
    assert.equal(started.status, 'in_progress')
    await write(
      'incidents',
      'update',
      item.id,
      '--status',
      'completed',
      '--body',
      'Complete',
      '--notify',
      'false'
    )
    await write('incidents', 'delete', item.id)
    await api('status/incidents/' + item.id, { status: 404 })
  })
  await check('Editing a not-yet-posted downtime leaves its posting deadline intact', async () => {
    await sql`insert into status_monitor_downtimes(id,component_id,started_at,confirmed_at,post_at) select gen_random_uuid(),id,now(),now(),now()+interval '20 minutes' from status_components where name='Platform'`
    const [row] = await read('monitors', 'downtimes', monitor.id)
    await publish(
      'downtimes',
      'edit',
      row.id,
      '--title',
      'Latency',
      '--body',
      'Investigating',
      '--yes'
    )
    const [updated] = await read('monitors', 'downtimes', monitor.id)
    assert.equal(updated.draftTitle, 'Latency')
    assert.equal(updated.postAt, row.postAt)
  })
  await check(
    'Clearing historical events requires broad write access and the exact workspace',
    async () => {
      await api('status/history/clear', {
        method: 'POST',
        key: 'statusWrite',
        body: { workspaceId },
        status: 403,
      })
      await api('status/history/clear', {
        method: 'POST',
        body: { workspaceId: 'workspace_01h455vb4pex5vsknk084sn02q' },
        status: 400,
      })
      const counts = await write('status', 'clear-history', '--workspace-id', workspaceId)
      assert.ok(counts.incidents >= 1)
      assert.equal((await read('incidents', 'list')).length, 0)
    }
  )
}

export async function oplinks({ check, cli, api, sql }) {
  const run = async (key, ...args) => (await cli(args, { key })).data
  const read = (...args) => run('linksRead', ...args)
  const write = (...args) => run('links', ...args, '--yes')
  const scoped = (...args) => run('narrowed', ...args)
  const monitor = await write('monitors', 'create', '--name', 'System')
  const people = await read('conversations', 'list')
  const conv = people.find((row) => row.subject === 'Support thread 0').id
  const hidden = people.find((row) => row.subject === 'Support thread 5').id
  const incident = await write(
    'incidents',
    'create',
    '--kind',
    'incident',
    '--status',
    'investigating',
    '--title',
    'System outage',
    '--body',
    'Looking into this.',
    '--notify',
    'false',
    '--affected-components',
    JSON.stringify([{ componentId: monitor.id, componentStatus: 'major_outage' }])
  )
  const incidentPath = 'status/incidents/' + incident.id
  const targetId = incident.id
  await check(
    'Discover open incidents without chat access, then enforce each queue, permission and key grant when linking',
    async () => {
      const [first] = await run('publisher', 'incidents', 'linkable', '--query', 'System')
      assert.equal(first.id, targetId)
      assert.equal((await read('conversations', 'incident', conv)).link, null)
      await api(incidentPath + '/conversations', { key: 'publisher', status: 403 })
      await api('conversations/' + conv + '/incident', { key: 'statusWrite', status: 403 })
      for (const key of ['admin', 'linksRead', 'account', 'statusWrite', 'publisher']) {
        await api('conversations/' + conv + '/incident', {
          method: 'POST',
          body: { targetId },
          key,
          status: 403,
        })
      }
      await api('conversations/' + hidden + '/incident', {
        method: 'POST',
        body: { targetId },
        key: 'narrowed',
        status: 404,
      })
      const linkArgs = ['conversations', 'link-incident', conv, '--target-id', targetId]
      const firstLink = await scoped(...linkArgs, '--yes')
      assert.ok(firstLink.linkId.startsWith('status_link_'))
      assert.equal((await write(...linkArgs)).linkId, firstLink.linkId)
      const other = await write('conversations', 'link-incident', hidden, '--target-id', targetId)
      await api('status/links/' + other.linkId, { method: 'DELETE', key: 'narrowed', status: 404 })
    }
  )
  await check(
    'Limit linked conversations to your own queues and reserve shared reply planning for full visibility',
    async () => {
      const visible = await scoped('incidents', 'conversations', incident.id)
      assert.deepEqual(
        visible.conversations.map((r) => r.conversationId),
        [conv]
      )
      assert.equal(Object.hasOwn(visible, 'hiddenCount'), false)
      assert.equal(Object.hasOwn(visible.target, 'linkedCount'), false)
      await api(incidentPath + '/reply', {
        method: 'PUT',
        key: 'narrowed',
        body: { body: 'Hello' },
        status: 403,
      })
      await api(incidentPath + '/retry-replies', { method: 'POST', key: 'narrowed', status: 403 })
      await api(incidentPath + '/retry-replies', { method: 'POST', key: 'links', status: 409 })
      await write('incidents', 'set-reply', targetId, '--body', 'Thank you for reporting this.')
      assert.equal((await read('incidents', 'conversations', targetId)).conversations.length, 2)
      const { link } = await scoped('conversations', 'incident', conv)
      assert.equal(link.target.reply.body, 'Thank you for reporting this.')
      await scoped('conversations', 'unlink-incident', link.linkId, '--yes')
      assert.equal((await read('conversations', 'incident', conv)).link, null)
    }
  )
  await check(
    'Resolution queues a planned conversation reply with subscriber emails disabled. Only failed replies can be requeued',
    async () => {
      await write('incidents', 'resolve', targetId, '--body', 'Resolved', '--notify', 'false')
      const [n] =
        await sql`select count(*)::int as total from job_queue where queue='status-linked-replies'`
      assert.equal(n.total, 1)
      assert.equal((await write('incidents', 'retry-replies', targetId)).queued, 0)
      await sql`update status_incident_conversations set reply_state='failed' where reply_state='pending'`
      assert.equal((await write('incidents', 'retry-replies', targetId)).queued, 1)
      assert.equal((await write('incidents', 'retry-replies', targetId)).queued, 0)
    }
  )
  await check(
    'An unposted downtime uses the same linking rules and cannot be retried before recovery',
    async () => {
      await sql`insert into status_monitor_downtimes(id,component_id,started_at,confirmed_at,post_at) select gen_random_uuid(),id,now(),now(),now()+interval '20 minutes' from status_components where name='System'`
      const [d] = await read('incidents', 'linkable', '--query', 'System')
      assert.equal(d.posted, false)
      await write('conversations', 'link-incident', conv, '--target-id', d.id)
      await write('downtimes', 'set-reply', d.id, '--body', 'Repaired.')
      const linked = await read('downtimes', 'conversations', d.id)
      assert.equal(linked.target.reply.body, 'Repaired.')
      assert.equal(linked.conversations[0].conversationId, conv)
      await api('status/downtimes/' + d.id + '/retry-replies', {
        key: 'links',
        method: 'POST',
        status: 409,
      })
      await write('conversations', 'unlink-incident', linked.conversations[0].linkId)
    }
  )
}

export async function opai({ check, cli, api, file }) {
  const run = async (key, ...args) => (await cli(args, { key })).data
  const write = (key, ...args) => run(key, ...args, '--yes')
  const read = (...args) => run('feedback', ...args)
  const agent = { agent: true, copilot: false },
    copilot = { agent: false, copilot: true }
  const both = { agent: true, copilot: true },
    home = { agent: false, copilot: false, workspace: true }
  const blocked = (key, path, method, body) => api(path, { key, status: 403, method, body })
  await check(
    'Managers can inspect the shared library. Read scope and a live AI role are independently required',
    async () => {
      const tools = await read('ai', 'tools')
      assert.ok(tools.length > 0 && tools.every((t) => ['read', 'write'].includes(t.risk)))
      for (const path of ['ai/skills', 'ai/guidance', 'ai/tools', 'ai/guidance/stats']) {
        for (const key of ['settings', 'other']) await blocked(key, path, 'GET')
      }
      await blocked('feedback', 'ai/skills', 'POST', {
        name: 'Check',
        whenToUse: 'All',
        instructions: 'Yes',
      })
    }
  )
  await check(
    'Create a skill from Markdown. Updates preserve fields and check every past and future assignment',
    async () => {
      const instructions = 'Describe the available delivery options.'
      await file('shipping.md', instructions)
      const item = await write(
        'agent',
        'skills',
        'create',
        '--name',
        'Shipping',
        '--when-to-use',
        'Shipping questions',
        '--file',
        'shipping.md',
        '--assignments',
        JSON.stringify(agent)
      )
      assert.equal(item.instructions, instructions)
      const path = 'ai/skills/' + item.id
      for (const assignments of [copilot, home, both])
        await blocked('agent', path, 'PATCH', { assignments })
      await blocked('copilot', path, 'PATCH', { assignments: copilot })
      await blocked('copilot', path, 'DELETE')
      const off = await write('agent', 'skills', 'update', item.id, '--enabled', 'false')
      assert.deepEqual(off.assignments, agent)
      assert.equal(off.instructions, instructions)
      assert.equal(off.enabled, false)
      await write('admin', 'skills', 'update', item.id, '--assignments', JSON.stringify(home))
      assert.deepEqual((await read('skills', 'get', item.id)).assignments, home)
      await blocked('agent', path, 'DELETE')
      await write('copilot', 'skills', 'delete', item.id)
      assert.equal((await read('skills', 'list')).length, 0)
    }
  )
  await check(
    'Guidance defaults to managed assistants. A reorder with an unauthorized rule changes nothing',
    async () => {
      const create = (key, name) =>
        write(key, 'guidance', 'create', '--name', name, '--instruction', 'Use short sentences.')
      const a = await create('agent', 'Concise'),
        b = await create('copilot', 'Simple'),
        shared = await create('admin', 'Shared')
      assert.deepEqual(a.availability, agent)
      assert.deepEqual(b.availability, copilot)
      assert.deepEqual(shared.availability, both)
      const list = () => read('guidance', 'list')
      const initial = await list()
      assert.ok(initial.charBudget > 0)
      const ruleIds = [b.id, shared.id, a.id]
      await blocked('agent', 'ai/guidance/order', 'PUT', { ruleIds })
      await blocked('copilot', 'ai/guidance/' + shared.id, 'PATCH', { availability: copilot })
      await blocked('agent', 'ai/guidance/' + shared.id, 'DELETE')
      assert.deepEqual(await list(), initial)
      await write('admin', 'guidance', 'reorder', '--rules', ruleIds.join(','))
      assert.deepEqual(
        (await list()).rules.map((r) => r.id),
        ruleIds
      )
      const edit = await write(
        'copilot',
        'guidance',
        'update',
        b.id,
        '--applies-when',
        'Internal requests',
        '--enabled',
        'false'
      )
      assert.equal(edit.appliesWhen, 'Internal requests')
      assert.equal(edit.enabled, false)
      assert.deepEqual(await read('guidance', 'stats'), [])
      for (const [key, row] of [
        ['admin', shared],
        ['agent', a],
        ['copilot', b],
      ])
        await write(key, 'guidance', 'delete', row.id)
      assert.deepEqual((await list()).rules, [])
    }
  )
}

export async function opwebsources({ check, cli, api }) {
  const run = async (key, ...args) => (await cli(args, { key })).data
  const read = (...args) => run('feedback', ...args)
  const write = (key, ...args) => run(key, ...args, '--yes')
  const agent = JSON.stringify({ agent: true, copilot: false })
  const listing = await read('websites', 'list'),
    site = listing.websites[0]
  const path = 'ai/websites/' + site.id
  let pages
  await check(
    'Website imports validate crawl controls offline and refuse a missing AI grant before fetching',
    async () => {
      const base = ['websites', 'add', '--url', 'https://sources.example.test/help']
      const preview = await cli(
        [
          ...base,
          '--crawl',
          'true',
          '--page-limit',
          '100',
          '--include-paths',
          '/help/*',
          '--dry-run',
        ],
        { key: null }
      )
      assert.equal(preview.meta.sent, false)
      await cli([...base, '--page-limit', '10', '--dry-run'], { key: null, code: 2 })
      await api('ai/websites', {
        key: 'other',
        status: 403,
        method: 'POST',
        body: { url: base[3] },
      })
      await api('ai/websites', {
        key: 'copilot',
        status: 403,
        method: 'POST',
        body: { url: base[3], availability: JSON.parse(agent) },
      })
      await api('ai/websites', {
        key: 'agent',
        status: 400,
        method: 'POST',
        body: { url: base[3], maxPages: 4 },
      })
    }
  )
  await check(
    'Page lists are complete at tied timestamps. No page text or URL parameters escape into results or errors',
    async () => {
      assert.equal(site.pageCount, 101)
      assert.equal(site.failedPages.length, 1)
      const notice = listing.notices[0].notice
      assert.match(notice, /^[a-f0-9]{64}$/)
      await write('copilot', 'websites', 'dismiss', '--notice', notice)
      assert.equal((await read('websites', 'list')).notices.length, 0)
      pages = await read('web-pages', 'list', '--website', site.id, '--limit', '25', '--all')
      assert.equal(pages.length, 101)
      assert.equal(new Set(pages.map((p) => p.id)).size, 101)
      assert.doesNotMatch(JSON.stringify([pages, listing]), /masked-value|Synthetic page text/)
    }
  )
  await check(
    'Mixed page assignments protect changes to the entire website. Individual pages can still be managed independently',
    async () => {
      const teamPage = pages.find((p) => p.availability.copilot)
      const blocked = (key, method, suffix, body) =>
        api(path + suffix, { key, method, body, status: 403 })
      for (const key of ['agent', 'copilot']) {
        await blocked(key, 'POST', '/sync')
        await blocked(key, 'DELETE', '')
        await blocked(key, 'PUT', '/availability', { availability: JSON.parse(agent) })
      }
      await api('ai/pages/' + teamPage.id, { key: 'agent', method: 'DELETE', status: 403 })
      const off = await write('copilot', 'web-pages', 'toggle', teamPage.id, '--enabled', 'false')
      assert.equal(off.enabled, false)
      assert.ok(!Object.hasOwn(off, 'content'))
      await write('admin', 'web-pages', 'share', teamPage.id, '--availability', agent)
      await write('agent', 'websites', 'share', site.id, '--availability', agent)
      await write('agent', 'web-pages', 'delete', teamPage.id)
      assert.equal((await read('websites', 'list')).websites[0].pageCount, 100)
      assert.equal((await write('agent', 'websites', 'sync', site.id)).queued, true)
      assert.equal((await write('agent', 'websites', 'sync', site.id)).queued, false)
      await write('agent', 'websites', 'delete', site.id)
      assert.deepEqual(await read('web-pages', 'list', '--website', site.id), [])
    }
  )
}

export async function opagent({ check, cli, api, file, sql }) {
  // The config-file reconciler clears stale locks during production startup.
  await sql`update settings set managed_field_paths='["assistant.agents.agent.voice.responseLength","workspace.name"]'::jsonb`
  const run = async (key, ...args) => (await cli(args, { key })).data
  const get = (key) => run(key, key, 'get')
  const write = (key, revision, ...args) =>
    run(key, key, 'update', '--revision', String(revision), ...args, '--yes')
  const denied = (key, path, body) =>
    api('ai/' + path, { key, status: 403, ...(body ? { method: 'PATCH', body } : {}) })
  const original = await get('agent')
  await check(
    'Only the intended manager sees AI configuration. Configuration changes need both scopes and honor operator locks',
    async () => {
      for (const key of ['feedbackOnly', 'settings', 'other', 'copilot']) await denied(key, 'agent')
      await denied('agent', 'copilot')
      assert.deepEqual(original.managedFieldPaths, ['assistant.agents.agent.voice.responseLength'])
      assert.ok(!Object.hasOwn(original, 'capabilities'))
      await denied('agent', 'agent', {
        expectedRevision: original.revision,
        responseLength: original.voice.responseLength === 'brief' ? 'detailed' : 'brief',
        name: 'Do not apply',
      })
      await denied('feedbackOnly', 'agent', {
        expectedRevision: original.revision,
        name: 'Do not apply',
      })
      assert.deepEqual(await get('agent'), original)
    }
  )
  await check(
    'A stale edit by the other manager cannot undo voice or knowledge settings. Partial patches preserve document access',
    async () => {
      const previous = await get('copilot')
      const voice = 'Stay concise and ask before following up.'
      await file('voice.md', voice)
      const changed = await write(
        'agent',
        original.revision,
        '--name',
        'Finch',
        '--tone',
        'professional',
        '--file',
        'voice.md',
        '--handoff',
        'false',
        '--knowledge',
        '{"documents":false}'
      )
      assert.equal(changed.revision, original.revision + 1)
      assert.equal(changed.voice.additionalInstructions, voice)
      assert.equal(changed.identity.name, 'Finch')
      assert.equal(changed.handoff, false)
      assert.equal(changed.knowledge.documents, false)
      const stale = await cli(
        [
          'copilot',
          'update',
          '--revision',
          String(previous.revision),
          '--qa',
          String(!previous.capabilities.qa),
          '--yes',
        ],
        { key: 'copilot', code: 1 }
      )
      assert.equal(stale.error.code, 'conflict')
      const second = await write(
        'copilot',
        changed.revision,
        '--qa',
        String(!previous.capabilities.qa),
        '--knowledge',
        '{"internalNotes":false}'
      )
      assert.equal(second.capabilities.qa, !previous.capabilities.qa)
      assert.equal(second.knowledge.internalNotes, false)
      const next = await write(
        'agent',
        second.revision,
        '--knowledge',
        JSON.stringify({ status: !changed.knowledge.status })
      )
      assert.equal(next.knowledge.documents, false)
      assert.equal(next.identity.name, 'Finch')
      assert.equal(next.voice.additionalInstructions, voice)
      assert.equal((await get('copilot')).capabilities.qa, !previous.capabilities.qa)
    }
  )
  await check(
    'Tool rules can target built-in writes only and setting them never changes the other assistant',
    async () => {
      const tools = await run('agent', 'ai', 'tools')
      const tool = tools.find((t) => t.risk === 'write')
      assert.ok(tool)
      const before = await get('agent')
      for (const name of ['unknown_tool', tools.find((t) => t.risk === 'read').name])
        await api('ai/agent', {
          method: 'PATCH',
          body: { expectedRevision: before.revision, toolRules: { [name]: 'allow' } },
          key: 'agent',
          status: 400,
        })
      const rule = { [tool.name]: 'ask' }
      const result = await write('agent', before.revision, '--tool-rules', JSON.stringify(rule))
      assert.deepEqual(result.toolRules, rule)
      assert.deepEqual((await get('copilot')).toolRules, {})
      assert.deepEqual((await write('agent', result.revision, '--tool-rules', '{}')).toolRules, {})
    }
  )
  await check(
    'Messenger deployment uses a separate precondition and cannot change the AI behavior revision',
    async () => {
      const before = await get('agent')
      const prior = await run('agent', 'agent', 'deployment')
      const deploy = (expected, target) => [
        'agent',
        'deploy',
        '--expected',
        JSON.stringify(expected),
        '--enabled',
        String(target.enabled),
        '--respond',
        String(target.respond),
        '--yes',
      ]
      const next = { enabled: !prior.enabled, respond: !prior.respond }
      assert.deepEqual(await run('agent', ...deploy(prior, next)), next)
      await cli(deploy(prior, prior), { key: 'agent', code: 1 })
      await cli(deploy(next, prior), { key: 'copilot', code: 1 })
      assert.deepEqual(await run('agent', 'agent', 'deployment'), next)
      await run('agent', ...deploy(next, prior))
      assert.deepEqual(await get('agent'), before)
    }
  )
}

export async function opconnectors({ check, cli, api, file, sql }) {
  const read = async (...args) => (await cli(['connectors', ...args], { key: 'agent' })).data
  const write = async (...args) =>
    (await cli(['connectors', ...args, '--yes'], { key: 'authorized' })).data
  const token = 'synthetic-bearer-key'
  const clean = (value) =>
    assert.doesNotMatch(
      JSON.stringify(value),
      /private-endpoint|hidden-token|hidden-field|private-error|synthetic-bearer-key/
    )
  const [item] = await read('list')
  const path = 'ai/connectors/' + item.id
  const agent = { agent: true, copilot: false }
  await check(
    'Metadata hides endpoint paths, raw errors and schema contents. Workspace and legacy keys cannot administer connections',
    async () => {
      clean(item)
      assert.equal(item.origin, 'https://catalog.example.test')
      assert.equal(item.tools[0].name, 'lookup')
      for (const key of ['settings', 'feedback', 'other']) await api(path, { key, status: 403 })
      for (const key of ['admin', 'agent', 'copilot', 'feedbackOnly', 'scopedAi']) {
        await api(path, { key, method: 'PATCH', body: { assignments: agent }, status: 403 })
        await api(path + '/refresh', { key, method: 'POST', status: 403 })
        await api(path, { key, method: 'DELETE', status: 403 })
      }
      await api(path, {
        key: 'authorized',
        method: 'PATCH',
        body: { url: 'https://elsewhere.example.test' },
        status: 400,
      })
    }
  )
  await check(
    'Manage per-tool policy, move assignments and remove access to Home chat',
    async () => {
      const toolPolicies = {
        groupDefaults: { read: 'approval', write: 'never' },
        tools: { lookup: 'never' },
      }
      const next = await write(
        'update',
        item.id,
        '--tool-policies',
        JSON.stringify(toolPolicies),
        '--assignments',
        JSON.stringify(agent)
      )
      clean(next)
      assert.equal(next.tools[0].policy, 'never')
      await api(path, {
        key: 'scopedAi',
        method: 'PATCH',
        body: { assignments: { ...agent, workspace: true } },
        status: 403,
      })
      await cli(['connectors', 'update', item.id, '--enabled', 'false', '--yes'], {
        key: 'scopedAi',
      })
      assert.equal((await read('get', item.id)).enabled, false)
    }
  )
  await check(
    'Credentials require a private file. A mode change clears the old token and cached tools',
    async () => {
      const body = JSON.stringify({ bearerToken: token })
      await cli(['connectors', 'set-token', item.id, '--data', body, '--yes'], {
        key: 'authorized',
        code: 2,
      })
      await file('token.json', body)
      const next = await write('set-token', item.id, '--data', '@token.json')
      assert.equal(next.toolCount, 0)
      assert.equal(next.authMode, 'bearer')
      assert.ok(next.hasSecret)
      clean(next)
      const [stored] = await sql`select secrets from connectors where slug='catalog'`
      assert.ok(stored.secrets && !stored.secrets.includes(token))
      const none = await write('update', item.id, '--auth-mode', 'none')
      assert.equal(none.hasSecret, false)
      clean(none)
      await write('delete', item.id)
      assert.deepEqual(await read('list'), [])
    }
  )
}

export async function opwidget({ cli, check, api, sql }) {
  const key = 'settingsOnly'
  const widget = async () => (await cli(['widget', 'get'], { key: 'settings' })).data
  const update = async (revision, ...args) =>
    (await cli(['widget', 'update', '--revision', revision, ...args, '--yes'], { key })).data
  const path = 'widget/configuration'
  await check(
    'The widget editor cannot save privileged settings or unsafe home cards',
    async () => {
      const { revision, value } = await widget()
      for (const field of ['requireTokenExpiry', 'tokenExpiryWarning', 'widgetSecret'])
        assert.ok(!(field in value))
      assert.equal(value.messenger.assistant, undefined)
      await api(path, { key: 'reader', status: 403 })
      await api(path, {
        key: 'settings',
        status: 403,
        method: 'PATCH',
        body: { enabled: true, revision },
      })
      for (const patch of [
        { messenger: { assistant: { respond: true } } },
        { messenger: { routing: { enabled: true } } },
        { messenger: { officeHours: { enabled: true } } },
        { requireTokenExpiry: false },
        { home: { heroImageKey: 'foreign/object' } },
        { home: { cards: [{ type: 'link', id: 'a', url: 'javascript:alert(0)' }] } },
        { home: { gradient: { from: 'red;top:0' } } },
        { defaultBoard: 'nothing-here' },
      ])
        await api(path, { key, status: 400, method: 'PATCH', body: { revision, ...patch } })
      assert.equal((await widget()).revision, revision)
    }
  )
  await check(
    'Concurrent revisions permit one editor. Cards and translations are replaced while unrelated values survive',
    async () => {
      const { revision } = await widget()
      const responses = await Promise.all(
        ['First', 'Second'].map((launcherLabel) =>
          api(path, { key, status: [200, 409], method: 'PATCH', body: { revision, launcherLabel } })
        )
      )
      assert.equal(responses.filter((x) => x.data?.revision).length, 1)
      const current = await widget()
      const home = {
        greeting: 'Hi',
        cards: [
          {
            id: 'start',
            type: 'link',
            title: 'Start',
            url: 'https://example.test/getting-started',
          },
        ],
      }
      const translations = { fr: { welcomeMessage: 'Bonjour' }, de: { offlineMessage: 'Morgen' } }
      const withCards = await update(
        current.revision,
        '--home',
        JSON.stringify(home),
        '--visitor-analytics',
        'false',
        '--translations',
        JSON.stringify(translations),
        '--tabs',
        '{"help":true}'
      )
      assert.equal(withCards.value.visitorAnalytics, false)
      assert.equal(withCards.value.tabs.help, true)
      assert.deepEqual(withCards.value.translations, translations)
      assert.deepEqual(withCards.value.home.cards, home.cards)
      const next = await update(
        withCards.revision,
        '--translations',
        '{"fr":{"welcomeMessage":"Salut"}}',
        '--home',
        '{"cards":[]}'
      )
      assert.equal(next.value.home.greeting, 'Hi')
      assert.deepEqual(next.value.home.cards, [])
      assert.deepEqual(Object.keys(next.value.translations), ['fr'])
      assert.equal(next.value.launcherLabel, current.value.launcherLabel)
      await sql`update settings set language_config='{"mainLanguage":"de"}'`
      await api(path, {
        key,
        status: 409,
        method: 'PATCH',
        body: { revision: next.revision, launcherLabel: 'Old' },
      })
    }
  )
  await check(
    'Language coverage and preview are read-only. Drafts require a configured language and the correct write scope',
    async () => {
      const read = async (...args) => (await cli(['languages', ...args], { key: 'settings' })).data
      const first = await read('summary')
      assert.equal(first.defaultLanguage, 'de')
      const impact = await read('preview', '--language', 'fr')
      assert.equal(impact.from, 'de')
      assert.equal(impact.to, 'fr')
      assert.equal((await read('summary')).defaultLanguage, 'de')
      assert.ok((await read('messenger')).extra.includes('fr'))
      await cli(['languages', 'help-center'], { key: 'reader' })
      await api('languages/help-center', { key, status: 403 })
      for (const [route, field] of [
        ['messenger', 'welcomeMessage'],
        ['help-center', 'homepageTitle'],
      ]) {
        const body = { language: 'fr', texts: { [field]: 'Welcome' } }
        const url = 'languages/' + route
        await api(url, {
          method: 'POST',
          body,
          key: route === 'messenger' ? 'settings' : 'reader',
          status: 403,
        })
        await api(url, { method: 'POST', body, status: 404 })
        await api(url, { method: 'POST', body: { ...body, texts: { secret: 'x' } }, status: 400 })
      }
    }
  )
}
