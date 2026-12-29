import assert from 'node:assert/strict'
import { readFile, stat, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { articleBatch } from './scale-inputs.mjs'

export { oplimits, oprolelimits } from './plan-choices.mjs'
export { opreviews } from './reviews.mjs'

export async function opfeedback({ check, cli, api, boardId, authorId, tagId, file, sql }) {
  const write = async (...args) => (await cli([...args, '--yes'])).data
  const one = (await cli(['posts', 'list', '--limit', '1'])).data[0].id
  const planned = (await cli(['statuses', 'list'])).data.find((s) => s.slug === 'planned').id
  await check('Feedback creation validates offline, confirms and retains Markdown', async () => {
    await file('idea.md', 'Support **keyboard** navigation.\n')
    const args = [
      'posts',
      'create',
      '--board',
      boardId,
      '--title',
      'Shortcuts',
      '--file',
      'idea.md',
      '--tags',
      tagId,
    ]
    const preview = await cli([...args, '--dry-run'], { key: null })
    assert.equal(preview.meta.sent, false)
    assert.equal(preview.data.body.content, 'Support **keyboard** navigation. ')
    assert.equal((await cli(args, { code: 3 })).error.code, 'confirmation_required')
    const post = await write(...args)
    assert.ok(post.id.startsWith('post_'))
    assert.equal((await cli(['posts', 'get', post.id])).data.title, 'Shortcuts')
    await write(
      'posts',
      'update',
      post.id,
      '--title',
      'Keyboard shortcuts',
      '--status',
      planned,
      '--notify',
      'false'
    )
    const updated = (await api('posts/' + post.id)).data
    assert.equal(updated.title, 'Keyboard shortcuts')
    assert.equal(updated.statusId, planned)
    assert.ok(JSON.stringify(updated).includes('keyboard'))
    await write('posts', 'update', post.id, '--owner', authorId)
    assert.ok((await cli(['posts', 'activity', post.id])).data.length > 0)
    await write('posts', 'delete', post.id)
    assert.ok((await api('posts/' + post.id)).data.deletedAt)
    assert.ok(!(await cli(['posts', 'list'])).data.some((p) => p.id === post.id))
  })
  await check('Generic writes, raw JSON stdin, cursor pagination and duplicate merge', async () => {
    const p = (
      await cli(['api', 'post', '/posts', '--data', '-', '--yes'], {
        input: JSON.stringify({ title: 'Combine', boardId }),
      })
    ).data
    const q = await write('posts', 'create', '--board', boardId, '--title', 'Duplicate')
    const count = (
      await cli(['api', 'get', '/posts', '--query', '{"limit":1}', '--all', '--fields', 'id,title'])
    ).data.length
    assert.ok(count >= 5)
    await write(
      'posts',
      'bulk-status',
      '--posts',
      p.id + ',' + q.id,
      '--status',
      planned,
      '--notify',
      'false'
    )
    assert.equal((await api('posts/' + p.id)).data.statusId, planned)
    await write('posts', 'merge', q.id, '--into', p.id)
    const merged = await api('posts/' + p.id)
    assert.ok(JSON.stringify(merged).includes(q.id))
  })
  await check('Comments and private notes can be added, read, edited and removed', async () => {
    const comment = await write(
      'comments',
      'create',
      one,
      '--content',
      'Internal response',
      '--is-private',
      'true'
    )
    const updated = await write('comments', 'update', comment.id, '--content', 'Revised response')
    assert.equal(updated.id, comment.id)
    assert.ok(
      JSON.stringify((await cli(['comments', 'get', comment.id])).data).includes('Revised response')
    )
    assert.ok((await cli(['comments', 'list', one])).data.some((c) => c.id === comment.id))
    await write('comments', 'delete', comment.id)
  })
  await check('Votes, proxy voter attribution and reversal', async () => {
    await write('posts', 'vote', one)
    await write('posts', 'vote-for', one, '--voter', authorId)
    const voters = await cli(['posts', 'voters', one])
    assert.ok(JSON.stringify(voters.data).includes(authorId))
    await write('posts', 'unvote-for', one, '--voter', authorId)
  })
  await check('Create, edit, read and remove boards and taxonomy', async () => {
    const rows = [
      ['boards', ['--slug', 'fresh-board']],
      ['tags', ['--color', '#112233']],
      ['statuses', ['--slug', 'in_review', '--category', 'active', '--color', '#112233']],
    ]
    for (const [group, flags] of rows) {
      const item = await write(group, 'create', '--name', 'Temporary ' + group, ...flags)
      assert.ok(item.id)
      const title = 'Renamed ' + group
      await write(group, 'update', item.id, '--name', title)
      assert.equal((await cli([group, 'get', item.id])).data.name, title)
      await write(group, 'delete', item.id)
    }
  })
  await check('Roadmaps and their columns can be managed as one workflow', async () => {
    const roadmap = await write(
      'roadmaps',
      'create',
      '--name',
      'Near future',
      '--slug',
      'near-future'
    )
    await write('roadmaps', 'update', roadmap.id, '--name', 'Future')
    assert.equal((await cli(['roadmaps', 'get', roadmap.id])).data.name, 'Future')
    assert.ok((await cli(['roadmaps', 'list'])).data.some((r) => r.id === roadmap.id))
    await cli(['roadmaps', 'posts', roadmap.id])
    const list = await cli(['roadmaps', 'columns', roadmap.id])
    assert.ok(Array.isArray(list.data))
    await write('roadmaps', 'delete', roadmap.id)
  })
  await check('Read-only scopes cannot mutate feedback or act on private support', async () => {
    for (const args of [
      ['posts', 'create', '--board', boardId, '--title', 'Denied'],
      ['posts', 'delete', one],
      ['comments', 'create', one, '--content', 'Denied'],
      ['api', 'post', '/posts', '--data', JSON.stringify({ boardId, title: 'Denied' })],
    ]) {
      const r = await cli([...args, '--yes'], { key: 'feedback', code: 1 })
      assert.ok(['missing_scope', 'forbidden'].includes(r.error.code))
    }
    await api('posts/' + one)
    await api('conversations', { key: 'feedback', status: 403 })
  })
  await check(
    'Creation permission alone cannot set tags, statuses or override authors',
    async () => {
      await sql`INSERT INTO roles(id,key,name) VALUES(gen_random_uuid(),'post_creation','Post creation')`
      await sql`INSERT INTO role_permissions(id,role_id,permission_id)
    SELECT gen_random_uuid(),r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.key='post_creation' AND p.key IN ('post.create','comment.moderate')`
      await sql`INSERT INTO principal_role_assignments(id,principal_id,role_id)
    SELECT gen_random_uuid(),p.id,r.id FROM principal p CROSS JOIN roles r WHERE p.type='user' AND p.role='admin' AND r.key='post_creation'`
      const base = ['posts', 'create', '--board', boardId, '--title', 'Custom role']
      await write(...base)
      for (const field of [
        ['--tags', tagId],
        ['--status', planned],
      ]) {
        assert.equal((await cli([...base, ...field, '--yes'], { code: 1 })).error.code, 'forbidden')
      }
      await api('posts', {
        status: 403,
        method: 'POST',
        body: { boardId, title: 'Denied', authorPrincipalId: authorId },
      })
      await api('posts/' + one + '/comments', {
        status: 403,
        method: 'POST',
        body: { content: 'Denied', authorPrincipalId: authorId },
      })
    }
  )
}

export async function opdocs({ check, cli, api, authorId, categoryId, file }) {
  const write = async (...args) => (await cli([...args, '--yes'])).data
  await check('Category lifecycle and public or private visibility', async () => {
    const category = await write(
      'categories',
      'create',
      '--name',
      'Administration',
      '--is-public',
      'false'
    )
    await write('categories', 'update', category.id, '--name', 'Administration guide')
    assert.equal((await cli(['categories', 'get', category.id])).data.name, 'Administration guide')
    await api('help-center/categories/' + category.id, { key: 'reader', status: 403 })
    await write('categories', 'delete', category.id)
  })
  await check('From Markdown draft through publish, restricted reads and unpublish', async () => {
    await file('doc.md', '## Step one\n\nInstall the CLI.\n')
    const entry = await write(
      'articles',
      'create',
      '--title',
      'Install the CLI',
      '--category',
      categoryId,
      '--author',
      authorId,
      '--file',
      'doc.md'
    )
    assert.ok(entry.id)
    await api('help-center/articles/' + entry.id, { key: 'reader', status: 403 })
    await write(
      'articles',
      'update',
      entry.id,
      '--title',
      'Install now',
      '--content',
      'Run **install**.'
    )
    await write('articles', 'publish', entry.id)
    const published = await cli(['articles', 'get', entry.id], { key: 'reader' })
    assert.equal(published.data.title, 'Install now')
    assert.ok(JSON.stringify(published.data).includes('install'))
    await write('articles', 'unpublish', entry.id)
    await api('help-center/articles/' + entry.id, { key: 'reader', status: 403 })
    await write('articles', 'delete', entry.id)
  })
  await check(
    'Draft release and manual edits stay separate from idempotent publishing',
    async () => {
      // Piped Markdown is also available when --data carries the other fields.
      const release = (
        await cli(['changelog', 'create', '--title', 'Preview notes', '--file', '-', '--yes'], {
          input: 'Read **the docs**.',
        })
      ).data
      await write(
        'changelog',
        'update',
        release.id,
        '--title',
        'Changed title',
        '--published-at',
        new Date().toISOString(),
        '--notify',
        'false'
      )
      assert.ok(
        (await cli(['changelog', 'list', '--published', 'true'])).data.some(
          (e) => e.id === release.id
        )
      )
      await write('changelog', 'unpublish', release.id)
      await cli(['changelog', 'translations', release.id])
      await write('changelog', 'delete', release.id)
    }
  )
  await check('No read-only Help Center key may edit or publish', async () => {
    const args = [
      'articles',
      'create',
      '--title',
      'Denied',
      '--content',
      'Body',
      '--category',
      categoryId,
      '--author',
      authorId,
      '--yes',
    ]
    const denied = await cli(args, { key: 'reader', code: 1 })
    assert.ok(['missing_scope', 'forbidden'].includes(denied.error.code))
  })
}

export async function opsupport({ check, cli, authorId, file }) {
  const write = async (...args) => (await cli([...args, '--yes'])).data
  await check(
    'Conversation assignment, reply, private notes, read state and close or reopen',
    async () => {
      const conversation = (await cli(['conversations', 'list'])).data[0].id
      await write('conversations', 'assign', conversation, '--to', authorId)
      await write('conversations', 'priority', conversation, '--priority', 'urgent')
      await write('conversations', 'note', conversation, '--content', 'Internal follow-up')
      await file('reply.md', 'Happy to help.')
      await write('conversations', 'reply', conversation, '--file', 'reply.md')
      const visible = await cli([
        'conversations',
        'messages',
        conversation,
        '--include-internal',
        'false',
      ])
      assert.ok(!JSON.stringify(visible.data).includes('Internal follow-up'))
      assert.ok(JSON.stringify(visible.data).includes('Happy to help'))
      const internal = await cli([
        'conversations',
        'messages',
        conversation,
        '--include-internal',
        'true',
      ])
      assert.ok(JSON.stringify(internal.data).includes('Internal follow-up'))
      await write('conversations', 'read', conversation)
      await write('conversations', 'close', conversation)
      assert.equal((await cli(['conversations', 'get', conversation])).data.status, 'closed')
      await write('conversations', 'reopen', conversation)
      await write('conversations', 'assign', conversation, '--unassign')
    }
  )
  await check(
    'Ticket status lookup, team assignment, private notes, reply, resolve and reopen',
    async () => {
      const ticket = (await cli(['tickets', 'list', '--limit', '1'])).data[0].id
      assert.ok((await cli(['tickets', 'statuses'])).data.length)
      await write('tickets', 'assign', ticket, '--to', authorId)
      await write('tickets', 'priority', ticket, '--priority', 'high')
      await write('tickets', 'note', ticket, '--content', 'Internal ticket note')
      await write('tickets', 'reply', ticket, '--content', 'Public ticket reply')
      const visible = await cli(['tickets', 'messages', ticket, '--include-internal', 'false'])
      assert.ok(!JSON.stringify(visible.data).includes('Internal ticket note'))
      assert.ok(JSON.stringify(visible.data).includes('Public ticket reply'))
      const internal = await cli(['tickets', 'messages', ticket, '--include-internal', 'true'])
      assert.ok(JSON.stringify(internal.data).includes('Internal ticket note'))
      await write('tickets', 'resolve', ticket)
      await write('tickets', 'reopen', ticket)
      await write('tickets', 'assign', ticket, '--unassign')
    }
  )
  await check('Support write scopes never follow from ticket read access', async () => {
    const ticket = (await cli(['tickets', 'list', '--limit', '1'], { key: 'chat' })).data[0].id
    for (const verb of ['reply', 'note'])
      await cli(['tickets', verb, ticket, '--content', 'Denied', '--yes'], { key: 'chat', code: 1 })
    const list = await cli(['tickets', 'messages', ticket, '--include-internal', 'true'])
    assert.ok(!JSON.stringify(list.data).includes('Denied'))
  })
  await check('Open a new customer ticket', async () => {
    const created = await write(
      'tickets',
      'create',
      '--title',
      'Support needed',
      '--requester',
      authorId
    )
    assert.equal((await cli(['tickets', 'get', created.id])).data.title, 'Support needed')
  })
}

export async function opstatus({ cli, check }) {
  const write = async (...args) => (await cli([...args, '--yes'])).data
  await check('Manage a monitor, post an incident, change status and resolve', async () => {
    await cli(['status', 'summary'])
    const monitor = await write('monitors', 'create', '--name', 'Workspace API')
    await write('monitors', 'update', monitor.id, '--name', 'Primary API')
    assert.equal((await cli(['monitors', 'get', monitor.id])).data.name, 'Primary API')
    const affected = JSON.stringify([
      { componentId: monitor.id, componentStatus: 'partial_outage' },
    ])
    const incident = await write(
      'incidents',
      'create',
      '--kind',
      'incident',
      '--status',
      'investigating',
      '--title',
      'Investigating delays',
      '--body',
      'We are investigating.',
      '--affected-components',
      affected,
      '--notify',
      'false'
    )
    await write(
      'incidents',
      'update',
      incident.id,
      '--status',
      'monitoring',
      '--body',
      'Monitoring.',
      '--notify',
      'false'
    )
    await write('incidents', 'resolve', incident.id, '--body', 'Resolved.', '--notify', 'false')
    assert.equal((await cli(['incidents', 'get', incident.id])).data.status, 'resolved')
    await write('monitors', 'delete', monitor.id)
  })
  await check('Schedule, pause and remove a maintenance window', async () => {
    const monitor = await write('monitors', 'create', '--name', 'Website')
    const date = new Date(Date.now() + 86400000 * 8).toISOString().slice(0, 10)
    const args = [
      'maintenance',
      'create',
      '--title',
      'Maintenance',
      '--monitors',
      monitor.id,
      '--starts-on',
      date,
      '--start-time',
      '14:00',
      '--duration-minutes',
      '30',
    ]
    assert.equal((await cli([...args, '--dry-run'], { code: 2 })).error.code, 'invalid_usage')
    const window = await write(...args, '--post-on-status-page', 'false')
    await write('maintenance', 'update', window.id, '--paused', 'true')
    await cli(['maintenance', 'get', window.id])
    await write('maintenance', 'delete', window.id)
    await write('monitors', 'delete', monitor.id)
  })
}
export async function opadmin({ cli, check, authorId }) {
  const write = async (...args) => (await cli([...args, '--yes'])).data
  await check('Locate members, customers and companies', async () => {
    assert.equal((await cli(['members', 'get', authorId])).data.id, authorId)
    await cli(['users', 'list'])
    await cli(['companies', 'list'])
  })
  await check('Email settings and AI knowledge', async () => {
    await cli(['email', 'switches'])
    await cli(['email', 'footer'])
    for (const kind of ['snippets', 'documents']) await cli([kind, 'list'])
    const snippet = await write(
      'snippets',
      'create',
      '--title',
      'Reply',
      '--content',
      'A support response'
    )
    await write('snippets', 'update', snippet.id, '--title', 'Reusable reply')
    assert.equal((await cli(['snippets', 'get', snippet.id])).data.title, 'Reusable reply')
    await write('snippets', 'delete', snippet.id)
  })
  await check('Webhook signing secrets go to private files, including on rotation', async () => {
    const url = 'https://endpoint.example.test/events/private-path'
    await cli(['webhooks', 'create', '--url', url, '--events', 'post.created', '--yes'], {
      code: 2,
    })
    const created = await cli(['webhooks', 'create', '--data', '-', '--yes'], {
      input: JSON.stringify({ url, events: ['post.created'] }),
    })
    assert.equal(created.data.url, undefined)
    for (const args of [
      ['webhooks', 'list'],
      ['webhooks', 'get', created.data.id],
      ['api', 'get', '/webhooks/' + created.data.id],
    ]) {
      const safe = await cli(args)
      assert.equal(safe.meta.privateFieldsOmitted, true)
      assert.ok(!JSON.stringify(safe).includes('private-path'))
      assert.ok(JSON.stringify(await cli([...args, '--show-secrets'])).includes('private-path'))
    }
    assert.equal(created.data.secret, undefined)
    assert.equal((await stat(created.meta.secretFile)).mode & 0o777, 0o600)
    const rotated = await cli(['webhooks', 'rotate', created.data.id, '--yes'])
    assert.ok(!rotated.data.secret && rotated.meta.secretFile)
    const before = await readFile(created.meta.secretFile, 'utf8')
    const next = await readFile(rotated.meta.secretFile, 'utf8')
    assert.ok(JSON.parse(before).secrets[0].secret !== JSON.parse(next).secrets[0].secret)
    await write('webhooks', 'delete', created.data.id)
  })
}

export async function opsettings(context) {
  return settingsChecks(context, false)
}
export async function oplocales(context) {
  return settingsChecks(context, false, true)
}
export async function opsupportconfig(context) {
  return settingsChecks(context, true)
}

async function settingsChecks({ check, cli, read, api }, support, localization = false) {
  const policy = support
    ? (
        await cli([
          'sla',
          'create',
          '--name',
          'Standard',
          '--first-response-target-secs',
          '7200',
          '--yes',
        ])
      ).data
    : null
  const changes = support
    ? {
        default_sla: () => ({ policyId: policy.id }),
        auto_close: (v) => ({ enabled: !v.enabled, waitMinutes: v.waitMinutes === 22 ? 20 : 22 }),
        close_spam: (v) => ({ enabled: !v.enabled }),
        routing: (v) => ({ enabled: !v.enabled }),
        email_ack: (v) => ({ enabled: !v.enabled }),
        status: (v) => ({
          audience: 'authenticated',
          pageDescription: 'Service availability',
          emailsDisabled: !v.emailsDisabled,
        }),
      }
    : {
        messenger: (v) => ({ welcomeMessage: v.welcomeMessage + 'Hello' }),
        portal: () => ({ displayName: 'Customer success' }),
        branding: () => ({ themeMode: 'dark' }),
        office_hours: () => ({ timezone: 'Europe/London' }),
        modules: (v) => ({ changelog: !v.changelog, helpCenter: !v.helpCenter }),
        changelog: (v) => ({ emailsDisabled: !v.emailsDisabled }),
        help_center: (v) => ({
          homepageTitle: 'Support',
          headerLinks: [{ label: 'Get in touch', url: '/support' }],
          seo: { ...v.seo, indexable: !v.seo.indexable },
        }),
        languages: (v) => ({ glossary: [...v.glossary, { term: 'Acme', translations: {} }] }),
      }
  const get = async (area) => (await cli(['settings', 'get', area])).data
  const plan = (area, suffix = '') => [
    'settings',
    'plan',
    area,
    '--data',
    '-',
    '--out',
    area + suffix + '.json',
  ]
  const apply = (area, suffix = '') => ['settings', 'apply', area + suffix + '.json', '--yes']
  for (const [area, update] of Object.entries(changes)) {
    if (localization !== ['help_center', 'languages', 'changelog'].includes(area)) continue
    await check('Preview, apply, read back and undo ' + area, async () => {
      const schema = (await cli(['settings', 'describe', area], { key: null })).data
      assert.equal(schema.patch.title, area)
      const initial = await get(area)
      const patch = update(initial.value)
      const input = JSON.stringify(patch)
      const reviewed = (await cli([...plan(area), '--exit-code'], { code: 10, input })).data
      assert.deepEqual(reviewed.patch, patch)
      assert.deepEqual(await read(area + '.json'), reviewed)
      assert.equal(reviewed.revision, initial.revision)
      assert.equal((await get(area)).revision, initial.revision)
      const receipt = (await cli(apply(area))).data.receipt
      assert.equal(receipt.area, area)
      const after = await get(area)
      assert.equal(after.revision, receipt.revision)
      for (const field of Object.keys(patch)) assert.deepEqual(after.value[field], patch[field])
      assert.equal((await cli(apply(area), { code: 1 })).error.code, 'stale_plan')
      assert.ok(receipt.undoable)
      const restored = await cli(['settings', 'undo', receipt.id, '--yes'])
      assert.equal(restored.data.undone, true)
      assert.deepEqual((await get(area)).value, initial.value)
    })
  }
  if (support)
    return check(
      'Area-specific scopes, valid audiences and reviewed policies also apply to previews',
      async () => {
        for (const area of [
          'status',
          'routing',
          'default_sla',
          'close_spam',
          'email_ack',
          'auto_close',
        ]) {
          const schema = (await cli(['settings', 'describe', area], { key: null })).data
          assert.deepEqual(schema.scopes, [
            'write:settings',
            area === 'status' ? 'write:feedback' : 'write:chat',
          ])
          const denied = await cli(plan(area, '-denied'), {
            key: 'settingsOnly',
            code: 1,
            input: JSON.stringify(changes[area]({})),
          })
          assert.ok(['missing_scope', 'forbidden'].includes(denied.error.code))
        }
        await api('settings/status?dry_run=true', {
          method: 'PATCH',
          body: { enabled: true },
          status: 400,
        })
        await api('settings/status?dry_run=true', {
          method: 'PATCH',
          body: { allowedSegmentIds: ['segment_01h455vb4pex5vsknk084sn02q'] },
          status: 400,
        })
      }
    )
  if (!localization) return
  await check('Read-only scope and a missing changelog grant block settings previews', async () => {
    for (const key of ['settings', 'settingsOnly']) {
      await cli(plan('help_center', '-denied'), {
        key,
        code: 1,
        input: '{"homepageTitle":"Unauthorized"}',
      })
      const denied = await cli(plan('changelog', '-denied'), {
        key,
        code: 1,
        input: '{"autoSubscribe":false}',
      })
      assert.ok(['missing_scope', 'forbidden'].includes(denied.error.code))
    }
    const attempt = await cli(
      ['api', 'patch', '/settings/messenger', '--data', '{"enabled":true}', '--yes'],
      { code: 2 }
    )
    assert.equal(attempt.error.code, 'invalid_usage')
  })
}

export async function opactivation({ check, cli, sql }) {
  const get = async (area) => (await cli(['settings', 'get', area])).data
  const plan = (area, suffix = '') => [
    'settings',
    'plan',
    area,
    '--data',
    '-',
    '--out',
    area + suffix + '.json',
  ]
  const apply = (area, suffix = '') => ['settings', 'apply', area + suffix + '.json', '--yes']
  await check(
    'Module reviews disclose page and support activation, and expire if dependent settings change',
    async () => {
      const input = JSON.stringify({ supportInbox: true, helpCenter: true, statusPage: true })
      await sql`UPDATE settings SET widget_config = '{"enabled":false}', portal_config='{"support":{"enabled":false}}',feature_flags='{"supportInbox":false,"helpCenter":false,"statusPage":false}'`
      const first = (await cli(plan('modules', '-switch'), { input })).data
      assert.deepEqual(
        Object.fromEntries(first.changes.map((c) => [c.path.join('.'), c.effects])),
        {
          supportInbox: ['widget', 'messengerTab', 'messengerEnabled', 'portalSupport'],
          helpCenter: ['helpTab'],
          statusPage: ['statusEnabled'],
        }
      )
      await sql`UPDATE settings SET portal_config='{"support":{"enabled":true}}'`
      assert.equal((await cli(apply('modules', '-switch'), { code: 1 })).error.code, 'stale_plan')
      await cli(plan('modules', '-checked'), { input })
      const result = await cli(apply('modules', '-checked'))
      assert.equal((await get('messenger')).value.enabled, true)
      assert.equal((await get('modules')).value.statusPage, true)
      await cli(['settings', 'undo', result.data.receipt.id, '--yes'])
      assert.equal((await get('messenger')).value.enabled, false)
    }
  )
  await check(
    'Messenger previews bind widget and support activation across concurrent edits',
    async () => {
      const input = '{"enabled":true}'
      await sql`UPDATE settings SET widget_config = '{"enabled":false}', feature_flags='{"supportInbox":false}'`
      const first = (await cli(plan('messenger', '-switch'), { input })).data
      assert.deepEqual(first.changes[0].effects, [
        'messengerTab',
        'widget',
        'supportInbox',
        'messengerEnabled',
        'portalSupport',
      ])
      await sql`UPDATE settings SET feature_flags='{"supportInbox":true}'`
      assert.equal((await get('messenger')).value.enabled, false)
      assert.equal((await cli(apply('messenger', '-switch'), { code: 1 })).error.code, 'stale_plan')
      const again = (await cli(plan('messenger', '-new'), { input })).data
      assert.deepEqual(again.changes[0].effects, ['messengerTab', 'widget'])
      const result = await cli(apply('messenger', '-new'))
      assert.equal((await get('messenger')).value.enabled, true)
      await cli(['settings', 'undo', result.data.receipt.id, '--yes'])
      assert.equal((await get('messenger')).value.enabled, false)
    }
  )
}

export async function opaccess({ check, cli, api, authorId, accessMember }) {
  const run = async (...args) => (await cli(args, { key: 'access' })).data
  const write = async (...args) => run(...args, '--yes')
  await check(
    'The current key can check its own permissions without seeing workspace data',
    async () => {
      const permissions = await run('access', 'permissions')
      assert.ok(permissions.length > 50)
      for (const name of ['role.manage', 'team.manage', 'member.manage']) {
        assert.equal((await run('access', 'check', name)).allowed, true)
      }
      for (const name of ['post.create', 'billing.manage']) {
        const denied = await cli(['access', 'check', name], { key: 'access', code: 3 })
        assert.equal(denied.data.allowed, false)
        assert.equal(denied.error.code, 'access_denied')
      }
      const status = await cli(['access', 'check', 'role.manage'], { code: 3 })
      assert.equal(status.data.scope, 'write:access')
      assert.equal(status.data.permissionHeld, true)
      assert.equal(status.data.scopeHeld, false)
      assert.equal((await run('access', 'explain', 'roles', 'create')).status, 'eligible')
      const deniedBilling = await cli(['access', 'explain', 'billing', 'upgrade'], {
        key: 'access',
        code: 3,
      })
      assert.equal(deniedBilling.data.scope, 'write:billing')
      assert.equal(deniedBilling.data.scopes[0].held, false)
      await cli(['access', 'explain', 'unknown', 'missing'], { code: 2 })
      await cli(['access', 'check', 'missing.permission'], { key: 'access', code: 2 })
    }
  )
  await check(
    'Legacy, feedback, workspace and read-only access keys cannot change members or create roles',
    async () => {
      for (const key of ['admin', 'contributor', 'automation', 'accessRead']) {
        const denial = await cli(['members', 'update', accessMember, '--role', 'admin', '--yes'], {
          code: 1,
          key,
        })
        assert.equal(denial.error.code, 'missing_scope')
        assert.match(denial.error.message, /write:access/)
        await api('members/' + accessMember, {
          method: 'PATCH',
          body: { role: 'admin' },
          status: 403,
          key,
        })
        await api('principals/' + accessMember, { method: 'DELETE', status: 403, key })
        await api('roles', { method: 'POST', body: { name: 'Denied' }, status: 403, key })
        await api('teams', { method: 'POST', body: { name: 'Denied' }, status: 403, key })
      }
      const member = await api('principals/' + accessMember)
      assert.equal(member.data.role, 'member')
      await api('roles', { status: 403 })
      await api('teams', { status: 403, key: 'automation' })
      assert.ok((await cli(['roles', 'list'], { key: 'accessRead' })).data.length)
    }
  )
  await check(
    'Create, edit, duplicate and delete a custom role, including holder reassignment',
    async () => {
      const role = await write(
        'roles',
        'create',
        '--name',
        'Triage',
        '--permissions',
        'post.create,post.view_private'
      )
      const found = await run('roles', 'get', role.id)
      assert.ok(found.permissionKeys.includes('post.create'))
      const duplicate = await write(
        'roles',
        'create',
        '--name',
        'Second team',
        '--duplicate-from',
        role.id
      )
      assert.deepEqual(duplicate.permissionKeys.sort(), found.permissionKeys.sort())
      await write(
        'roles',
        'update',
        role.id,
        '--name',
        'Triage only',
        '--permissions',
        'post.view_private'
      )
      const member = await write(
        'members',
        'update',
        accessMember,
        '--role',
        'member',
        '--role-id',
        role.id
      )
      assert.equal(member.id, accessMember)
      await api('roles/' + role.id, {
        key: 'access',
        method: 'DELETE',
        body: {},
        status: [400, 409],
      })
      const deleted = await write('roles', 'delete', role.id, '--reassign-to', duplicate.id)
      assert.equal(deleted.reassignedCount, 1)
      await write('members', 'update', accessMember, '--role', 'member')
      await write('roles', 'delete', duplicate.id)
      const system = (await run('roles', 'list')).find((row) => row.isSystem)
      await api('roles/' + system.id, {
        key: 'access',
        method: 'PATCH',
        body: { name: 'Rename' },
        status: [400, 403],
      })
    }
  )
  await check(
    'Team creation, update and membership replacement, including private roster access',
    async () => {
      const team = await write(
        'teams',
        'create',
        '--name',
        'Product support',
        '--assignment-method',
        'manual'
      )
      assert.ok((await run('teams', 'list')).some((item) => item.id === team.id))
      await write('teams', 'update', team.id, '--description', 'Product team')
      await write('teams', 'set-members', team.id, '--members', authorId + ',' + accessMember)
      assert.equal((await run('teams', 'members', team.id)).length, 2)
      const detail = await run('teams', 'get', team.id)
      assert.equal(detail.memberCount, 2)
      assert.equal(detail.description, 'Product team')
      await write('teams', 'set-members', team.id, '--members', '[]')
      assert.equal((await run('teams', 'members', team.id)).length, 0)
      await write('teams', 'delete', team.id)
      const pinned = await write('teams', 'create', '--name', 'Default team')
      await write('teams', 'default', pinned.id)
      assert.ok((await run('teams', 'get', pinned.id)).isDefault)
      await api('teams/' + pinned.id, { key: 'access', method: 'DELETE', status: [400, 403, 409] })
    }
  )
  await check('Even a privileged key cannot remove or edit its own creator', async () => {
    await api('principals/' + authorId, {
      key: 'access',
      method: 'PATCH',
      body: { role: 'member' },
      status: 403,
    })
    await api('principals/' + authorId, { key: 'access', method: 'DELETE', status: 403 })
    await write('members', 'delete', accessMember)
    await api('principals/' + accessMember, { status: 404 })
  })
}

export async function opinvitations({ check, cli, api, sql }) {
  const execute = async (...args) => cli([...args, '--yes'], { key: 'access' })
  await check('Only permitted teammates can issue, resend or cancel team invitations', async () => {
    const email = 'invitee@example.test'
    for (const key of ['admin', 'accessRead', 'automation', 'contributor']) {
      await api('invitations', { key, method: 'POST', body: { email }, status: 403 })
    }
    const issued = await execute('invitations', 'create', '--email', email, '--role', 'member')
    const id = issued.data.invitationId
    assert.ok(id.startsWith('invite_'))
    const list = await cli(['invitations', 'list'], { key: 'accessRead' })
    assert.ok(list.data.some((row) => row.id === id && row.email === email))
    assert.ok(!JSON.stringify(list).includes('magicLinkTokens'))
    const next = await execute('invitations', 'resend', id)
    for (const result of [issued, next]) {
      assert.equal(result.data.emailSent, false)
      assert.ok(!JSON.stringify(result).includes('complete-signup'))
      assert.equal(result.data.inviteLink, undefined)
      assert.equal((await stat(result.meta.secretFile)).mode & 0o777, 0o600)
      const secrets = JSON.parse(await readFile(result.meta.secretFile, 'utf8')).secrets
      assert.equal(typeof secrets[0].inviteLink, 'string')
    }
    const [before] =
      await sql`select cardinality(magic_link_tokens) as count from invitation where kind='team' and email=${email}`
    const live = async () =>
      (
        await sql`select count(*)::int as live from verification where identifier in (select 'magic-link:'||unnest(magic_link_tokens) from invitation where kind='team' and email=${email})`
      )[0].live
    assert.equal(await live(), 2)
    assert.equal(before.count, 2)
    await execute('invitations', 'cancel', id)
    assert.ok(
      !(await cli(['invitations', 'list'], { key: 'access' })).data.some((row) => row.id === id)
    )
    await api('invitations/' + id + '/resend', { method: 'POST', key: 'access', status: 404 })
    assert.equal(await live(), 0)
  })
}

export async function opkeys({ check, cli, api }) {
  const run = async (...args) => cli(args, { key: 'billingDelegate' })
  const execute = (...args) => run(...args, '--yes')
  const secret = async (result) => {
    assert.equal(result.data.secret, undefined)
    assert.equal((await stat(result.meta.secretFile)).mode & 0o777, 0o600)
    const { secrets } = JSON.parse(await readFile(result.meta.secretFile, 'utf8'))
    const value = secrets[0].secret
    assert.ok(
      typeof value === 'string' &&
        value.startsWith('qb_') &&
        !JSON.stringify(result).includes(value)
    )
    return value
  }
  await check(
    'Scoped workspace keys cannot delegate broader access and never print secrets by default',
    async () => {
      const roles = (await run('keys', 'roles')).data
      const roleId = roles.find((row) => row.key === 'owner' && row.grantable).id
      const args = ['keys', 'create', '--name', 'Reader', '--role-id', roleId, '--scopes']
      const withoutBilling = async (args, code = 0) => cli(args, { key: 'accessDelegate', code })
      const withoutRoles = (await withoutBilling(['keys', 'roles'])).data
      assert.equal(withoutRoles.find((row) => row.id === roleId).grantable, false)
      const refused = await withoutBilling([...args, 'read:feedback', '--yes'], 1)
      assert.equal(refused.error.code, 'forbidden')
      for (const scopes of ['write:feedback', 'read:chat']) {
        const refusal = await cli([...args, scopes, '--yes'], { key: 'billingDelegate', code: 1 })
        assert.equal(refusal.error.code, 'forbidden')
      }
      await api('keys', {
        key: 'access',
        method: 'POST',
        status: 400,
        body: { name: 'Billing', roleId, scopes: ['write:billing'] },
      })
      const created = await execute(...args, 'read:feedback')
      const id = created.data.id
      const original = await secret(created)
      const withoutList = (await withoutBilling(['keys', 'list'])).data
      assert.equal(withoutList.find((row) => row.id === id).manageable, false)
      for (const op of [
        ['rotate', id],
        ['rename', id, '--name', 'Denied'],
      ]) {
        const denied = await withoutBilling(['keys', ...op, '--yes'], 1)
        assert.equal(denied.error.code, 'forbidden')
      }
      const asKey = (token, args, code = 0) =>
        cli(args, {
          key: null,
          code,
          env: { QUACKBACK_API_KEY: token, QUACKBACK_URL: created.meta.origin },
        })
      await asKey(original, ['boards', 'list'])
      await asKey(original, ['keys', 'list'], 1)
      await asKey(original, ['billing', 'status'], 1)
      const listed = (await run('keys', 'list')).data
      assert.ok(listed.some((row) => row.id === id && row.manageable))
      assert.ok(!JSON.stringify(listed).includes(original))
      assert.ok(listed.every((row) => !row.keyHash && !row.secret && !row.plainTextKey))
      await execute('keys', 'rename', id, '--name', 'Renamed')
      assert.equal((await run('keys', 'get', id)).data.name, 'Renamed')
      const denied = await cli(['keys', 'rotate', id, '--yes'], { key: 'access', code: 1 })
      assert.equal(denied.error.code, 'forbidden')
      const rotated = await secret(await execute('keys', 'rotate', id))
      assert.notEqual(rotated, original)
      await asKey(original, ['boards', 'list'], 4)
      await asKey(rotated, ['boards', 'list'])
      await execute('keys', 'role', id, '--role-id', roles.find((r) => r.key === 'contributor').id)
      await execute('keys', 'revoke', id)
      await asKey(rotated, ['boards', 'list'], 4)
      assert.ok(!(await run('keys', 'list')).data.some((row) => row.id === id))

      const temporary = await execute(...args, 'read:feedback')
      const token = await secret(temporary)
      const revoke = ['api', 'delete', '/me/key']
      assert.equal((await asKey(token, revoke, 3)).error.code, 'confirmation_required')
      const result = await asKey(token, [...revoke, '--yes'])
      assert.deepEqual(result.data, { id: temporary.data.id, revoked: true })
      await asKey(token, ['boards', 'list'], 4)
    }
  )
}

export async function opaudit({ check, cli, api, sql }) {
  await check('Audit history requires a personal grant and is read-only', async () => {
    for (const key of ['admin', 'contributor', 'automation'])
      await api('audit', { key, status: 403 })
    await api('audit?other=1', { key: 'accessRead', status: 400 })
    await api('audit?from=2026-12-01T00:00:00Z&to=2026-01-01T00:00:00Z', {
      key: 'accessRead',
      status: 400,
    })
    for (const name of ['One', 'Two', 'Three', 'Four']) {
      await cli(['teams', 'create', '--name', name, '--yes'], { key: 'access' })
    }
    const result = await cli(['audit', 'list', '--event-type', 'api.write'], { key: 'accessRead' })
    const writes = result.data
    assert.equal(writes.length, 4)
    assert.ok(writes.every((row) => row.eventType === 'api.write'))
    assert.ok(!JSON.stringify(writes).includes('qb_'))
  })
  await check('Audit filters and cursor match, even for simultaneous writes', async () => {
    await sql`update audit_log set occurred_at='2026-01-02T00:00:00.123458Z'
      where event_type='api.write'`
    const argv = ['audit', 'list', '--limit', '1', '--all', '--event-type', 'api.write']
    const page = async () => (await cli(argv, { key: 'accessRead' })).data
    const events = await page()
    assert.equal(events.length, 4)
    const ids = events.map((event) => event.id)
    assert.equal(new Set(ids).size, 4)
    assert.deepEqual(ids, [...ids].sort().reverse())
    await api('audit?eventType=role.created&cursor=' + ids[0], { key: 'accessRead', status: 400 })
    await sql`update audit_log set occurred_at='2026-01-02T00:00:00.123459Z'
        where id=(select min(id::text)::uuid from audit_log where event_type='api.write')`
    const precise = await page()
    assert.equal(precise.length, 4)
    assert.deepEqual(
      precise.map((row) => row.id),
      [ids[3], ...ids.slice(0, 3)]
    )
    const empty = await cli(
      ['audit', 'list', '--from', '2026-01-02T00:00:01Z', '--event-type', 'api.write'],
      { key: 'access' }
    )
    assert.equal(empty.data.length, 0)
  })
}

export async function opgrants({ check, cli, api, sql, accessMember }) {
  const admin = { key: 'fullGranter' }
  const exec = async (...args) => (await cli([...args, '--yes'], admin)).data
  const mutate = (path, key, body, method = 'POST', status = 403) =>
    api(path, { method, key, status, body })
  const memberPath = 'members/' + accessMember
  const promote = ['members', 'update', accessMember, '--role', 'admin']
  await check(
    'A grant to manage people alone cannot delegate billing through a role or promotion',
    async () => {
      const custom = await exec(
        'roles',
        'create',
        '--name',
        'Finance',
        '--permissions',
        'billing.manage'
      )
      for (const key of ['access', 'reporter']) {
        const resp = await cli([...promote, '--yes'], { key, code: 1 })
        assert.equal(resp.error.code, 'forbidden')
        await mutate(memberPath, key, { role: 'member', roleId: custom.id }, 'PATCH')
        await mutate('roles', key, { name: 'Above grant', permissionKeys: ['billing.manage'] })
        await mutate('invitations', key, { email: 'admin@example.test', role: 'admin' })
        await mutate('invitations', key, {
          email: 'finance@example.test',
          roleId: custom.id,
          role: 'member',
        })
      }
      const copy = await cli(
        ['roles', 'create', '--name', 'Restricted', '--duplicate-from', custom.id, '--yes'],
        { key: 'access' }
      )
      assert.deepEqual(copy.data.droppedKeys, ['billing.manage'])
      assert.ok(!copy.data.permissionKeys.includes('billing.manage'))
      const elevated = await exec(...promote)
      assert.equal(elevated.role, 'admin')
      await exec('members', 'update', accessMember, '--role', 'member')
    }
  )
  await check(
    'Service accounts cannot be reassigned or removed through the human roster',
    async () => {
      const keys = (await cli(['keys', 'list'], admin)).data
      const service = keys.find((key) => key.kind === 'workspace').principalId
      assert.ok(service.startsWith('principal_'))
      for (const path of ['members/', 'principals/']) {
        await mutate(path + service, 'fullGranter', { role: 'member' }, 'PATCH', 404)
        await api(path + service, { method: 'DELETE', key: 'fullGranter', status: 404 })
      }
      await cli(['boards', 'list'], { key: 'automation' })
    }
  )
  await check(
    'Loss of individual grants takes effect for existing personal keys and default presets',
    async () => {
      const invite = await exec(
        'invitations',
        'create',
        '--email',
        'pending@example.test',
        '--role',
        'admin'
      )
      await sql`insert into roles(id,key,name) values(gen_random_uuid(),'access_test','Delegated manager')`
      await sql`insert into role_permissions(id,role_id,permission_id)
      select gen_random_uuid(),r.id,p.id from roles r cross join permissions p
      where r.key='access_test' and p.key in ('member.manage','member.view','api_key.manage','role.manage')`
      await sql`insert into principal_role_assignments(id,principal_id,role_id)
      select gen_random_uuid(),p.id,r.id from principal p cross join roles r where p.type='user' and p.role='admin' and r.key='access_test'`
      const result = await cli(['access', 'check', 'billing.manage'], { ...admin, code: 3 })
      assert.equal(result.data.allowed, false)
      assert.equal((await cli(['access', 'check', 'member.manage'], admin)).data.allowed, true)
      for (const role of ['member', 'admin']) {
        await mutate(memberPath, 'fullGranter', { role }, 'PATCH')
        await mutate('invitations', 'fullGranter', { email: 'new@example.test', role })
      }
      await mutate('invitations/' + invite.invitationId + '/resend', 'fullGranter')
      await mutate('roles', 'fullGranter', {
        name: 'Unheld permission',
        permissionKeys: ['post.create'],
      })
      const supported = await exec(
        'roles',
        'create',
        '--name',
        'Member directory',
        '--permissions',
        'member.view'
      )
      assert.equal(
        (
          await exec(
            'members',
            'update',
            accessMember,
            '--role',
            'member',
            '--role-id',
            supported.id
          )
        ).id,
        accessMember
      )
      await sql`delete from role_permissions where role_id=(select id from roles where key='access_test')`
      await api('roles', { ...admin, status: 403 })
      await mutate(memberPath, 'fullGranter', { role: 'admin' }, 'PATCH')
      await api('invitations/' + invite.invitationId, { ...admin, method: 'DELETE', status: 403 })
    }
  )
}

export async function optriage({ check, cli, api, boardId }) {
  const run = async (...args) => (await cli(args)).data
  const write = (...args) => run(...args, '--yes')
  const create = (title) => write('posts', 'create', '--board', boardId, '--title', title)
  await check(
    'Restore, move, set and clear ETA, lock threads and separate merged posts',
    async () => {
      const post = await create('Restorable')
      await write('posts', 'delete', post.id)
      assert.ok((await write('posts', 'restore', post.id)).restored)
      assert.equal((await run('posts', 'get', post.id)).deletedAt, null)
      const board = await write('boards', 'create', '--name', 'Triage', '--slug', 'triage')
      assert.equal((await write('posts', 'move', post.id, '--board', board.id)).boardId, board.id)
      const eta = '2030-01'
      await cli(['posts', 'eta', post.id, '--eta', '2030-13', '--dry-run'], { key: null, code: 2 })
      assert.equal((await write('posts', 'eta', post.id, '--eta', eta)).eta, eta)
      assert.equal((await write('posts', 'eta', post.id, '--eta', 'null')).eta, null)
      for (const locked of [true, false]) {
        assert.equal(
          (await write('posts', 'comments-lock', post.id, '--locked', String(locked)))
            .isCommentsLocked,
          locked
        )
      }
      const duplicate = await create('Repeated')
      await write('posts', 'merge', duplicate.id, '--into', post.id)
      const split = await write('posts', 'unmerge', duplicate.id)
      assert.equal(split.canonicalPostId, post.id)
      assert.equal(split.id, duplicate.id)
      assert.ok(!JSON.stringify(await run('posts', 'get', post.id)).includes(duplicate.id))
      await api('posts/' + post.id + '/eta', {
        method: 'PUT',
        key: 'feedback',
        body: { eta },
        status: 403,
      })
    }
  )
  await check('Pin, unpin, react, remove a reaction and restore the comment', async () => {
    const post = await create('Replies')
    const comment = await write('comments', 'create', post.id, '--content', 'Published answer')
    assert.equal((await write('comments', 'pin', comment.id)).postId, post.id)
    assert.ok(JSON.stringify(await run('posts', 'get', post.id)).includes(comment.id))
    assert.equal((await write('comments', 'unpin', post.id)).postId, post.id)
    const react = (action) =>
      write('comments', 'react', comment.id, '--action', action, '--emoji', '👍')
    const result = await react('add')
    assert.ok(result.added && result.reactions[0].hasReacted)
    assert.ok(!(await react('remove')).added)
    await api('comments/' + comment.id + '/reactions', {
      key: 'feedback',
      method: 'POST',
      status: 403,
      body: { action: 'add', emoji: '👍' },
    })
    await write('comments', 'delete', comment.id)
    assert.ok((await write('comments', 'restore', comment.id)).restored)
    assert.equal((await run('comments', 'get', comment.id)).deletedAt, null)
  })
  await check('Reorder roadmaps using the full set and inspect widget status', async () => {
    for (const slug of ['now', 'next'])
      await write('roadmaps', 'create', '--name', slug, '--slug', slug)
    const ids = (await run('roadmaps', 'list')).map((r) => r.id).reverse()
    await api('roadmaps/order', { method: 'PUT', body: { roadmapIds: ids.slice(1) }, status: 400 })
    await write('roadmaps', 'reorder', '--roadmaps', ids.join(','))
    assert.deepEqual(
      (await run('roadmaps', 'list')).map((r) => r.id),
      ids
    )
    const status = await run('widget', 'install-status')
    assert.equal(status.connected, false)
    assert.ok(typeof status.currentSdkVersion === 'string')
    await api('widget/install', { key: 'chat', status: 403 })
  })
}

export async function opvisibility({ check, cli, api, boardId, authorId }) {
  const author = async (...args) => (await cli([...args, '--yes'])).data
  const viewer = { key: 'contributor' }
  await check(
    'Internal notes and replies stay hidden without comment.view_private, including through direct ID access',
    async () => {
      const post = await author(
        'posts',
        'create',
        '--board',
        boardId,
        '--title',
        'Internal investigation'
      )
      const create = (...args) => author('comments', 'create', post.id, '--content', ...args)
      const reply = await create('Visible update')
      const note = await create('Internal context', '--is-private', 'true')
      const child = (
        await api('posts/' + post.id + '/comments', {
          method: 'POST',
          status: 201,
          body: { parentId: note.id, content: 'Private follow-up' },
        })
      ).data
      assert.equal(child.isPrivate, true)
      assert.equal(
        (await cli(['access', 'check', 'comment.view_private'], { ...viewer, code: 3 })).data
          .allowed,
        false
      )
      const publicList = await cli(['comments', 'list', post.id], viewer)
      assert.equal(publicList.data.length, 1)
      assert.equal(publicList.data[0].id, reply.id)
      const teamList = await cli(['comments', 'list', post.id])
      assert.ok(JSON.stringify(teamList.data).includes(child.id))
      for (const id of [note.id, child.id]) {
        assert.ok(!JSON.stringify(publicList).includes(id))
        await api('comments/' + id, { ...viewer, status: 404 })
        await api('comments/' + id + '/reactions', {
          ...viewer,
          method: 'POST',
          status: 404,
          body: { emoji: '👍', action: 'add' },
        })
      }
      await api('posts/' + post.id + '/comments', {
        ...viewer,
        method: 'POST',
        status: 404,
        body: { parentId: note.id, content: 'Probe' },
      })
      await api('posts/' + post.id + '/comments', {
        ...viewer,
        method: 'POST',
        status: 403,
        body: { isPrivate: true, content: 'Private' },
      })
      const createdAt = '2001-01-01T00:00:00Z'
      await api('posts', {
        ...viewer,
        method: 'POST',
        status: 403,
        body: { boardId, title: 'Retroactive', createdAt },
      })
      await api('posts/' + post.id + '/comments', {
        ...viewer,
        method: 'POST',
        status: 403,
        body: { content: 'Retroactive', createdAt },
      })
      await api('posts/' + post.id + '/vote/proxy', {
        ...viewer,
        method: 'POST',
        status: 403,
        body: { voterPrincipalId: authorId, createdAt },
      })
      await author('comments', 'delete', note.id)
      await api('comments/' + note.id + '/restore', { ...viewer, method: 'POST', status: 404 })
      assert.equal((await cli(['comments', 'get', reply.id], viewer)).data.id, reply.id)
    }
  )
}

export async function opbridges({ check, cli, api, boardId }) {
  const run = async (...args) => (await cli(args, { key: 'dual' })).data
  const write = (...args) => run(...args, '--yes')
  const conv = (await run('conversations', 'list'))[0].id
  await check(
    'Create and apply a conversation label, rename it, archive, restore and purge',
    async () => {
      const label = await write('labels', 'create', '--name', 'Awaiting', '--color', '#259659')
      assert.ok(label.id.startsWith('conversation_tag_'))
      await write('labels', 'update', label.id, '--name', 'Awaiting customer')
      assert.ok((await run('labels', 'list')).some((row) => row.id === label.id))
      await write('conversations', 'add-tag', conv, '--tag', label.id)
      const usage = (await run('labels', 'usage')).find((row) => row.id === label.id)
      assert.equal(usage.count, 1)
      await write('conversations', 'remove-tag', conv, '--tag', label.id)
      await write('labels', 'archive', label.id)
      assert.ok(!(await run('labels', 'list')).some((row) => row.id === label.id))
      await write('labels', 'restore', label.id)
      assert.ok((await run('labels', 'list')).some((row) => row.id === label.id))
      await write('labels', 'archive', label.id)
      await write('labels', 'purge', label.id)
      await api('conversation-tags', {
        key: 'chat',
        method: 'POST',
        body: { name: 'Denied' },
        status: 403,
      })
    }
  )
  await check(
    'Snooze and recover a thread from spam, then suggest a private post once closed',
    async () => {
      await write('conversations', 'snooze', conv, '--until', 'null')
      await write('conversations', 'reopen', conv)
      await write('conversations', 'end', conv, '--reason', 'spam')
      await write('conversations', 'restore', conv)
      const url = 'conversations/' + conv + '/suggest-post'
      const title = 'Team eyes only'
      await api(url, { method: 'POST', status: 400, body: { boardId, title } })
      await write('conversations', 'close', conv)
      const result = await write(
        'conversations',
        'suggest-post',
        conv,
        '--board',
        boardId,
        '--title',
        title
      )
      assert.ok(result.messageId)
      assert.ok(
        JSON.stringify(
          await run('conversations', 'messages', conv, '--include-internal', 'true')
        ).includes(title)
      )
      assert.ok(
        !JSON.stringify(
          await run('conversations', 'messages', conv, '--include-internal', 'false')
        ).includes(title)
      )
      await write('conversations', 'reopen', conv)
    }
  )
  await check(
    'Converting private support to public feedback requires both grants and an explicit summary',
    async () => {
      const path = 'conversations/' + conv + '/posts'
      const title = 'Compact tables'
      const secret = 'Confidential follow-up'
      await write('conversations', 'note', conv, '--content', secret)
      for (const key of ['chatWriter', 'feedbackWriter', 'automation', 'chat', 'feedback']) {
        await api(path, { key, method: 'POST', body: { boardId, title }, status: 403 })
      }
      await api(path, {
        method: 'POST',
        body: { boardId, title, sourceMessageContent: secret },
        status: 400,
      })
      assert.deepEqual(await run('conversations', 'post-files', conv), [])
      assert.deepEqual(await run('conversations', 'posts', conv), [])
      const created = await write(
        'conversations',
        'create-post',
        conv,
        '--board',
        boardId,
        '--title',
        title,
        '--content',
        'Increase the density of the table.'
      )
      assert.ok(created.created)
      const post = await run('posts', 'get', created.postId)
      assert.ok(!JSON.stringify(post).includes(secret))
      assert.ok(!JSON.stringify(post).includes('Team eyes only'))
      assert.equal(post.title, title)
      assert.ok(
        (await run('posts', 'conversations', created.postId)).some(
          (row) => row.conversationId === conv
        )
      )
      assert.ok((await run('conversations', 'posts', conv)).some((row) => row.postId === post.id))
      await write('conversations', 'share-post', conv, '--post-id', post.id)
      const existing = await write('posts', 'create', '--board', boardId, '--title', 'Table gaps')
      const tracked = await write('conversations', 'track', conv, '--post-id', existing.id)
      assert.equal(tracked.created, false)
      assert.equal(tracked.postId, existing.id)
    }
  )
  await check(
    'Attach a customer ticket to a tracker, read each side and unlink, then link a back-office task',
    async () => {
      const customer = (await run('tickets', 'list'))[0].id
      const tracker = await write('tickets', 'create', '--title', 'Outage', '--type', 'tracker')
      await write('tickets', 'link', customer, '--tracker', tracker.id)
      assert.equal((await run('tickets', 'links', customer)).trackerTicketId, tracker.id)
      assert.deepEqual((await run('tickets', 'links', tracker.id)).linkedTicketIds, [customer])
      await write('tickets', 'unlink', customer, '--tracker', tracker.id)
      assert.deepEqual((await run('tickets', 'links', tracker.id)).linkedTicketIds, [])
      const todo = await write(
        'tickets',
        'create',
        '--title',
        'Investigate',
        '--type',
        'back_office'
      )
      assert.equal(
        (await write('tickets', 'link-conversation', todo.id, '--conversation-id', conv))
          .conversationId,
        conv
      )
      await api('tickets/' + customer + '/links', {
        key: 'chat',
        status: 403,
        method: 'POST',
        body: { trackerTicketId: tracker.id },
      })
    }
  )
}

export async function opautomation({ cli, api, check, sql }) {
  const run = async (...args) => (await cli(args)).data
  const write = (...args) => run(...args, '--yes')
  await check(
    'Ticket type forms validate, archive and restore without losing field order',
    async () => {
      const form = [
        {
          type: 'select',
          key: 'region',
          label: 'Region',
          options: ['East', 'West'],
          visibleToCustomer: true,
          required: true,
          order: 0,
        },
      ]
      const type = await write(
        'ticket-types',
        'create',
        '--name',
        'Escalation',
        '--category',
        'back_office',
        '--form',
        JSON.stringify(form)
      )
      assert.deepEqual((await run('ticket-types', 'get', type.id)).fields, form)
      const renamed = await write('ticket-types', 'update', type.id, '--name', 'Second line')
      assert.equal(renamed.name, 'Second line')
      assert.ok((await run('ticket-types', 'list')).some((row) => row.id === type.id))
      await api('ticket-types/' + type.id, {
        method: 'PATCH',
        body: { fields: [...form, ...form] },
        status: 400,
      })
      await write('ticket-types', 'archive', type.id)
      assert.ok(!(await run('ticket-types', 'list')).some((row) => row.id === type.id))
      await api('ticket-types/' + type.id, { status: 404 })
      const archived = (await run('ticket-types', 'usage')).find((row) => row.id === type.id)
      assert.equal(archived.archived, true)
      assert.equal(archived.ticketCount, 0)
      assert.equal((await write('ticket-types', 'restore', type.id)).archived, false)
      await api('ticket-types', {
        key: 'chat',
        method: 'POST',
        body: { category: 'customer', name: 'Denied' },
        status: 403,
      })
    }
  )
  await check(
    'Ticket statuses, display order, default protection and public-facing stages',
    async () => {
      const status = await write(
        'ticket-statuses',
        'create',
        '--name',
        'Reproducing',
        '--category',
        'open',
        '--color',
        '#3020ee'
      )
      assert.equal(
        (
          await write(
            'ticket-statuses',
            'update',
            status.id,
            '--name',
            'Reviewing',
            '--stage',
            'in_progress'
          )
        ).stage,
        'in_progress'
      )
      const all = await run('tickets', 'statuses')
      const ids = [status.id, ...all.map((row) => row.id).filter((id) => id !== status.id)]
      await write('ticket-statuses', 'reorder', '--statuses', ids.join(','))
      assert.equal(
        (await run('tickets', 'statuses')).filter((row) => row.category === 'open')[0].id,
        status.id
      )
      await api('ticket-statuses/' + all.find((row) => row.isDefault).id, {
        method: 'DELETE',
        status: 403,
      })
      await write('ticket-statuses', 'delete', status.id)
      const before = await run('ticket-statuses', 'stages')
      const after = { ...before, received: 'Queued' }
      await write('ticket-statuses', 'set-stages', '--data', JSON.stringify(after))
      assert.deepEqual(await run('ticket-statuses', 'stages'), after)
    }
  )
  await check(
    'Preview renders the macro without taking action. Apply changes priority without sending a reply',
    async () => {
      const conversation = (await run('conversations', 'list'))[0]
      const actions = [{ type: 'set_priority', priority: 'urgent' }]
      const macro = await write(
        'macros',
        'create',
        '--name',
        'Opening',
        '--body',
        'About {conversationTitle}',
        '--actions',
        JSON.stringify(actions)
      )
      assert.ok(
        (await run('macros', 'list', '--surface', 'support')).some((row) => row.id === macro.id)
      )
      assert.equal((await run('macros', 'get', macro.id)).name, 'Opening')
      assert.equal((await write('macros', 'update', macro.id, '--name', 'Updated')).name, 'Updated')
      const args = [macro.id, '--conversation-id', conversation.id]
      const preview = await run('macros', 'preview', ...args)
      assert.deepEqual(preview.actions, actions)
      assert.equal(
        (await run('conversations', 'get', conversation.id)).priority,
        conversation.priority
      )
      const result = await write('macros', 'apply', ...args)
      assert.equal(result.body, preview.body)
      assert.ok(!result.sent && result.applied.length === 1)
      assert.equal((await run('conversations', 'get', conversation.id)).priority, 'urgent')
      const messages = await run('conversations', 'messages', conversation.id)
      assert.ok(!JSON.stringify(messages).includes('About '))
      await write('macros', 'delete', macro.id)
      await api('macros/' + macro.id, { status: 404 })
    }
  )
  await check(
    'Reply access cannot bypass conversation label permissions, including the allowed first action of a bundle',
    async () => {
      const conversation = (await run('conversations', 'list'))[0]
      const actions = [
        { type: 'set_priority', priority: 'low' },
        { type: 'add_tag', tagId: (await write('labels', 'create', '--name', 'VIP')).id },
      ]
      const macro = await write(
        'macros',
        'create',
        '--name',
        'Follow up',
        '--body',
        'Following up',
        '--actions',
        JSON.stringify(actions)
      )
      await sql`insert into roles(id,key,name) values(gen_random_uuid(),'reply_test','Can reply')`
      await sql`insert into role_permissions(id,role_id,permission_id)
      select gen_random_uuid(),r.id,p.id from roles r cross join permissions p where r.key='reply_test'
        and p.key in ('conversation.reply','conversation.view','conversation.view_all','conversation.set_status')`
      await sql`insert into principal_role_assignments(id,principal_id,role_id)
      select gen_random_uuid(),p.id,r.id from principal p cross join roles r where p.type='user' and p.role='admin' and r.key='reply_test'`
      const result = await cli(
        ['macros', 'apply', macro.id, '--conversation-id', conversation.id, '--yes'],
        { code: 1 }
      )
      assert.equal(result.error.code, 'forbidden')
      assert.equal(
        (await run('conversations', 'get', conversation.id)).priority,
        conversation.priority
      )
    }
  )
}

// Reordering and live SLA execution each have their own fixtures. They run
// under the regular request budget, even on a very fast local workstation.
export async function oporder({ cli, api, check }) {
  const run = async (...args) => (await cli(args)).data
  const create = (name, group, trigger) =>
    run('workflows', 'create', '--name', name, '--class', group, '--trigger-type', trigger, '--yes')
  const order = async (ids) => {
    await run('workflows', 'reorder', '--ids', ids.join(','), '--yes')
  }
  const positions = (ids) =>
    Promise.all(ids.map(async (id) => (await run('workflows', 'get', id)).sortOrder))
  await check('Order mixed triggers in either class and roll back invalid lists', async () => {
    const groups = []
    for (const group of ['background', 'customer_facing']) {
      const first = await create('Triage ' + group, group, 'conversation.created')
      const second = await create('Follow up ' + group, group, 'message.created')
      const ids = [first.id, second.id]
      await order([second.id, first.id])
      assert.deepEqual(await positions(ids), [1, 0])
      groups.push(ids)
    }
    const [background, facing] = groups
    for (const ids of [
      [background[0], facing[0]],
      [background[0], background[0]],
    ]) {
      await api('workflows/order', { method: 'PUT', body: { ids }, status: 400 })
      for (const group of groups) assert.deepEqual(await positions(group), [1, 0])
    }
    await run('workflows', 'delete', facing[1], '--yes')
    await api('workflows/order', { method: 'PUT', body: { ids: facing }, status: 404 })
    assert.deepEqual(await positions(background), [1, 0])
    assert.deepEqual(await positions([facing[0]]), [1])
  })
}

export async function opservice({ cli, api, check, sql, file }) {
  const run = async (...args) => (await cli(args)).data
  const write = (...args) => run(...args, '--yes')
  const conversation = (await run('conversations', 'list'))[0].id
  const counts = async () =>
    (
      await sql`select (select count(*)::int from workflow_runs) as runs,sla_applied as clocks from conversations limit 1`
    )[0]
  let sla, flow, graph, initial
  await check(
    'SLA targets validate, cannot be removed, and are distinct from inactive policies',
    async () => {
      const args = [
        'sla',
        'create',
        '--name',
        'Urgent',
        '--first-response-target-secs',
        '3600',
        '--pause-on-snooze',
        'false',
      ]
      await cli(args.slice(0, 4), { key: null, code: 2 })
      await cli([...args, '--yes'], { key: 'chat', code: 1 })
      sla = (await cli([...args, '--yes'], { key: 'chatWriter' })).data
      assert.equal(sla.pauseOnSnooze, false)
      const updated = await write('sla', 'update', sla.id, '--next-response-target-secs', '600')
      assert.equal(updated.nextResponseTargetSecs, 600)
      assert.equal((await cli(['sla', 'list'], { key: 'chat' })).data[0].id, sla.id)
      assert.ok((await run('sla', 'options')).some((p) => p.id === sla.id))
      assert.equal(typeof (await run('sla', 'office-hours')).officeHoursEnabled, 'boolean')
      await api('sla-policies/' + sla.id, {
        method: 'PATCH',
        body: { firstResponseTargetSecs: null },
        status: 409,
      })
      assert.equal((await run('sla', 'get', sla.id)).firstResponseTargetSecs, 3600)
    }
  )
  await check(
    'Authoring requires chat and settings access. Content stays out of lists and local previews',
    async () => {
      graph = {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'target', type: 'action', action: { type: 'apply_sla', policyId: sla.id } },
        ],
        edges: [{ from: 'start', to: 'target' }],
      }
      const body = {
        name: 'Triage',
        class: 'background',
        triggerType: 'conversation.created',
        graph,
      }
      await file('flow.json', body)
      const args = ['workflows', 'create', '--data', '@flow.json']
      const local = await cli([...args, '--dry-run'], { key: null })
      assert.equal(local.meta.sent, false)
      assert.ok(!JSON.stringify(local).includes(sla.id))
      for (const key of ['chatWriter', 'automation']) {
        await cli([...args, '--yes'], { key, code: 1 })
      }
      flow = (await cli([...args, '--yes'], { key: 'flowEditor' })).data
      assert.equal(flow.status, 'draft')
      assert.ok(!flow.graph)
      const list = await cli(['workflows', 'list'], { key: 'chat' })
      assert.equal(list.data[0].id, flow.id)
      assert.ok(!list.data[0].graph)
      await cli(['workflows', 'get', flow.id], { key: 'chat', code: 1 })
      const redacted = await cli(['workflows', 'get', flow.id])
      assert.ok(!redacted.data.graph && redacted.meta.privateFieldsOmitted)
      const full = await run('workflows', 'get', flow.id, '--show-secrets')
      assert.deepEqual(full.graph, graph)
      assert.equal((await run('workflows', 'runnable')).length, 0)
      initial = (await run('workflows', 'versions', flow.id))[0]
      assert.equal(initial.nodeCount, 2)
      await api('workflows/' + flow.id + '/run', {
        method: 'POST',
        body: { conversationId: conversation },
        status: 409,
      })
    }
  )
  await check(
    'A read-only workflow trace creates no run, applies no clocks and identifies the terminal action',
    async () => {
      const before = await counts()
      const preview = await cli(['workflows', 'preview', flow.id, conversation], { key: 'chat' })
      assert.deepEqual(
        preview.data.trace.map((t) => [t.nodeId, t.outcome]),
        [
          ['start', 'planned'],
          ['target', 'end'],
        ]
      )
      assert.equal(preview.data.finalStatus, 'completed')
      assert.deepEqual(await counts(), before)
      const invalid = { ...graph, nodes: [...graph.nodes, graph.nodes[0]] }
      await api('workflows/' + flow.id, { method: 'PATCH', body: { graph: invalid }, status: 400 })
      await api('workflows/' + flow.id, {
        method: 'PATCH',
        body: {
          class: 'background',
          graph: { nodes: [{ id: 'pause', type: 'disable_composer' }], edges: [] },
        },
        status: 400,
      })
    }
  )
  await check(
    'Stale workflow edits, status changes and restores cannot displace a newer revision',
    async () => {
      const f = await write(
        'workflows',
        'create',
        '--name',
        'Guard',
        '--class',
        'background',
        '--trigger-type',
        'conversation.created'
      )
      const versions = () => run('workflows', 'versions', f.id)
      const read = () => run('workflows', 'get', f.id)
      const original = (await versions())[0],
        path = 'workflows/' + f.id
      const stamp = ({ status, updatedAt }) => ({ status, updatedAt })
      const revision = stamp(f)
      if (process.env.CLI_QA_LEGACY_GATES === '1') {
        for (const args of [
          ['update', f.id, '--name', 'Edited'],
          ['status', f.id, '--status', 'paused'],
          ['restore', f.id, original.id],
        ]) {
          const result = await cli(
            ['workflows', ...args, '--revision', JSON.stringify(revision), '--yes'],
            { code: 1 }
          )
          assert.equal(result.error.code, 'workflow_revision_unavailable')
        }
        assert.deepEqual(stamp(await read()), revision)
        assert.equal((await versions()).length, 1)
        await write('workflows', 'delete', f.id)
        return
      }
      const edited = await write(
        'workflows',
        'update',
        f.id,
        '--name',
        'Edited',
        '--revision',
        JSON.stringify(revision)
      )
      assert.equal(edited.name, 'Edited')
      assert.notEqual(edited.updatedAt, revision.updatedAt)
      const history = await versions()
      await api(path, { method: 'PATCH', status: 400, body: { revision: stamp(edited) } })
      await api(path, { method: 'PATCH', status: 412, body: { revision, name: 'Stale' } })
      await api(path + '/status', {
        method: 'PUT',
        status: 412,
        body: { revision, status: 'paused' },
      })
      await api(path + '/versions/' + original.id + '/restore', {
        method: 'POST',
        status: 412,
        body: { revision },
      })
      await api(path + '/versions/' + original.id + '/restore', {
        method: 'POST',
        status: 400,
        body: {},
      })
      assert.deepEqual(stamp(await read()), stamp(edited))
      assert.deepEqual(await versions(), history)
      const paused = await write(
        'workflows',
        'status',
        f.id,
        '--status',
        'paused',
        '--revision',
        JSON.stringify(stamp(edited))
      )
      assert.equal(paused.status, 'paused')
      await api(path, {
        method: 'PATCH',
        status: 412,
        body: { revision: { ...stamp(paused), status: 'draft' }, name: 'Stale' },
      })
      const restored = await write(
        'workflows',
        'restore',
        f.id,
        original.id,
        '--revision',
        JSON.stringify(stamp(paused))
      )
      assert.equal(restored.status, 'paused')
      assert.equal(restored.name, 'Guard')
      assert.deepEqual(stamp(await read()), stamp(restored))
      await write('workflows', 'delete', f.id)
    }
  )
  await check(
    'Restoring a version preserves live status, versions cannot cross workflows and bad priorities roll back',
    async () => {
      const other = await write(
        'workflows',
        'create',
        '--name',
        'Another',
        '--class',
        'background',
        '--trigger-type',
        'message.created'
      )
      await write('workflows', 'reorder', '--ids', [other.id, flow.id].join(','))
      assert.equal((await run('workflows', 'get', flow.id)).sortOrder, 1)
      const otherVersion = (await run('workflows', 'versions', other.id))[0]
      await api('workflows/' + flow.id + '/versions/' + otherVersion.id + '/restore', {
        method: 'POST',
        status: 404,
      })
      await write('workflows', 'delete', other.id)
      await api('workflows/order', {
        method: 'PUT',
        body: { ids: [flow.id, other.id] },
        status: 404,
      })
      assert.equal((await run('workflows', 'get', flow.id)).sortOrder, 1)
      await write('workflows', 'update', flow.id, '--name', 'Changed')
      await write('workflows', 'status', flow.id, '--status', 'live')
      const restored = await write('workflows', 'restore', flow.id, initial.id)
      assert.equal(restored.status, 'live')
      assert.equal(restored.name, 'Triage')
      assert.ok((await run('workflows', 'versions', flow.id)).length >= 3)
      assert.equal((await run('workflows', 'runnable'))[0].id, flow.id)
      await api('sla-policies/' + sla.id, { method: 'DELETE', status: 409 })
      assert.equal((await run('sla', 'get', sla.id)).usedByWorkflows[0].status, 'live')
    }
  )
  await check(
    'A live manual run stamps the current SLA, later edits leave the original deadline unchanged',
    async () => {
      const args = ['workflows', 'run', flow.id, '--conversation-id', conversation, '--yes']
      await cli(args, { key: 'chat', code: 1 })
      const result = await cli(args, { key: 'chatWriter' })
      assert.ok(result.data.ok && result.data.runId.startsWith('workflow_run_'))
      const { runs, clocks } = await counts()
      assert.equal(runs, 1)
      assert.equal(clocks.policyId, sla.id)
      await write('sla', 'update', sla.id, '--first-response-target-secs', '15')
      assert.deepEqual((await counts()).clocks, clocks)
      assert.equal((await write('conversations', 'remove-sla', conversation)).removed, true)
      assert.equal((await counts()).clocks, null)
      assert.equal((await write('conversations', 'remove-sla', conversation)).removed, false)
      await write('workflows', 'status', flow.id, '--status', 'paused')
      await write('sla', 'archive', sla.id)
      assert.ok(!(await run('sla', 'options')).some((p) => p.id === sla.id))
      await api('sla-policies/' + sla.id, {
        method: 'PATCH',
        body: { name: 'Archived' },
        status: 404,
      })
      assert.equal((await write('sla', 'restore', sla.id)).archivedAt, null)
      await write('workflows', 'delete', flow.id)
      await api('workflows/' + flow.id, { status: 404 })
      await api('workflows/' + flow.id + '/status', {
        method: 'PUT',
        status: 404,
        body: { status: 'live' },
      })
      await api('workflows/' + flow.id, { method: 'PATCH', status: 404, body: { name: 'Deleted' } })
    }
  )
  await check('A signed destination secret goes only to a private output file', async () => {
    await file('destination.json', { url: 'https://example.test/unused' })
    const args = ['workflows', 'webhook-secret', '--data', '@destination.json', '--yes']
    await cli(args, { key: 'chatWriter', code: 1 })
    const result = await cli(args, { key: 'flowEditor' })
    const { secrets } = JSON.parse(await readFile(result.meta.secretFile, 'utf8'))
    assert.equal((await stat(result.meta.secretFile)).mode & 0o777, 0o600)
    assert.ok(secrets[0].secret.length >= 24 && !JSON.stringify(result).includes(secrets[0].secret))
  })
}

