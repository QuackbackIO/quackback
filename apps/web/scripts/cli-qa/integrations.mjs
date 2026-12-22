import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

export async function opsync({ check, cli, api, sql }) {
  const invoke = async (key, ...args) => (await cli(['integration-sync', ...args], { key })).data
  const list = (key) => invoke(key, 'list', '--provider', 'github', '--all')
  const [ticket] =
    await sql`select id from integration_sync_operations where source_type='ticket' limit 1`
  const [event] =
    await sql`select id from integration_sync_operations where source_type='event' limit 1`
  await check(
    'A burst of 113 changes within one millisecond paginates exactly once across five pages',
    async () => {
      const rows = await list('fullManager')
      assert.equal(rows.length, 113)
      assert.equal(new Set(rows.map((item) => item.id)).size, 113)
      assert.equal(rows.filter((row) => row.sourceType === 'ticket').length, 28)
      assert.equal(rows.at(-1).sourceTitle, 'Support-only job')
      assert.doesNotMatch(JSON.stringify(rows), /provider-private/)
      await api('integration-sync?provider=github&cursor=nope', { key: 'feedback', status: 400 })
    }
  )
  await check(
    'Cross-product history hides ticket rows, operation details and recovery from keys without chat access',
    async () => {
      const rows = await list('feedback')
      assert.equal(rows.length, 85)
      assert.ok(rows.every((row) => row.sourceType === 'event' && row.actions.length === 0))
      await api('integration-sync/' + ticket.id, { key: 'manager', status: 400 })
      await api('integration-sync/' + ticket.id + '/recover', {
        key: 'manager',
        method: 'POST',
        status: 400,
        body: { actionId: randomUUID(), action: 'cancel', revision: 1 },
      })
      for (const key of ['automation', 'admin', 'feedback'])
        await api('integration-sync/' + event.id, { key, status: 403 })
      const item = await invoke('observer', 'inspect', event.id)
      assert.deepEqual(item.item.actions, [])
      assert.doesNotMatch(JSON.stringify(item), /provider-private/)
      await api('integration-sync/' + event.id + '/recover', {
        key: 'observer',
        method: 'POST',
        status: 403,
        body: {},
      })
    }
  )
  await check(
    'A reviewed decision is replayable once logically and cannot apply to a stale revision',
    async () => {
      const action = randomUUID()
      const inspect = () => invoke('manager', 'inspect', event.id)
      const current = (await inspect()).item
      assert.deepEqual(current.actions, ['retry', 'cancel'])
      const run = () =>
        invoke(
          'manager',
          'recover',
          event.id,
          '--action-id',
          action,
          '--action',
          'cancel',
          '--revision',
          '1',
          '--yes'
        )
      assert.ok((await run()).success)
      assert.ok((await run()).success)
      const confirmed = (await inspect()).item
      assert.equal(confirmed.revision, 2)
      assert.equal(confirmed.state, 'cancelled')
      const stale = await api('integration-sync/' + event.id + '/recover', {
        key: 'manager',
        method: 'POST',
        status: 409,
        body: { actionId: randomUUID(), action: 'retry', revision: 1 },
      })
      assert.equal(stale.error.code, 'SYNC_CHANGED')
      await api('integration-sync/' + event.id + '/verify', {
        key: 'manager',
        method: 'POST',
        status: 400,
        body: { reference: 'ORG/repo#23' },
      })
      const [total] = await sql`select count(*)::int as n from integration_sync_actions`
      assert.equal(total.n, 1)
    }
  )
}

export async function opintegrations({ cli, api, check, sql, boardId }) {
  const invoke = async (key, ...args) => (await cli(['integrations', ...args], { key })).data
  const write = (...args) => invoke('manager', ...args, '--yes')
  const get = (id) => invoke('observer', 'get', id)
  const rows = await invoke('feedback', 'list')
  const { id } = rows.find((row) => row.provider === 'github')
  const slack = rows.find((row) => row.provider === 'slack')
  const path = 'integrations/' + id
  const previous = await get(id)
  const { revision } = previous
  const clean = (result) =>
    assert.doesNotMatch(JSON.stringify(result), /provider-private|accessToken|org\/repo|secrets/i)
  await check(
    'Directory and catalog capabilities are separated from secrets and configuration',
    async () => {
      const catalog = await invoke('feedback', 'catalog')
      assert.ok(catalog.length >= 20)
      assert.equal(catalog.find((p) => p.provider === 'github').oauth, true)
      assert.equal(catalog.find((p) => p.provider === 'github').issueSearch, true)
      assert.equal(catalog.find((p) => p.provider === 'github').issueStatuses, true)
      assert.equal(catalog.find((p) => p.provider === 'slack').issueSearch, false)
      assert.ok(
        catalog
          .find((p) => p.provider === 'trello')
          .destinations.some((d) => d.kind === 'list' && d.parent === 'board')
      )
      assert.ok(previous.destinations.some((d) => d.kind === 'repo'))
      assert.equal(previous.summary.hasDestination, true)
      clean([rows, previous, catalog])
      for (const key of ['admin', 'automation', 'feedback']) {
        await api(path, { key, status: 403 })
        await api(path + '/destinations?kind=repo', { key, status: 403 })
        await api('integrations/authorize', {
          key,
          status: 403,
          method: 'POST',
          body: { provider: 'github' },
        })
      }
      for (const key of ['observer', 'automation', 'admin']) {
        await api(path, { key, method: 'PATCH', status: 403, body: { revision, enabled: false } })
        await api(path, { key, method: 'DELETE', status: 403, body: { revision } })
      }
    }
  )
  await check(
    'An unconfigured provider or delivery URL cannot become a destination through arbitrary configuration',
    async () => {
      const key = 'manager'
      await api(path, {
        key,
        method: 'PATCH',
        status: 400,
        body: { revision, config: { channelId: 'x' } },
      })
      await api(path, {
        key,
        method: 'PATCH',
        status: 400,
        body: { revision, events: [{ eventType: 'conversation.created', enabled: true }] },
      })
      await api(path + '/destination', {
        key,
        method: 'PUT',
        status: 400,
        body: { revision, kind: 'repo', destinationId: 'new' },
      })
      await api('integrations/authorize', {
        key,
        method: 'POST',
        body: { provider: 'unsupported' },
        status: 400,
      })
      await api('integrations/authorize', {
        key,
        method: 'POST',
        body: { provider: 'zendesk' },
        status: 400,
      })
      assert.equal((await get(id)).revision, revision)
    }
  )
  await check(
    'Enabling an event, pausing and reconnecting use reviewed revisions without losing provider configuration',
    async () => {
      const updated = await write(
        'update',
        id,
        '--revision',
        revision,
        '--events',
        JSON.stringify([{ eventType: 'post.created', enabled: true }])
      )
      assert.equal(updated.summary.eventCount, 1)
      assert.notEqual(updated.revision, revision)
      await api(path, {
        key: 'manager',
        method: 'PATCH',
        status: 409,
        body: { revision, enabled: false },
      })
      const paused = await write('update', id, '--revision', updated.revision, '--enabled', 'false')
      assert.equal(paused.status, 'paused')
      const resumed = await write('update', id, '--revision', paused.revision, '--enabled', 'true')
      assert.equal(resumed.status, 'active')
      clean([updated, paused, resumed])
      const [persisted] =
        await sql`select config->>'accessToken'='provider-private-field' as retained from integrations where integration_type='github'`
      assert.equal(persisted.retained, true)
      await api(path, {
        key: 'manager',
        method: 'DELETE',
        status: 409,
        body: { revision: paused.revision },
      })
      assert.equal((await write('disconnect', id, '--revision', resumed.revision)).id, id)
      await api(path, { key: 'manager', status: 404 })
    }
  )
  await check(
    'Channel delivery requires the underlying read grant and an active destination',
    async () => {
      const info = await get(slack.id)
      assert.equal(info.mappings[0].channelId, 'C123')
      const input = {
        revision: info.revision,
        channelId: 'C123',
        events: [{ eventType: 'message.created', enabled: true }],
        boardIds: [boardId],
      }
      const route = 'integrations/' + slack.id + '/channel'
      await api(route, { key: 'manager', method: 'PUT', body: input, status: 403 })
      await api(route, { key: 'fullManager', method: 'PUT', body: input, status: 400 })
      const result = await write(
        'remove-channel',
        slack.id,
        '--channel',
        'C123',
        '--revision',
        info.revision
      )
      assert.equal(result.mappings.length, 0)
      assert.notEqual(result.revision, info.revision)
    }
  )
}