export async function oppeople({ check, cli, api, accessMember, authorId, promotedId, sql }) {
  const run = async (...args) => (await cli(args)).data
  const write = (...args) => run(...args, '--yes')
  let company, customer
  await check(
    'The CLI can define people and company attributes with different keys, data types and mapping metadata',
    async () => {
      for (const group of ['company-attributes', 'user-attributes']) {
        const a = await write(
          group,
          'create',
          '--key',
          'market',
          '--label',
          'Market',
          '--type',
          'string',
          '--external-key',
          'external_market'
        )
        assert.equal(
          (await run(group, 'list')).find((x) => x.id === a.id).externalKey,
          'external_market'
        )
        const edited = await write(group, 'update', a.id, '--label', 'Market area')
        assert.equal(edited.label, 'Market area')
        await api(group, {
          method: 'POST',
          body: { key: 'market', label: 'Market', type: 'string' },
          status: 409,
        })
        const b = await write(
          group,
          'create',
          '--key',
          'revenue',
          '--label',
          'Revenue',
          '--type',
          'currency',
          '--currency-code',
          'GBP'
        )
        assert.equal(b.currencyCode, 'GBP')
        await write(group, 'delete', b.id)
        assert.ok(!(await run(group, 'list')).some((x) => x.id === b.id))
      }
    }
  )
  await check(
    'Identify is idempotent and a second call can update attributes without duplicating a customer',
    async () => {
      const args = [
        'users',
        'identify',
        '--email',
        'traveler@example.test',
        '--name',
        'New contact',
      ]
      customer = (await write(...args)).principalId
      const repeated = await write(...args, '--attributes', '{"market":"North"}')
      assert.equal(repeated.principalId, customer)
      assert.equal(repeated.created, false)
      assert.equal((await run('users', 'get', customer)).attributes.market, 'North')
      const people = await run('users', 'list', '--search', 'traveler@example.test')
      assert.equal(people.length, 1)
    }
  )
  await check(
    'Company profiles retain cents and custom fields, reject duplicate domains, and honor filtered pagination',
    async () => {
      const args = [
        'companies',
        'create',
        '--name',
        'Voyages',
        '--domain',
        'travel.example.test',
        '--mrr-cents',
        '120099',
        '--external-id',
        'crm-12',
        '--custom-attributes',
        '{"market":"North"}',
      ]
      await cli([...args, '--yes'], { key: 'feedback', code: 1 })
      company = await write(...args)
      assert.equal(company.mrrCents, 120099)
      assert.equal(company.customAttributes.market, 'North')
      await api('companies', {
        method: 'POST',
        body: { name: 'Duplicate', domain: 'TRAVEL.EXAMPLE.TEST' },
        status: 409,
      })
      assert.equal((await write('companies', 'update', company.id, '--plan', 'Plus')).plan, 'Plus')
      const list = await run('companies', 'list', '--company-id', 'crm-12')
      assert.equal(list[0].id, company.id)
      assert.equal((await run('companies', 'list', '--company-id', 'unknown')).length, 0)
    }
  )
  await check('Attach, qualify by name, count visible activity and detach a person', async () => {
    await write('users', 'set-company', customer, '--company', company.id)
    assert.equal((await run('users', 'company', customer)).company.id, company.id)
    const members = await run('companies', 'members', company.id)
    assert.deepEqual(
      members.map((m) => m.principalId),
      [customer]
    )
    await cli(['companies', 'activity', company.id], { key: 'feedback', code: 1 })
    assert.deepEqual(await run('companies', 'activity', company.id), {
      conversations: 0,
      tickets: 0,
    })
    await write('users', 'detach-company', customer)
    assert.equal((await run('users', 'company', customer)).company, null)
    const matched = await write(
      'users',
      'qualify',
      customer,
      '--name',
      'voyages',
      '--industry',
      'Travel'
    )
    assert.equal(matched.id, company.id)
    assert.equal(matched.industry, 'Travel')
    assert.equal((await run('companies', 'get', company.id)).memberCount, 1)
    await write('companies', 'delete', company.id)
    assert.equal((await run('users', 'company', customer)).company, null)
  })
  await check('Tags are case insensitive and an existing tag can be reused by ID', async () => {
    const tag = await write('users', 'tag', customer, '--name', 'Design partner')
    const second = await write('users', 'tag', customer, '--name', 'DESIGN PARTNER')
    assert.equal(second.tagId, tag.tagId)
    assert.ok((await run('user-tags', 'list')).some((t) => t.id === tag.tagId))
    assert.equal((await run('users', 'tags', customer)).length, 1)
    await write('users', 'untag', customer, tag.tagId)
    assert.equal((await run('users', 'tags', customer)).length, 0)
    await write('users', 'tag', customer, '--user-tag', tag.tagId)
    assert.equal((await run('users', 'tags', customer))[0].id, tag.tagId)
  })
  await check(
    'Block customers only, and allow an old block to be cleared after a promotion',
    async () => {
      await write('users', 'block', customer)
      assert.ok((await run('users', 'block-status', customer)).blockedAt)
      await write('users', 'unblock', customer)
      assert.equal((await run('users', 'block-status', customer)).blockedAt, null)
      await api('users/' + authorId + '/block', { method: 'POST', status: 403 })
      assert.equal((await run('users', 'block-status', authorId)).blockedAt, null)
      assert.ok((await run('users', 'block-status', promotedId)).blockedAt)
      await write('users', 'unblock', promotedId)
      await write('users', 'unblock', promotedId)
      assert.equal((await run('users', 'block-status', promotedId)).blockedAt, null)
      const [cleared] = await sql`select blocked_by_principal_id from principal
        where display_name = 'Former customer' and role = 'member'`
      assert.equal(cleared.blocked_by_principal_id, null)
      await api('users/' + promotedId + '/block', { method: 'POST', status: 403 })
      const service = (await api('me')).data.principalId
      for (const method of ['POST', 'DELETE'])
        await api('users/' + service + '/block', { method, status: 404 })
    }
  )
  await check(
    'Lead conversion checks both identities and refuses a teammate as the target',
    async () => {
      await api('users/' + accessMember + '/merge', {
        method: 'POST',
        body: { targetPrincipalId: authorId },
        status: 404,
      })
      const result = await write('users', 'merge-lead', accessMember, '--into', customer)
      assert.equal(result.id, customer)
      await api('users/' + accessMember + '/merge', {
        method: 'POST',
        body: { targetPrincipalId: customer },
        status: 404,
      })
    }
  )
}

export async function opsegments({ check, cli, api, sql, boardId }) {
  const run = async (...args) => (await cli(args)).data
  const write = (...args) => run(...args, '--yes')
  const ids = []
  for (let i = 0; i < 4; i++)
    ids.push(
      (
        await write(
          'users',
          'identify',
          '--name',
          'Person ' + i,
          '--email',
          'person' + i + '@example.test'
        )
      ).principalId
    )
  let segment
  await check(
    'Membership handles duplicates, partial failure, pagination and cross-workspace IDs',
    async () => {
      segment = await write(
        'segments',
        'create',
        '--name',
        'Beta testers',
        '--type',
        'manual',
        '--slug',
        'beta'
      )
      const missing = 'principal_01h455vb4pex5vsknk084sn02q'
      const batch = await cli(
        [
          'segments',
          'add-members',
          'beta',
          '--members',
          [...ids, ids[0], missing].join(','),
          '--yes',
        ],
        { code: 11 }
      )
      assert.equal(batch.error.code, 'partial_result')
      assert.equal(batch.data.added, ids.length)
      assert.deepEqual(batch.data.failed, [missing])
      const users = await run('segments', 'members', 'beta', '--limit', '2', '--all')
      assert.deepEqual(users.map((u) => u.id).sort(), [...ids].sort())
      assert.ok(users.every((u) => u.source === 'api'))
      assert.ok((await run('users', 'segments', ids[0])).some((s) => s.id === segment.id))
      const updated = await write('segments', 'update', 'beta', '--name', 'Testers')
      assert.equal(updated.name, 'Testers')
      assert.equal((await run('segments', 'get', 'beta')).memberCount, ids.length)
      await write('segments', 'remove-members', 'beta', '--members', ids[1])
      assert.equal((await run('segments', 'get', 'beta')).memberCount, ids.length - 1)
      await api('segments/beta/evaluate', { method: 'POST', status: 400 })
    }
  )
  await check(
    'A segment used by board access cannot be deleted, and a removed one can no longer be read',
    async () => {
      const opts = { key: 'boardPolicy' }
      const read = async (key = 'boardPolicy') =>
        (await cli(['boards', 'access', boardId], { key })).data
      const before = await read('policyReader')
      const path = 'boards/' + boardId + '/access'
      const access = {
        ...before.access,
        view: 'segments',
        submit: 'team',
        vote: 'team',
        comment: 'team',
        segments: { ...before.access.segments, view: [segment.id] },
      }
      const changed = { revision: before.revision, access }
      for (const key of ['admin', 'automation', 'policyReader', 'accessOnly']) {
        await api(path, { method: 'PUT', key, status: 403, body: changed })
      }
      for (const key of ['admin', 'automation']) await api(path, { key, status: 403 })
      const explain = async (key, code = 0) =>
        (await cli(['access', 'explain', 'boards', 'set-access'], { key, code })).data
      for (const key of ['admin', 'automation', 'accessOnly'])
        assert.equal((await explain(key, 3)).status, 'denied')
      assert.equal((await explain('boardPolicy')).status, 'eligible')
      assert.equal(
        (await cli(['access', 'explain', 'boards', 'access'], { key: 'policyReader' })).data.status,
        'eligible'
      )
      const save = async (data) =>
        (
          await cli(
            ['boards', 'set-access', boardId, '--data', JSON.stringify(data), '--yes'],
            opts
          )
        ).data
      await api(path, {
        ...opts,
        method: 'PUT',
        status: 400,
        body: { ...changed, access: { ...access, vote: 'anonymous' } },
      })
      const after = await save(changed)
      assert.deepEqual(await read(), after)
      assert.notEqual(after.revision, before.revision)
      await api('segments/beta', { method: 'DELETE', status: 409 })
      assert.equal((await run('segments', 'get', 'beta')).id, segment.id)
      await api(path, { ...opts, method: 'PUT', body: before, status: 412 })
      assert.deepEqual(await read(), after)
      assert.deepEqual(await save({ ...before, revision: after.revision }), before)
      await write('segments', 'delete', 'beta')
      await api('segments/beta', { status: 404 })
      await api(path, { ...opts, method: 'PUT', status: 400, body: changed })
      const [events] =
        await sql`select count(*)::int as n from audit_log where event_type='board.access.changed'`
      assert.equal(events.n, 2)
    }
  )
  await check(
    'Dynamic evaluation preserves explicit memberships and updates only rule-derived rows',
    async () => {
      const byEmail = (i) =>
        JSON.stringify({
          match: 'all',
          conditions: [
            { attribute: 'email', operator: 'eq', value: 'person' + i + '@example.test' },
          ],
        })
      const args = [
        'segments',
        'create',
        '--type',
        'dynamic',
        '--name',
        'By email',
        '--slug',
        'smart',
      ]
      await cli([...args, '--yes'], { code: 2 })
      const smart = await write(...args, '--rules', byEmail(1))
      assert.ok((await run('segments', 'list')).some((x) => x.id === smart.id))
      await write('segments', 'add-members', 'smart', '--members', ids[0])
      await write('segments', 'evaluate', 'smart')
      const people = await run('segments', 'members', 'smart')
      assert.deepEqual(people.map((p) => p.id).sort(), [ids[0], ids[1]].sort())
      assert.equal(people.find((p) => p.id === ids[1]).source, 'dynamic')
      await write('segments', 'update', 'smart', '--rules', byEmail(3))
      const all = await write('segments', 'evaluate-all')
      assert.ok(all.some((x) => x.segmentId === smart.id))
      assert.deepEqual(
        (await run('segments', 'members', 'smart')).map((p) => p.id).sort(),
        [ids[0], ids[3]].sort()
      )
      const hints = await run(
        'segments',
        'values',
        '--attribute',
        'email',
        '--prefix',
        'person',
        '--limit',
        '2'
      )
      assert.equal(hints.values.length, 2)
      await write('segments', 'delete', 'smart')
    }
  )
}