export async function opproviders({ check, cli, api, sql, origin }) {
  const key = 'manager',
    provider = 'github'
  const invoke = async (...args) => (await cli(['integrations', ...args], { key })).data
  const creds = () => invoke('credentials', '--provider', provider)
  const credentials = { clientId: 'synthetic-application', clientSecret: 'synthetic-credential' }
  const secret = JSON.stringify({ provider, credentials })
  const segment = {
    provider: 'segment',
    incomingSecret: 'synthetic-incoming-secret',
    writeKey: 'synthetic-outgoing',
    outgoingEnabled: true,
  }
  const connect = async (data) =>
    (
      await cli(['integrations', 'connect', '--data', '-', '--yes'], {
        key,
        input: JSON.stringify(data),
      })
    ).data
  const clean = (object) =>
    assert.doesNotMatch(
      JSON.stringify(object),
      /synthetic-credential|synthetic-application|synthetic-incoming|synthetic-outgoing|provider-private/
    )
  await check(
    'An OAuth app change is personal. A delivery key cannot modify sign-in credentials',
    async () => {
      const before = await creds()
      assert.equal(before.configured, false)
      assert.equal(before.managed, false)
      assert.ok(before.fields.some((f) => f.key === 'clientSecret' && f.sensitive))
      const path = 'integrations/credentials'
      for (const k of ['automation', 'admin', 'observer'])
        await api(path, { key: k, method: 'PUT', body: JSON.parse(secret), status: 403 })
      await api(path, {
        key,
        method: 'PUT',
        body: { provider, credentials: { ...credentials, unknown: 'x' } },
        status: 400,
      })
      await api(path, { key, method: 'DELETE', body: { provider: 'auth_github' }, status: 400 })
      await cli(['integrations', 'set-credentials', '--data', secret, '--yes'], { key, code: 2 })
      const saved = await cli(['integrations', 'set-credentials', '--data', '-', '--yes'], {
        key,
        input: secret,
      })
      const after = await creds()
      assert.equal(after.configured, true)
      clean([saved, after])
      const [row] =
        await sql`select secrets from integration_platform_credentials where integration_type='github'`
      assert.ok(row.secrets)
      clean(row)
    }
  )
  await check(
    'An authorization handoff stays in a private file by default. A browser session is still required',
    async () => {
      const result = await cli(['integrations', 'authorize', '--provider', 'github', '--yes'], {
        key,
      })
      assert.ok(!JSON.stringify(result).includes('state='))
      const file = result.meta.secretFile
      assert.equal((await stat(file)).mode & 0o777, 0o600)
      const stored = JSON.parse(await readFile(file, 'utf8'))
      assert.equal(new URL(stored.secrets[0].authorizationUrl).origin, origin)
      const direct = await invoke('authorize', '--provider', 'github', '--show-secrets', '--yes')
      const url = new URL(direct.authorizationUrl)
      assert.equal(url.origin, origin)
      assert.equal(url.pathname, '/oauth/github/connect')
      assert.ok(url.searchParams.get('state'))
      assert.equal(direct.expiresInSeconds, 300)
      clean(direct)
      await invoke('remove-credentials', '--provider', provider, '--yes')
      assert.equal((await creds()).configured, false)
    }
  )
  await check(
    'Direct credentials use stdin and a revision for replacement. Stored secrets and audits remain private',
    async () => {
      const payload = JSON.stringify(segment)
      await cli(['integrations', 'connect', '--data', payload, '--yes'], { key, code: 2 })
      const preview = await cli(['integrations', 'connect', '--data', '-', '--dry-run'], {
        key,
        input: payload,
      })
      assert.equal(preview.meta.sent, false)
      const connected = await connect(segment)
      assert.equal(connected.provider, 'segment')
      const current = await invoke('get', connected.id)
      await api('integrations/connect', { key, status: 409, method: 'POST', body: segment })
      const updated = await connect({ ...segment, revision: current.revision })
      assert.equal(connected.id, updated.id)
      const [record] =
        await sql`select secrets,config from integrations where integration_type='segment'`
      assert.ok(record.secrets)
      assert.equal(record.config.outgoingEnabled, true)
      const audit = await cli(['audit', 'list'], { key })
      clean([preview, current, connected, updated, record, audit])
    }
  )
  await check(
    'Webhook test delivery requires explicit opt-in. Invalid provider and endpoint forms fail before a request',
    async () => {
      for (const body of [
        { provider: 'n8n', webhookUrl: 'https://synthetic.example.test/hook' },
        { provider: 'zapier', webhookUrl: 'https://synthetic.example.test/hook', sendTest: true },
        { provider: 'make', webhookUrl: 'https://synthetic.example.test/hook', sendTest: true },
        { provider: 'ntfy', url: 'https://synthetic.example.test/topic' },
        { provider: 'stripe', apiKey: 'invalid' },
        {
          provider: 'freshdesk',
          subdomain: 'invalid.example.test',
          apiKey: 'synthetic-credential',
        },
        {
          provider: 'azure_devops',
          organizationUrl: 'https://synthetic.example.test/',
          pat: 'private',
        },
        { provider: 'shortcut', apiToken: '' },
        { ...segment, writeKey: undefined },
      ])
        await api('integrations/connect', { key, body, method: 'POST', status: 400 })
    }
  )
}