export async function opdirectory({ cli, api, sql, check, boardId, accessMember }) {
  const read = async (...args) => (await cli(args)).data
  const write = (...args) => read(...args, '--yes')
  const customer = (
    await write('users', 'identify', '--name', 'Hidden totals', '--email', 'person@example.test')
  ).principalId
  const target = '--author'
  const posted = '2025-02-03T12:05:00.000Z'
  const create = (title, id = customer) =>
    write(
      'posts',
      'create',
      '--board',
      boardId,
      '--title',
      title,
      target,
      id,
      '--created-at',
      posted
    )
  const list = (...options) => read('users', 'list', '--email-domain', 'example.test', ...options)
  const detail = () => read('users', 'get', customer)
  let visible
  await check(
    'Original author and timestamp survive importing a post and repeated comments',
    async () => {
      visible = await create('Visible')
      assert.equal(visible.createdAt, posted)
      await create('Waiting')
      await create('Lead only', accessMember)
      const post = await write('posts', 'create', '--board', boardId, '--title', 'Public topic')
      for (let i = 0; i < 2; i++) {
        const comment = await write(
          'comments',
          'create',
          post.id,
          '--content',
          'Visible reply ' + i,
          target,
          customer,
          '--created-at',
          posted
        )
        assert.equal(comment.createdAt, posted)
      }
      await sql`update posts set moderation_state='pending' where title in ('Waiting','Lead only')`
      await sql`update post_comments set is_private=true where content='Visible reply 0'`
      const staff = await detail()
      assert.equal(staff.commentCount, 2)
      assert.equal(staff.postCount, 2)
      assert.equal(
        (await list('--post-count', 'eq:2', '--comment-count', 'gte:2'))[0].principalId,
        customer
      )
      const leads = await read('users', 'list', '--lifecycle', 'leads')
      assert.ok(leads.some((person) => person.isLead && person.principalId === accessMember))
    }
  )
  await check(
    'Separate user tags from post tags, filter verified counts and reject invalid inputs',
    async () => {
      const tag = await write('users', 'tag', customer, '--name', 'Frequent')
      assert.equal(
        (await list('--tags', tag.tagId, '--sort', 'last_active'))[0].principalId,
        customer
      )
      await cli(['users', 'list', '--post-count', '1'], { code: 2 })
      await api('users?commentCount=eq:1:extra', { status: 400 })
      await api('users?sort=other', { status: 400 })
      await api('users?customAttrs=%5Btrue%5D', { status: 400 })
    }
  )
  await check(
    'A people-only role sees only visible activity, including when counting, filtering and paging',
    async () => {
      await sql`insert into roles(id,key,name) values(gen_random_uuid(),'directory_only','People')`
      await sql`insert into role_permissions(id,role_id,permission_id)
   select gen_random_uuid(),r.id,p.id from roles r cross join permissions p where r.key='directory_only' and p.key='people.view'`
      await sql`insert into principal_role_assignments(id,principal_id,role_id)
      select gen_random_uuid(),p.id,r.id from principal p cross join roles r where p.type='user' and p.role='admin' and r.key='directory_only'`
      const denied = await cli(['access', 'check', 'comment.view_private'], { code: 3 })
      assert.equal(denied.data.permissionHeld, false)
      assert.equal(denied.data.scopeHeld, true)
      const limited = await detail()
      assert.equal(limited.commentCount, 1)
      assert.equal(limited.postCount, 1)
      assert.ok(!JSON.stringify(limited).includes('Waiting'))
      assert.ok(limited.engagedPosts.some((p) => p.id === visible.id))
      assert.ok(!(await list('--comment-count', 'gte:2')).some((p) => p.principalId === customer))
      assert.equal(
        (await list('--post-count', 'eq:1', '--comment-count', 'eq:1', '--all', '--limit', '1'))[0]
          .principalId,
        customer
      )
      assert.ok(
        !(await read('users', 'list', '--lifecycle', 'leads')).some(
          (p) => p.principalId === accessMember
        )
      )
    }
  )
}

export async function opdocssync({ check, cli, sql, dir, read, file, categoryId, authorId }) {
  const project = join(dir, 'handbook')
  const page = (i) => join(project, 'topic-' + String(i).padStart(6, '0') + '.md')
  const select = ['handbook', '--from', 'markdown', '--map', 'map.json']
  const plan = async (name, code = 10) =>
    (await cli(['docs', 'plan', ...select, '--exit-code', '--out', name + '.json'], { code })).data
  const apply = async (name, code = 0) => cli(['docs', 'apply', name + '.json', '--yes'], { code })
  const verify = async (id, code = 0) => (await cli(['import', 'verify', id], { code })).data
  let original, initial, proposed
  await check('Create 500 linked drafts through the sync command', async () => {
    await articleBatch(project, 'markdown', 0)
    await cli(
      ['import', 'inspect', 'handbook', '--from', 'markdown', '--write-map', 'initial.json'],
      { key: null }
    )
    await file('map.json', {
      ...(await read('initial.json')),
      source: 'markdown:sync',
      targetCategoryId: categoryId,
      authorId,
    })
    original = await plan('first')
    assert.deepEqual(original.totals, { rows: 500, create: 500, update: 0, unchanged: 0 })
    assert.deepEqual(original.updates, [])
    const noop = await cli(['docs', 'diff', 'first.json'])
    assert.deepEqual(noop.data.updates, [])
    await apply('first')
    initial = await verify(original.planId)
    assert.equal(initial.matched, 500)
  })
  await check(
    'Choose explicit updates, inspect one record and keep staged prose out of the plan',
    async () => {
      for (let i = 0; i < 500; i += 20)
        await Promise.all(
          Array.from({ length: 20 }, (_, j) =>
            appendFile(page(i + j), '\n\nReviewed update number ' + (i + j) + '.\n')
          )
        )
      const refused = await cli(['import', 'plan', ...select, '--out', 'unsafe.json'], { code: 1 })
      assert.equal(refused.error.serverCode, 'IMPORT_SOURCE_CHANGED')
      proposed = await plan('changes')
      assert.deepEqual(proposed.totals, { rows: 500, create: 0, update: 500, unchanged: 0 })
      assert.equal(proposed.updates.length, 500)
      assert.ok(!JSON.stringify(await read('changes.json')).includes('Reviewed update'))
      await cli(['docs', 'diff', 'changes.json'], { code: 2 })
      const diff = ['docs', 'diff', 'changes.json', '--record', '1']
      const preview = (await cli(diff)).data
      assert.equal(preview.articleId, initial.records[0].targetId)
      assert.ok(preview.source.content.includes('Reviewed update'))
      assert.ok(!preview.before.content.includes('Reviewed update'))
      const shown = await cli(diff, { human: true })
      assert.ok(shown.stdout.includes('+ Reviewed update'))
      await cli([...diff, '--out', 'preview.json'])
      assert.deepEqual(await read('preview.json'), preview)
      assert.equal((await stat(join(dir, 'preview.json'))).mode & 0o077, 0)
      await cli(diff, { key: 'automation', code: 1 })
      await appendFile(page(0), '\n\nA competing change.\n')
      await plan('competitor')
    }
  )
  await check('Apply the original review twice and reject a racing proposal', async () => {
    const done = await apply('changes')
    assert.equal(done.data.runId, proposed.planId)
    assert.equal((await apply('changes')).data.runId, done.data.runId)
    assert.equal((await apply('competitor', 1)).error.code, 'stale_plan')
    const receipt = await verify(proposed.planId)
    assert.equal(receipt.matched, 500)
    assert.ok(
      receipt.records.every(
        (r, i) =>
          r.action === 'updated' &&
          r.targetId === initial.records[i].targetId &&
          r.targetPath === initial.records[i].targetPath
      )
    )
    const old = await verify(original.planId, 11)
    assert.equal(old.matched, 0)
    const pages =
      await sql`select slug,content,text_revision,published_at from kb_articles where deleted_at is null`
    assert.equal(pages.length, 500)
    const links = new Set(receipt.records.map((r) => r.targetPath))
    for (const row of pages) {
      assert.equal(row.text_revision, 2)
      assert.equal(row.published_at, null)
      assert.ok(
        row.content.includes('Reviewed update') && !row.content.includes('A competing change')
      )
      const targets = row.content.match(/\/hc\/en\/articles\/[a-z0-9-]+/g)
      assert.equal(targets?.length, 2)
      for (const target of targets) assert.ok(links.has(target))
    }
  })
  await check(
    'Reconcile a single remaining change, prove a no-op and protect an intervening human edit',
    async () => {
      const next = await plan('single')
      assert.equal(next.totals.update, 1)
      assert.equal((await cli(['docs', 'diff', 'single.json'])).data.record, 1)
      await apply('single')
      const empty = await plan('clean', 0)
      assert.equal(empty.totals.unchanged, 500)
      await appendFile(page(0), '\n\nAn update after review.\n')
      await plan('last')
      await sql`update kb_articles set title='Human edit' where content like '%A competing change%'`
      assert.equal((await apply('last', 1)).error.serverCode, 'IMPORT_TARGET_CHANGED')
      await cli(['docs', 'diff', 'last.json'], { code: 1 })
      const [row] = await sql`select count(*)::int as n from kb_articles where title='Human edit'`
      assert.equal(row.n, 1)
    }
  )
}