export async function opissues({ check, cli, api, sql, boardId }) {
  const key = 'approver'
  const tickets = async (...args) => (await cli(['tickets', ...args], { key })).data
  const [first, second] = await tickets('list')
  const id = first.id,
    base = 'tickets/' + id
  const write = (command, ...args) => tickets(command, id, ...args, '--yes')
  const target = ['--provider', 'github']
  const preview = (...extra) => tickets('issue-preview', id, ...target, ...extra)
  await check(
    'Existing links are repository-scoped, replayable, and isolated to their own ticket',
    async () => {
      const available = await tickets('issues', id)
      assert.ok(
        available.trackers.some((t) => t.integrationType === 'github' && t.canLink && t.canCreate)
      )
      const link = await write('link-issue', ...target, '--reference', 'org/repo#23')
      const again = await write(
        'link-issue',
        ...target,
        '--reference',
        'https://github.com/org/repo/issues/23'
      )
      assert.equal(link.id, again.id)
      await api(base + '/issues', {
        key,
        method: 'POST',
        body: { provider: 'github', reference: 'other/repo#2' },
        status: 400,
      })
      await tickets('unlink-issue', second.id, link.id, '--yes')
      assert.equal((await tickets('issues', id)).links.length, 1)
      await write('unlink-issue', link.id)
      assert.equal((await tickets('issues', id)).links.length, 0)
      await api(base + '/issues', { key: 'feedback', status: 403 })
      const post = (
        await cli(['posts', 'create', '--board', boardId, '--title', 'Issue test', '--yes'])
      ).data
      assert.deepEqual((await cli(['posts', 'issues', post.id])).data, [])
    }
  )
  await check(
    'Tracker searches use the provider capability and require explicit integration access',
    async () => {
      for (const path of [
        'issue-search?provider=github&query=test',
        'issue-statuses?provider=github',
      ])
        for (const k of ['admin', 'automation', 'feedback', 'approver'])
          await api('integrations/' + path, { key: k, status: 403 })
      await api('integrations/issue-search?provider=unknown&query=test', {
        key: 'observer',
        status: 400,
      })
      await api('integrations/issue-statuses?provider=unknown', { key: 'observer', status: 400 })
      assert.deepEqual(
        (await cli(['integrations', 'issue-statuses', ...target], { key: 'observer' })).data,
        []
      )
    }
  )
  await check(
    'Customer text is opt-in. Omission, stale review and a changed account fail before remote work',
    async () => {
      await write('note', '--content', 'Private ticket note')
      await write('reply', '--content', 'Message for issue')
      const view = await preview()
      assert.equal(view.message, 'omit')
      assert.doesNotMatch(view.bodyMarkdown, /Private ticket note|Message for issue/)
      const extended = await preview('--message', 'include')
      assert.match(extended.bodyMarkdown, /Message for issue/)
      assert.doesNotMatch(extended.bodyMarkdown, /Private ticket note/)
      assert.notEqual(extended.revision, view.revision)
      const action = { key, method: 'POST' }
      const body = { provider: 'github', revision: view.revision }
      await api(base + '/issue-operations', { ...action, body, status: 400 })
      await api(base + '/issue-operations', {
        ...action,
        body: { ...body, message: 'include' },
        status: 409,
      })
      for (const k of ['admin', 'automation', 'chat'])
        await api(base + '/issue-operations', {
          ...action,
          key: k,
          body: { ...body, message: 'omit' },
          status: 403,
        })
      await sql`update integrations set connected_at=now()+interval '1 day' where integration_type='github'`
      await api(base + '/issue-operations', {
        ...action,
        body: { ...body, message: 'omit' },
        status: 409,
      })
      const [count] =
        await sql`select count(*)::int n from integration_sync_operations where kind='create'`
      assert.equal(count.n, 0)
    }
  )
  await check(
    'Matching approval queues once. The tracker operation can only be looked up for the right ticket',
    async () => {
      const current = await preview()
      const args = ['create-issue', ...target, '--message', 'omit', '--revision', current.revision]
      const result = await write(...args)
      assert.equal(result.state, 'queued')
      assert.deepEqual(await write(...args), result)
      assert.equal((await tickets('issue-status', id, result.operationId)).state, 'queued')
      await api('tickets/' + second.id + '/issue-operations/' + result.operationId, {
        key,
        status: 404,
      })
      const [count] =
        await sql`select count(*)::int n from integration_sync_operations where kind='create'`
      assert.equal(count.n, 1)
    }
  )
}