export async function opanalytics({ check, cli, api, sql }) {
  const report = async (key, name, ...args) =>
    (await cli(['analytics', name, ...args], { key })).data
  await check(
    'Feedback and visitor reports work without access to chat. Cross-domain reports require both grants.',
    async () => {
      const feedback = await report('feedback', 'feedback', '--period', '7d')
      assert.equal(typeof feedback.summary.posts.total, 'number')
      assert.equal(feedback.csat, undefined)
      assert.ok(!JSON.stringify(feedback).includes('conversationVolume'))
      const visitors = await report(
        'feedback',
        'visitors',
        '--surface',
        'portal',
        '--period',
        '90d'
      )
      assert.equal(typeof visitors.visits.current, 'number')
      for (const name of [
        'dashboard',
        'agent',
        'tools',
        'copilot',
        'support',
        'attributes?key=region',
      ]) {
        for (const key of ['feedback', 'chat']) await api('analytics/' + name, { key, status: 403 })
      }
      const dash = await report(
        'reports',
        'dashboard',
        '--period',
        '7d',
        '--fields',
        'summary,csat'
      )
      assert.deepEqual(Object.keys(dash).sort(), ['csat', 'summary'])
      assert.deepEqual(dash.summary, feedback.summary)
    }
  )
  await check(
    'SLA clocks, conversation attributes, AI Agent and Copilot reports support explicit time windows',
    async () => {
      const args = ['--from', '2026-01-01T12:00:00Z', '--to', '2026-02-02T12:00:00Z']
      const reports = (name, ...extra) => report('reports', name, ...args, ...extra)
      assert.equal((await reports('support')).sla.nextResponse.met, 0)
      await sql`insert into conversation_attribute_definitions(id,key,label,field_type,archived_at) values
        (gen_random_uuid(),'region','Region','text',null),
        (gen_random_uuid(),'retired_region','Retired region','text',now())`
      for (const key of ['missing_region', 'retired_region']) {
        const unavailable = await api('analytics/attributes?key=' + key, {
          key: 'reports',
          status: 404,
        })
        assert.equal(unavailable.error.code, 'NOT_FOUND')
      }
      assert.deepEqual((await reports('attributes', '--key', 'region')).values, [])
      const seedRegions = async (first, last) => sql`
        insert into conversations (id,visitor_principal_id,channel,status,created_at,custom_attributes)
        select gen_random_uuid(), p.id, 'messenger', 'closed', '2026-01-25T14:00:00Z',
          jsonb_build_object('region',jsonb_build_object('v','Region ' || idx::text))
        from (select id from principal where type='user' and role='admin' limit 1) p
        cross join generate_series(${first}::int,${last}::int) as idx`
      await seedRegions(1, 200)
      const { values } = await reports('attributes', '--key', 'region')
      assert.equal(values.length, 200)
      assert.equal(new Set(values.map((x) => x.value)).size, 200)
      assert.ok(values.every((x) => x.count === 1))
      await seedRegions(201, 201)
      const query = new URLSearchParams({ key: 'region', from: args[1], to: args[3] })
      const overflow = await api('analytics/attributes?' + query, { key: 'reports', status: 400 })
      assert.deepEqual(overflow.error.details, { reason: 'ATTRIBUTE_VALUE_LIMIT', limit: 200 })
      assert.equal(overflow.data, undefined)
      assert.equal((await reports('agent')).involvements, 0)
      assert.deepEqual(await reports('tools'), [])
      assert.deepEqual((await reports('copilot')).redacted, ['topCitedSources'])
      assert.deepEqual((await report('admin', 'copilot')).redacted, [])
      await cli(['analytics', 'tools', '--period', '30d', ...args], { code: 2, key: null })
      await cli(['analytics', 'support', '--to', args[1]], { code: 2, key: null })
      await api('analytics/support?from=2026-01-01T00:00:00Z&to=2024-01-02T00:00:00Z', {
        status: 400,
      })
      await api('analytics/visitors?surface=unknown', { status: 400 })
    }
  )
  await check(
    'A role limited to reporting has no private post titles, per-contributor counts or source titles',
    async () => {
      await sql`insert into roles(id,key,name) values(gen_random_uuid(),'reports_only','Reports')`
      await sql`insert into role_permissions(id,role_id,permission_id)
   select gen_random_uuid(),r.id,p.id from roles r cross join permissions p where r.key='reports_only' and p.key='analytics.view'`
      await sql`insert into principal_role_assignments(id,principal_id,role_id)
      select gen_random_uuid(),p.id,r.id from principal p cross join roles r where p.type='user' and p.role='admin' and r.key='reports_only'`
      const dash = await report('admin', 'dashboard')
      assert.deepEqual(dash.redacted, ['topPosts', 'topContributors'])
      assert.deepEqual(dash.topPosts, [])
      assert.deepEqual(dash.topContributors, [])
      assert.deepEqual((await report('admin', 'copilot')).redacted, ['topCitedSources'])
      await api('analytics/attributes?key=region', { status: 403 })
      await sql`delete from role_permissions where role_id=(select id from roles where key='reports_only')`
      await api('analytics/feedback', { status: 403 })
    }
  )
}

export async function oppublish({ check, cli, api, authorId, categoryId, file, sql }) {
  const get = async (...args) => (await cli(args)).data
  const write = async (...args) => get(...args, '--yes')
  const segment = await write(
    'segments',
    'create',
    '--name',
    'Preview readers',
    '--type',
    'manual',
    '--slug',
    'preview-readers'
  )
  await check(
    'Restrict a translated category and preserve its audience across soft deletion',
    async () => {
      const category = await write(
        'categories',
        'create',
        '--name',
        'Private group',
        '--is-public',
        'true',
        '--segment-ids',
        segment.id
      )
      assert.deepEqual((await get('categories', 'get', category.id)).segmentIds, [segment.id])
      await api('help-center/categories/' + category.id, { key: 'reader', status: 403 })
      await write('categories', 'translate', category.id, 'fr', '--name', 'Groupe')
      assert.ok(
        (await get('categories', 'translations', category.id)).some(
          (t) => t.locale === 'fr' && t.name === 'Groupe'
        )
      )
      await write('categories', 'delete-translation', category.id, 'fr')
      await write('categories', 'delete', category.id)
      assert.ok((await write('categories', 'restore', category.id)).restored)
      assert.deepEqual((await get('categories', 'get', category.id)).segmentIds, [segment.id])
    }
  )
  await check(
    'Publish a restricted article, review translation changes, report and restore',
    async () => {
      const article = await write(
        'articles',
        'create',
        '--title',
        'Access',
        '--content',
        'Beta only.',
        '--category',
        categoryId,
        '--author',
        authorId,
        '--segment-ids',
        segment.id
      )
      assert.deepEqual((await get('articles', 'get', article.id)).segmentIds, [segment.id])
      await write('articles', 'publish', article.id)
      await api('help-center/articles/' + article.id, { key: 'reader', status: 403 })
      await write(
        'articles',
        'translate',
        article.id,
        'fr',
        '--title',
        'Accès',
        '--content',
        'Équipe.',
        '--status',
        'draft'
      )
      assert.ok(
        (await get('articles', 'translations', article.id)).some(
          (row) => row.locale === 'fr' && row.status === 'draft'
        )
      )
      assert.equal(
        (await write('articles', 'translation-status', article.id, 'fr', '--status', 'published'))
          .status,
        'published'
      )
      await write('articles', 'update', article.id, '--content', 'Beta team only.')
      await get('articles', 'translation-changes', article.id, 'fr')
      await write('articles', 'mark-current', article.id, 'fr')
      await write('articles', 'translation-status', article.id, 'fr', '--status', 'draft')
      await write('articles', 'delete-translation', article.id, 'fr')
      assert.deepEqual(await get('articles', 'reasons', article.id), [])
      await write('articles', 'delete', article.id)
      assert.ok((await write('articles', 'restore', article.id)).restored)
      assert.deepEqual((await get('articles', 'get', article.id)).segmentIds, [segment.id])
    }
  )
  await check('Inspect Help Center and changelog reports with bounded options', async () => {
    await get('articles', 'performance', '--limit', '10')
    await get('articles', 'searches', '--days', '7')
    await get('changelog', 'top', '--limit', '10')
    await get('changelog', 'shipped', '--search', 'Preview')
  })
  await check(
    'Create restricted labels, preview the audience and schedule a silent release',
    async () => {
      const label = await write(
        'changelog-labels',
        'create',
        '--name',
        'Preview',
        '--segment-ids',
        segment.id
      )
      await write('changelog-labels', 'update', label.id, '--name', 'Changes')
      const labels = await get('changelog-labels', 'list')
      assert.ok(
        labels.some(
          (l) => l.id === label.id && l.name === 'Changes' && l.segmentIds.includes(segment.id)
        )
      )
      await write(
        'changelog-labels',
        'reorder',
        '--ids',
        labels
          .map((l) => l.id)
          .reverse()
          .join(',')
      )
      const args = [
        'changelog',
        'create',
        '--title',
        'Silent preview',
        '--content',
        'First version.',
        '--category-ids',
        label.id,
        '--segment-ids',
        segment.id,
      ]
      const when = new Date(Date.now() + 86400000).toISOString()
      await cli([...args, '--published-at', when, '--yes'], { code: 2 })
      const scheduled = await write(...args, '--published-at', when, '--notify', 'false')
      const result = await get('changelog', 'get', scheduled.id)
      assert.deepEqual(result.segmentIds, [segment.id])
      assert.deepEqual(result.categoryIds, [label.id])
      assert.equal(
        (await get('changelog', 'audience', scheduled.id, '--segment-ids', segment.id)).total,
        0
      )
      await write(
        'changelog',
        'translate',
        scheduled.id,
        'fr',
        '--title',
        'Notes',
        '--content',
        'Un ajout.',
        '--status',
        'draft'
      )
      assert.equal(
        (
          await write(
            'changelog',
            'translation-status',
            scheduled.id,
            'fr',
            '--status',
            'published'
          )
        ).status,
        'published'
      )
      await write('changelog', 'delete-translation', scheduled.id, 'fr')
      const [row] =
        await sql`select notify_on_publish,notified_at from changelog_entries where title='Silent preview'`
      assert.equal(row.notify_on_publish, false)
      assert.equal(row.notified_at, null)
      await write('changelog', 'delete', scheduled.id)
      await write('changelog-labels', 'delete', label.id)
    }
  )
  await check('Replaying a silent CI publication cannot switch subscriber delivery', async () => {
    await file('announcement.md', 'A public release with no mail.')
    const args = [
      'changelog',
      'publish',
      '--key',
      'qa/cli@v2',
      '--file',
      'announcement.md',
      '--title',
      'CI preview',
    ]
    const receipt = await write(...args, '--notify', 'false')
    assert.deepEqual(await write(...args, '--notify', 'false'), receipt)
    for (const flags of [[], ['--notify', 'true']]) {
      const conflict = await cli([...args, ...flags, '--yes'], { code: 1 })
      assert.equal(conflict.error.code, 'release_key_conflict')
    }
    const rows =
      await sql`select notify_on_publish,notified_at from changelog_entries where title='CI preview'`
    assert.equal(rows.length, 1)
    assert.equal(rows[0].notify_on_publish, false)
    assert.ok(rows[0].notified_at)
  })
}

export async function opexports({
  check,
  cli,
  api,
  workspaceId,
  processArchive,
  damageArchive,
  dir,
  sql,
  file,
}) {
  const { readdir } = await import('node:fs/promises')
  const arch = { key: 'archivist' }
  const acting = { key: 'exporter' }
  const denied = { ...acting, code: 1 }
  const start = ['exports', 'start', '--yes']
  const workspace = ['exports', 'workspace', '--yes', '--out', 'another.zip', '--wait', '20']
  const haveNoFile = async (path) => {
    const names = await readdir(dir)
    assert.ok(!names.includes(path))
    assert.ok(!names.some((name) => name.endsWith('.part')))
  }
  let id
  await check('Standard, workspace and reader keys cannot queue a ZIP', async () => {
    for (const key of ['broad', 'automation', 'admin', 'archivist']) {
      await api('exports', { method: 'POST', key, body: { workspaceId }, status: 403 })
      await cli(start, { key, code: 1 })
    }
    await cli(['exports', 'start'], { ...acting, code: 3 })
    await cli(['exports', 'workspace', '--yes'], { ...acting, code: 2 })
    await api('exports', {
      method: 'POST',
      key: 'exporter',
      body: { workspaceId: 'workspace_01h455vb4pex5vsknk084sn02q' },
      status: 412,
    })
    assert.deepEqual((await cli(['exports', 'list'], arch)).data, [])
  })
  await check(
    'An exclusive ZIP job issues a stable ID and can be resumed after a pending result',
    async () => {
      const result = await cli(start, acting)
      id = result.data.id
      assert.match(id, /^export_run_/)
      assert.equal(result.data.status, 'pending')
      assert.equal((await cli(start, denied)).error.code, 'export_active')
      assert.equal((await cli(['exports', 'list'], arch)).data[0].id, id)
      await api('exports/' + id + '/download', { key: 'archivist', status: 409 })
      const pending = await cli(['exports', 'download', id, '--out', 'pending.zip'], {
        ...arch,
        code: 11,
      })
      assert.equal(pending.error.code, 'export_pending')
      assert.equal(pending.data.id, id)
      await haveNoFile('pending.zip')
    }
  )
  await check(
    'A worker builds the ZIP. The CLI verifies the file and all twelve native counts offline',
    async () => {
      await processArchive()
      const ready = (await cli(['exports', 'get', id], arch)).data
      assert.equal(ready.status, 'completed')
      assert.match(ready.sha256, /^[a-f0-9]{64}$/)
      assert.ok(!Object.hasOwn(ready, 's3Key') && !Object.hasOwn(ready, 'error'))
      assert.equal(ready.entityCounts.posts, 3)
      assert.equal(
        (await cli(['access', 'explain', 'exports', 'download'], arch)).data.status,
        'eligible'
      )
      const { data } = await cli(['exports', 'download', id, '--out', 'workspace.zip'], arch)
      assert.equal(data.checksumVerified, true)
      assert.equal(data.sha256, ready.sha256)
      const saved = await stat(join(dir, 'workspace.zip'))
      assert.equal(saved.mode & 0o777, 0o600)
      assert.equal(saved.size, ready.sizeBytes)
      const inspection = await cli(['import', 'inspect', 'workspace.zip'], { key: null })
      assert.equal(inspection.data.source.type, 'quackback')
      assert.equal(Object.keys(ready.entityCounts).length, 12)
      for (const [key, count] of Object.entries(ready.entityCounts))
        assert.equal(inspection.data.inventory[key], count)
      await cli(['exports', 'download', id, '--out', 'workspace.zip'], { ...arch, code: 1 })
      await api('exports/' + id + '/download', { key: 'broad', status: 403 })
    }
  )
  await check(
    'A single flipped byte, expired receipt and invalid output never leave a partial archive',
    async () => {
      damageArchive(true)
      try {
        const broken = await cli(['exports', 'download', id, '--out', 'broken.zip'], {
          ...arch,
          code: 1,
        })
        assert.equal(broken.error.code, 'invalid_archive')
        await haveNoFile('broken.zip')
      } finally {
        damageArchive(false)
      }
      await sql`update export_runs set expires_at=now()-interval '1 second' where status='completed'`
      await cli(['exports', 'download', id, '--out', 'expired.zip'], { ...arch, code: 1 })
      await haveNoFile('expired.zip')
      await file('preserve.zip', 'protected')
      const r = await cli(['exports', 'workspace', '--out', 'preserve.zip', '--yes'], denied)
      assert.equal(r.error.code, 'file_exists')
      assert.equal(await readFile(join(dir, 'preserve.zip'), 'utf8'), 'protected')
    }
  )
  await check(
    'One-step command polls the actual export queue and stores one checked copy',
    async () => {
      const worker = async () => {
        const until = Date.now() + 14000
        do {
          const [row] = await sql`select 1 from job_queue where queue='export' and status='pending'`
          if (row) return processArchive()
          await new Promise((done) => setTimeout(done, 125))
        } while (Date.now() < until)
        throw Error('No pending export to process')
      }
      const [request, job] = await Promise.allSettled([cli(workspace, acting), worker()])
      if (request.status === 'rejected') throw request.reason
      if (job.status === 'rejected') throw job.reason
      assert.equal(request.value.data.checksumVerified, true)
      id = request.value.data.id
    }
  )
  await check(
    'Removing only private-note access immediately blocks a previously authorized ZIP download',
    async () => {
      await sql`insert into roles(id,key,name) values(gen_random_uuid(),'restricted_export','No internal notes')`
      await sql`insert into role_permissions(id,role_id,permission_id)
     select gen_random_uuid(),r.id,p.id from roles r cross join permissions p where r.key='restricted_export' and p.key<>'comment.view_private'`
      await sql`insert into principal_role_assignments(id,principal_id,role_id)
    select gen_random_uuid(),p.id,r.id from principal p cross join roles r where p.type='user' and p.role='admin' and r.key='restricted_export'`
      await api('exports/' + id + '/download', { key: 'archivist', status: 403 })
      await api('exports/' + id, { key: 'exporter', status: 403 })
      await cli(['exports', 'download', id, '--out', 'denied.zip'], denied)
      await haveNoFile('denied.zip')
      await cli(['access', 'explain', 'exports', 'download'], { ...arch, code: 3 })
    }
  )
}