export async function optracking({ check, cli, api, sql }) {
  const key = 'curator'
  const { id } = (await cli(['integrations', 'list'], { key })).data.find(
    (i) => i.provider === 'shortcut'
  )
  const path = 'integrations/' + id + '/status-sync'
  const action = (verb, ...args) => cli(['integrations', verb, id, ...args], { key })
  const details = async () => (await action('status-sync')).data
  const { revision } = await details()
  const post = (await cli(['statuses', 'list'])).data.find((s) => s.slug === 'planned').id
  const ticket = (await cli(['tickets', 'statuses'])).data[0].id
  const maps = {
    statusMappings: { Ready: post, New: null },
    pushStatusMappings: { [post]: 'Ready' },
    ticketStatusMappings: { New: ticket },
    ticketPushStatusMappings: { [ticket]: 'New' },
  }
  const method = 'PUT'
  await check(
    'Workspace keys and managers without write access to all tickets cannot delegate status changes',
    async () => {
      for (const other of ['automation', 'admin', 'fullManager', 'manager', 'observer']) {
        await api(path, { key: other, method, body: { revision, ...maps }, status: 403 })
        await api(path + '/enable', { key: other, method: 'POST', body: { revision }, status: 403 })
      }
      await api(path, { key: 'manager', status: 403 })
      assert.equal((await api(path, { key: 'fullManager' })).data.registration, 'manual')
      assert.equal((await details()).revision, revision)
    }
  )
  await check(
    'All four maps validate status IDs and replace only selected directions',
    async () => {
      for (const value of [
        {},
        { webhookSecret: 'untrusted' },
        { statusMappings: { Ready: ticket } },
      ])
        await api(path, { key, method, body: { revision, ...value }, status: 400 })
      const missing = await api(path, {
        key,
        method,
        status: 409,
        body: {
          revision,
          ticketStatusMappings: { Done: 'ticket_status_00000000000000000000000000' },
        },
      })
      assert.equal(missing.error.code, 'SYNC_INVALID_MAPPING')
      assert.equal((await details()).revision, revision)
      const saved = (
        await action('map-statuses', '--data', JSON.stringify({ revision, ...maps }), '--yes')
      ).data
      assert.notEqual(saved.revision, revision)
      for (const [field, expected] of Object.entries(maps)) assert.deepEqual(saved[field], expected)
      assert.doesNotMatch(JSON.stringify(saved), /org-secret|webhookSecret/)
      await api(path, { key, method, body: { revision, statusMappings: {} }, status: 409 })
      const writes = await Promise.all(
        ['A', 'B', 'C', 'D'].map((name) =>
          api(path, {
            key,
            method,
            body: { revision: saved.revision, statusMappings: { [name]: post } },
            status: [200, 409],
          })
        )
      )
      assert.equal(writes.filter((result) => result.data?.revision).length, 1)
      const changed = await details()
      assert.equal(Object.keys(changed.statusMappings).length, 1)
      assert.deepEqual(changed.ticketPushStatusMappings, maps.ticketPushStatusMappings)
    }
  )
  await check(
    'Manual registration returns its secret once in a private file. A repeat never rotates it',
    async () => {
      const before = await details()
      const enabled = await action('enable-sync', '--revision', before.revision, '--yes')
      assert.equal(enabled.data.manual, true)
      assert.equal((await stat(enabled.meta.secretFile)).mode & 0o777, 0o600)
      const secret = JSON.parse(await readFile(enabled.meta.secretFile, 'utf8')).secrets[0]
        .webhookSecret
      assert.match(secret, /^[a-f0-9]{64}$/)
      const current = await details()
      assert.equal(current.enabled, true)
      assert.ok(!JSON.stringify([enabled, current]).includes(secret))
      const repeated = await cli(
        ['integrations', 'enable-sync', id, '--revision', current.revision, '--yes'],
        { key, code: 1 }
      )
      assert.equal(repeated.error.serverCode, 'SYNC_ALREADY_ENABLED')
      assert.match(repeated.error.hint, /integrations status-sync/)
      assert.ok(!JSON.stringify(repeated).includes(secret))
      await api(path + '/disable', {
        key,
        method: 'POST',
        body: { revision: before.revision },
        status: 409,
      })
      const [saved] = await sql`select config from integrations where integration_type='shortcut'`
      assert.ok(saved.config.webhookSecret === secret)
      assert.equal(saved.config.organizationId, 'org-secret')
    }
  )
  await check(
    'Disabling inbound sync removes credentials and retains outbound review rules',
    async () => {
      const current = await details()
      const disabled = (await action('disable-sync', '--revision', current.revision, '--yes')).data
      assert.equal(disabled.cleanupRequired, false)
      const after = await details()
      assert.equal(after.enabled, false)
      assert.deepEqual(after.pushStatusMappings, maps.pushStatusMappings)
      const [saved] = await sql`select config from integrations where integration_type='shortcut'`
      assert.ok(!Object.hasOwn(saved.config, 'webhookSecret'))
      const cleared = (
        await action(
          'map-statuses',
          '--revision',
          after.revision,
          '--push-status-mappings',
          '{}',
          '--yes'
        )
      ).data
      assert.deepEqual(cleared.pushStatusMappings, {})
    }
  )
}