export async function opdomains({ check, cli, api, sql }) {
  const run = async (...args) => (await cli(['domains', ...args], { key: 'hostManager' })).data
  const write = async (...args) => run(...args, '--yes')
  const domain = 'preview.example.com',
    child = 'help.' + domain
  await check(
    'Add a case-insensitive domain exactly once and inspect its DNS challenge',
    async () => {
      const first = await write('add', '--name', 'Preview.EXAMPLE.COM.')
      const second = await write('add', '--name', domain)
      assert.equal(first.name, domain)
      assert.deepEqual(second.record, first.record)
      assert.equal(first.status, 'pending')
      assert.equal(first.added, true)
      assert.match(first.record.value, /^quackback-domain-verification=/)
      assert.equal((await run('list')).filter((d) => d.name === domain).length, 1)
      assert.equal((await run('get', '--name', domain)).status, 'pending')
      assert.deepEqual(await run('sending'), [])
      assert.deepEqual(await run('sign-in'), [])
      for (const name of [
        'bad.test',
        'preview.example.com/path',
        'preview.example.com?x',
        'single',
      ]) {
        await api('domains', { method: 'POST', body: { name }, key: 'hostManager', status: 400 })
      }
    }
  )
  await check(
    'Reuse a synthetic verified parent without external DNS and keep sign-in details private',
    async () => {
      await sql`update domains set status='verified',verified_at=now() where name=${domain}`
      const record = await write('add', '--name', child)
      assert.equal(record.provenBy, 'domain')
      assert.equal((await write('verify', '--name', child)).verified, true)
      for (const key of ['hostAccess', 'hostSettings', 'automation'])
        await api('domains/sign-in', { key, status: 403 })
      await cli(['domains', 'sign-in'], { key: 'hostReader' })
    }
  )
  await check(
    'Trusted host changes require both grants and cannot displace another section or a used name',
    async () => {
      const set = ['set-section', '--section', 'help', '--hostname', child]
      for (const key of ['automation', 'hostSettings', 'hostAccess', 'admin', 'hostReader']) {
        await api('domains/sections', {
          method: 'PUT',
          body: { section: 'help', hostname: child },
          key,
          status: 403,
        })
        await api('domains/sections/verify', {
          method: 'POST',
          body: { section: 'help' },
          key,
          status: 403,
        })
      }
      assert.equal((await write(...set)).hostname, child)
      assert.equal((await run('sections')).sectionDomains.help.hostname, child)
      await cli(['domains', 'set-section', '--section', 'status', '--hostname', child, '--yes'], {
        key: 'hostManager',
        code: 1,
      })
      await api('domains', {
        method: 'DELETE',
        body: { name: child },
        key: 'hostManager',
        status: 409,
      })
      assert.equal(
        (await write('set-section', '--section', 'help', '--hostname', 'null')).hostname,
        null
      )
      await api('domains/sections/verify', {
        method: 'POST',
        body: { section: 'help' },
        key: 'hostManager',
        status: 409,
      })
      await write('remove', '--name', child)
      await write('remove', '--name', domain)
      assert.deepEqual(await run('list'), [])
    }
  )
}

export * from './administration.mjs'
export * from './integrations.mjs'
export * from './email.mjs'
export * from './portal.mjs'

export async function opsetup({ cli, check, keys, dir, origin, setupToken, api, sql }) {
  const args = [
    'workspace',
    'setup',
    '--url',
    origin,
    '--workspace-name',
    'Synthetic Space',
    '--admin-name',
    'Parker Lee',
    '--admin-email',
    'parker@example.test',
    '--out',
    'owner.key',
  ]
  const output = join(dir, 'owner.key')
  const signed = [...args, '--yes', '--with-token']
  let created
  await check(
    'Offline validation, no preexisting administrator, separate setup token and no writes after invalid authorization',
    async () => {
      const preview = await cli([...args, '--dry-run'], { key: null })
      assert.equal(preview.meta.sent, false)
      await cli(signed, { key: null, input: setupToken + 'wrong', code: 4 })
      await assert.rejects(stat(output), { code: 'ENOENT' })
      const [before] = await sql`select count(*) as total from api_keys`
      assert.equal(Number(before.total), 0)
    }
  )
  await check(
    'A fresh operator installs once and receives an exclusive private Owner workspace key',
    async () => {
      created = (await cli(signed, { key: null, input: setupToken })).data
      assert.equal(created.keyFile, 'owner.key')
      assert.equal((await stat(output)).mode & 0o777, 0o600)
      keys.admin = (await readFile(output, 'utf8')).trim()
      assert.ok(!JSON.stringify(created).includes(keys.admin))
      const status = (await cli(['auth', 'status'])).data
      assert.equal(status.identity.workspaceId, created.workspaceId)
      assert.equal(status.identity.keyKind, 'workspace')
      assert.equal(status.identity.capabilities.billingManage, false)
      await cli([
        'boards',
        'create',
        '--name',
        'Initial feedback',
        '--slug',
        'initial-feedback',
        '--yes',
      ])
    }
  )
  await check(
    'The setup token is consumed and its automation key never inherits personal authority',
    async () => {
      const result = await cli([...signed.slice(0, -3), 'second.key', '--yes', '--with-token'], {
        key: null,
        input: setupToken,
        code: 3,
      })
      assert.equal(result.error.code, 'setup_unavailable')
      await assert.rejects(stat(join(dir, 'second.key')), { code: 'ENOENT' })
      for (const path of ['billing', 'profile', 'exports', 'roles'])
        await api(path, { status: 403 })
      const [after] = await sql`select count(*) as total from api_keys`
      assert.equal(Number(after.total), 1)
    }
  )
}

export async function cloudowner({ check, cli, api, file, sql }) {
  const owned = async () => (await cli(['workspace', 'owned'], { key: 'owner' })).data
  await check(
    'The owner sees ordinary addresses with no sign-in path, query or token',
    async () => {
      for (const key of ['admin', 'billing', 'automation', 'manageSettings'])
        await api('workspace/owned', { key, status: 403 })
      assert.deepEqual(await owned(), [
        { instanceId: 'ws-2', displayName: 'South', origin: 'https://south.example.test' },
        { instanceId: 'ws-3', displayName: 'North', origin: null },
      ])
    }
  )
  await check(
    'An ownership change and lost email verification immediately hide the other workspaces',
    async () => {
      await file('mode', 'not-owner')
      assert.deepEqual(await owned(), [])
      await file('mode', 'owner')
      await sql`update "user" set email_verified=false where email='cloudowner@example.test'`
      assert.deepEqual(await owned(), [])
    }
  )
}

export async function oplaunch({ cli, check, api, origin, mail, workspaceId, sql }) {
  const key = 'launch'
  await check(
    'Self-hosting checks report the installation and expected address without credentials',
    async () => {
      const info = (await cli(['workspace', 'get'], { key: 'settings' })).data
      assert.equal(info.id, workspaceId)
      assert.equal(info.baseUrl, origin)
      assert.ok(info.install.address.ok)
      assert.equal(info.install.email, true)
      assert.equal(info.install.storage, false)
      assert.equal(info.modules.helpCenter, true)
      assert.deepEqual((await cli(['workspace', 'owned'], { key: 'admin', code: 1 })).data, null)
    }
  )
  await check(
    'Developer instructions carry the public snippet, activate Messenger and require a personal sender',
    async () => {
      const code = async () => (await cli(['widget', 'snippet'], { key: 'settings' })).data
      const before = await code()
      assert.ok(before.snippet.includes(origin))
      const email = 'builder@example.test'
      for (const key of ['admin', 'settings', 'automation'])
        await api('widget/instructions', { method: 'POST', key, body: { email }, status: 403 })
      assert.equal(mail.length, 0)
      assert.equal(before.enabled, false)
      const denied = await cli(['widget', 'send-instructions', '--email', email, '--yes'], {
        key,
        code: 1,
      })
      assert.equal(denied.error.serverCode, 'SUPPORT_DISABLED')
      assert.match(denied.error.hint, /settings plan modules/)
      assert.equal(mail.length, 0)
      await sql`UPDATE settings SET feature_flags='{"supportInbox":true}'`
      const sent = (await cli(['widget', 'send-instructions', '--email', email, '--yes'], { key }))
        .data
      assert.equal(sent.sent, true)
      assert.equal((await code()).enabled, true)
      assert.deepEqual(
        mail.flatMap((m) => m.to),
        [email]
      )
    }
  )
}

export async function oprunlog({ cli, check, api }) {
  const key = 'audit'
  const read = async (...args) => (await cli(['import', 'history', '--all', ...args], { key })).data
  await check(
    'History is private to the credential. An admin audit grant unlocks aggregate workspace history',
    async () => {
      const mine = await read()
      assert.equal(mine.length, 147)
      assert.ok(mine.every((row) => row.mine))
      const all = await read('--view', 'workspace')
      assert.equal(all.length, 221)
      assert.equal(new Set(all.map((r) => r.id)).size, 221)
      assert.ok(all.every((r) => !r.reviewed && r.status === 'failed'))
      assert.doesNotMatch(JSON.stringify(all), /private-import|private-row|fileName|errorReport/)
      const foreign = all.find((r) => !r.mine)
      await api('imports/runs?cursor=' + foreign.id, { key, status: 400 })
      for (const key of ['settings', 'automation'])
        await api('imports/runs?view=workspace', { key, status: 403 })
      assert.equal((await cli(['import', 'history'], { key: 'automation' })).data.length, 0)
    }
  )
}

export async function opcheck({ cli, check, sql }) {
  const explain = async (key, code, ...command) =>
    (await cli(['access', 'explain', ...command], { key, code })).data
  await check(
    'One read of access requirements distinguishes scoped, conditional and denied commands',
    async () => {
      const list = async (key, ...args) =>
        (await cli(['access', 'commands', ...args], { key })).data
      const current = await list('access')
      assert.ok(current.length > 500)
      assert.equal(new Set(current.map((c) => c.command)).size, current.length)
      assert.ok(
        !current.some(
          (c) =>
            c.command === 'workspace setup' ||
            c.command.startsWith('api ') ||
            c.effect === 'offline'
        )
      )
      assert.equal(current.find((c) => c.command === 'roles create').status, 'eligible')
      assert.equal(current.find((c) => c.command === 'billing upgrade').status, 'denied')
      assert.deepEqual(current.find((c) => c.command === 'billing upgrade').missing, [
        'write:billing',
      ])
      assert.match(
        current.find((c) => c.command === 'billing upgrade').restriction,
        /Cloud billing is unavailable/
      )
      assert.equal(current.find((c) => c.command === 'roles create').restriction, null)
      const only = await list('access', '--search', 'roles', '--status', 'eligible')
      assert.ok(only.length && only.every((c) => c.status === 'eligible'))
      assert.ok(only.some((c) => c.command === 'roles create'))
      const legacy = await list('admin')
      for (const row of legacy.filter(
        (row) => row.command.startsWith('billing ') || row.command.startsWith('exports ')
      ))
        assert.equal(row.status, 'denied')
      await cli(['access', 'commands', '--status', 'ok'], { key: null, code: 2 })
    }
  )
  await check(
    'Access can be evaluated for an exact settings area or import target without applying anything',
    async () => {
      assert.equal((await explain('observe', 0, 'settings', 'get', 'changelog')).status, 'eligible')
      assert.equal((await explain('observe', 3, 'settings', 'plan')).status, 'denied')
      assert.equal((await explain('settingsOnly', 0, 'settings', 'apply')).status, 'conditional')
      assert.equal(
        (await explain('settingsOnly', 0, 'settings', 'apply', 'modules')).status,
        'eligible'
      )
      assert.equal(
        (await explain('settingsOnly', 3, 'settings', 'apply', 'changelog')).scope,
        'write:settings + write:changelog'
      )
      assert.equal((await explain('docs', 0, 'settings', 'undo', 'help_center')).status, 'eligible')
      assert.equal((await explain('docs', 0, 'import', 'plan', 'website')).status, 'eligible')
      assert.equal((await explain('docs', 0, 'import', 'apply', 'articles')).status, 'eligible')
      assert.equal((await explain('docs', 3, 'import', 'plan', 'posts')).status, 'denied')
      assert.equal((await explain('admin', 0, 'import', 'apply', 'posts')).status, 'conditional')
      await cli(['access', 'explain', 'settings', 'plan', 'unknown'], { key: null, code: 2 })
      await cli(['access', 'explain', 'billing', 'upgrade', 'posts'], { key: null, code: 2 })
      const [row] =
        await sql`select (select count(*) from import_runs)+(select count(*) from audit_log where event_type='settings.applied') as n`
      assert.equal(Number(row.n), 0)
    }
  )
}
export * from './support.mjs'
