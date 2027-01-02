import { strict as assert } from 'node:assert'
import test from 'node:test'
import { chmod } from 'node:fs/promises'
import { dirname } from 'node:path'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const secret = 'Private sample body'
const size = (text) => `[text, ${text.length} characters]`
const article = id('article')
const entry = id('changelog')
const future = '2099-01-01T00:00:00Z'
const past = '2001-01-01T00:00:00Z'
const patch = ['articles', 'update', article]
const raw = ['api', 'patch', '/help-center/articles/' + article, '--data']

async function workspace(t) {
  const { cli } = await sandbox(t)
  const { calls, env, origin } = await mock(t, ({ method, url, body }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          principalId: id('principal'),
          scopePrincipalId: null,
          scopes: [
            'read:chat',
            'write:chat',
            'write:article',
            'write:feedback',
            'write:changelog',
            'write:access',
          ],
          keyKind: 'personal',
          capabilities: { changelogDelivery: true, articleManage: true },
        },
      })
    if (method === 'PATCH' && url.pathname === '/api/v1/changelog/' + entry)
      return send({ data: { id: entry, publishedAt: body.publishedAt } })
    return send({ error: { code: 'UNEXPECTED' } }, 400)
  })
  return {
    calls,
    json: (args, code = 0) => cli([...args, '--json'], { env, code }),
    human: (args) => cli([...args, '--human', '--no-input'], { env, code: 3 }),
    decline: (args) =>
      cli([...args, '--human'], {
        code: 3,
        env: {
          ...env,
          NODE_OPTIONS: '--import=' + new URL('./login-terminal.mjs', import.meta.url).href,
          LOGIN_TEST_ORIGIN: origin,
          LOGIN_TEST_ANSWERS: '["no"]',
        },
      }),
  }
}

test('future article timestamps are refused before login for flags, data and raw API', async (t) => {
  const { calls, json } = await workspace(t)
  for (const args of [
    [...patch, '--published-at', future],
    [...patch, '--data', JSON.stringify({ publishedAt: future, content: secret })],
    [...raw, JSON.stringify({ publishedAt: future })],
  ]) {
    for (const flag of ['--dry-run', '--yes']) {
      const result = await json([...args, flag], 2)
      assert.equal(result.error.code, 'invalid_usage')
      assert.match(result.error.message, /articles cannot be scheduled/i)
      assert.match(result.error.message, /quackback articles publish/)
      assert.ok(!JSON.stringify(result).includes(secret))
    }
  }
  assert.equal(calls.length, 0)
})

test('release dates still schedule changelog entries and survive --yes', async (t) => {
  const { calls, json } = await workspace(t)
  const args = ['changelog', 'update', entry, '--published-at', future, '--notify', 'false']
  const preview = await json([...args, '--dry-run'])
  assert.match(preview.data.warnings.join(' '), /schedule/i)
  assert.match(preview.data.warnings.join(' '), /email and in-app notifications are off/)
  assert.match(preview.data.warnings.join(' '), /webhooks.*changelog\.published.*will not run/i)
  const notify = await json([...args.slice(0, -1), 'true', '--dry-run'])
  assert.match(notify.data.warnings.join(' '), /schedule.*may receive email and in-app/)
  assert.match(notify.data.warnings.join(' '), /webhooks.*changelog\.published.*may run/i)
  const raw = await json([
    'api',
    'patch',
    '/changelog/' + entry,
    '--data',
    JSON.stringify({ publishedAt: future, notify: false }),
    '--dry-run',
  ])
  assert.deepEqual(raw.data.warnings, preview.data.warnings)
  const now = await json([
    'changelog',
    'create',
    '--title',
    'Changes',
    '--content',
    secret,
    '--published-at',
    past,
    '--notify',
    'true',
    '--dry-run',
  ])
  assert.match(now.data.warnings.join(' '), /publish.*immediately.*may receive email/i)
  assert.equal(now.data.body.publishedAt, past)
  assert.equal(now.data.body.content, size(secret))
  assert.ok(!JSON.stringify(now).includes(secret))
  const stop = await json(['changelog', 'unpublish', entry, '--dry-run'])
  assert.match(stop.data.warnings.join(' '), /unpublish/)
  assert.equal(calls.length, 0)
  await json([...args, '--yes'])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].body, { publishedAt: future, notify: false })
})

test('conversation cards and private suggestions disclose different effects', async (t) => {
  const { calls, json } = await workspace(t)
  const review = async (action, ...args) => {
    const preview = await json(['conversations', action, id('conversation'), ...args, '--dry-run'])
    assert.ok(!JSON.stringify(preview.data.warnings).includes(secret))
    return preview.data.warnings.join(' ')
  }
  const post = ['--post-id', id('post')]
  const fields = ['--board', id('board'), '--title', secret]
  assert.match(await review('share-post', ...post), /card to the customer/)
  assert.match(await review('track', ...post), /votes.*behalf.*confirmation card/)
  assert.match(await review('create-post', ...fields), /publishes.*subscribes.*confirmation card/)
  const suggestion = await review('suggest-post', ...fields)
  assert.match(suggestion, /private suggestion to the team/)
  assert.doesNotMatch(suggestion, /customer|publish/)
  const archive = await json(['labels', 'archive', id('conversation_tag'), '--dry-run'])
  assert.match(archive.data.warnings.join(' '), /quackback labels restore/)
  assert.doesNotMatch(archive.data.warnings.join(' '), /irreversible/)
  assert.equal(calls.length, 0)
})

test('previews distinguish restorable items, workflow changes and recovery windows', async (t) => {
  const { calls, json } = await workspace(t)
  for (const [group, action, prefix, effect] of [
    ['ticket-types', 'archive', 'ticket_type', /keeps its history.*ticket-types restore/],
    ['sla', 'archive', 'sla_policy', /live workflows.*sla restore.*reconnect/],
    ['downtimes', 'restore', 'status_downtime', /reverses the dismissal.*automatically/],
    ['articles', 'delete', 'article', /recovery window/],
    ['categories', 'delete', 'kb_category', /recovery window/],
  ]) {
    const preview = await json([group, action, id(prefix), '--dry-run'])
    assert.match(preview.data.warnings.join(' '), effect)
    assert.doesNotMatch(preview.data.warnings.join(' '), /irreversible/)
  }
  assert.equal(calls.length, 0)
})

test('translation updates preserve visibility and website defaults depend on the input', async (t) => {
  const { calls, json } = await workspace(t)
  const update = await json(['articles', 'publish-translation', article, 'fr', '--dry-run'])
  assert.match(
    update.data.warnings.join(' '),
    /Published translations stay published.*Drafts stay private/
  )
  const site = ['websites', 'add', '--data']
  const url = 'https://docs.example.org'
  const defaults = await json([...site, JSON.stringify({ url }), '--dry-run'])
  assert.match(defaults.data.warnings.join(' '), /every assistant/)
  const availability = { agent: false, copilot: true }
  const limited = await json([...site, JSON.stringify({ url, availability }), '--dry-run'])
  assert.match(limited.data.warnings.join(' '), /recurring knowledge/)
  assert.doesNotMatch(limited.data.warnings.join(' '), /every assistant|example.org/)
  assert.equal(calls.length, 0)
})

test('preview warnings and confirmation errors explain the same effects without user text', async (t) => {
  const { calls, json, decline, human } = await workspace(t)
  const batch = {
    conversationIds: [id('conversation')],
    action: { type: 'macro', macroId: id('macro') },
  }
  const examples = [
    [['conversations', 'bulk', '--data', JSON.stringify(batch)], /reply to each customer/],
    [
      ['teams', 'set-members', id('team'), '--members', id('principal')],
      /replaces every existing membership/,
    ],
    [['comments', 'create', id('post'), '--content', secret], /public to people/],
    [['tickets', 'reply', id('ticket'), '--content', secret], /visible to the customer/],
    [['labels', 'purge', id('conversation_tag')], /permanently deletes/i],
    [['articles', 'publish', article], /publish.*immediately/i],
    [[...patch, '--published-at', past], /publish.*immediately/i],
    [[...raw, '{"publishedAt":null}'], /unpublish/i],
    [
      ['posts', 'update', id('post'), '--status', id('post_status'), '--notify', 'true'],
      /Followers can receive/,
    ],
  ]
  for (const [args, expected] of examples) {
    const before = calls.length
    const preview = await json([...args, '--dry-run'])
    assert.equal(calls.length, before)
    assert.equal(preview.meta.sent, false)
    const warnings = preview.data.warnings
    assert.ok(Array.isArray(warnings), args[0])
    assert.match(warnings.join(' '), expected)
    const pending = await json(args, 3)
    assert.equal(pending.error.code, 'confirmation_required')
    assert.deepEqual(pending.error.warnings, warnings)
    const stopped = await human(args)
    const terminal = await decline(args)
    assert.ok(terminal.stderr.includes('Continue? [y/N]'))
    for (const warning of warnings) {
      assert.ok(terminal.stderr.includes(warning))
      assert.ok(stopped.stderr.includes(warning))
    }
    assert.ok(!JSON.stringify([warnings, pending, stopped, terminal]).includes(secret))
  }
  assert.ok(calls.every(({ method }) => method === 'GET'))
})

test('private comments, ordinary reads and private inputs do not gain misleading warnings', async (t) => {
  const { calls, json } = await workspace(t)
  for (const args of [
    ['comments', 'create', id('post'), '--content', secret, '--is-private', 'true'],
    ['api', 'get', '/posts'],
    [...patch, '--title', 'qb_TEST_SECRET'],
  ]) {
    const preview = await json([...args, '--dry-run'])
    assert.equal(preview.data.warnings, undefined)
    assert.doesNotMatch(JSON.stringify(preview), /Private sample body|qb_TEST_SECRET/)
  }
  const email = 'person@example.test'
  const preview = await json(['widget', 'send-instructions', '--email', email, '--dry-run'])
  assert.match(preview.data.warnings.join(' '), /email/i)
  assert.ok(!JSON.stringify(preview).includes(email))
  assert.equal(calls.length, 0)
})

const ending = 'Nothing was sent. Access was not checked.'

test('offline previews show bounded values, workspace, record and the limits of local validation', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls, origin } = await mock(t, (_, send) => send({}, 500))
  const content = 'Start ' + 'a'.repeat(500) + ' end'
  const update = ['posts', 'update', id('post')]
  const args = [...update, '--title', 'New title', '--content', content, '--dry-run']
  const { data, meta } = await cli(args, { env })
  assert.equal(meta.sent, false)
  assert.equal(data.workspace.origin, origin)
  assert.deepEqual(data.record, { postId: id('post') })
  assert.equal(data.body.title, 'New title')
  assert.equal(data.body.content, size(content))
  assert.equal(meta.notice, ending)
  const query = { limit: 3, sort: 'votes', search: secret }
  const read = await cli(['api', 'get', '/posts', '--query', JSON.stringify(query), '--dry-run'])
  assert.deepEqual(read.data.query, { limit: '3', sort: 'votes', search: size(secret) })
  assert.equal(read.data.workspace, null)
  for (const command of [args, ['tickets', 'resolve', id('ticket'), '--dry-run']]) {
    const { stdout } = await cli([...command, '--human'], { env })
    assert.ok(stdout.includes(origin))
    assert.ok(stdout.includes(command[2]))
    assert.ok(stdout.trimEnd().endsWith(ending))
    assert.ok(!stdout.includes(content.slice(0, 20)))
    assert.ok(!stdout.includes(env.QUACKBACK_API_KEY))
  }
  assert.equal(calls.length, 0)
})

test('dry runs read saved workspace metadata without retrieving a key', async (t) => {
  const { cli, file } = await sandbox(t)
  const profiles = ['first', 'second'].map((name) => ({
    name,
    origin: 'https://' + name + '.example.test',
    workspaceId: id('workspace'),
    handle: name + '-private',
  }))
  const path = await file(
    'config/quackback/profiles.json',
    JSON.stringify({ version: 1, active: 'first', profiles })
  )
  await chmod(dirname(path), 0o700)
  await chmod(path, 0o600)
  for (const { name, origin, workspaceId } of profiles) {
    const args = name === 'first' ? [] : ['--profile', name]
    const { data } = await cli(['tickets', 'reopen', id('ticket'), '--dry-run', ...args])
    assert.deepEqual(data.workspace, { profile: name, origin, workspaceId })
    assert.deepEqual(data.record, { ticketId: id('ticket') })
    assert.ok(!JSON.stringify(data).includes('-private'))
  }
})

test('private inputs stay hidden and monitor header values are never printed', async (t) => {
  const { cli } = await sandbox(t)
  const secretHeaders = [{ name: 'X-Key', value: secret }]
  const args = ['monitors', 'update', id('status_component'), '--data', '-', '--dry-run']
  const monitor = await cli(args, { input: JSON.stringify({ name: 'Home', secretHeaders }) })
  assert.equal(monitor.data.body.name, 'Home')
  assert.doesNotMatch(JSON.stringify(monitor), /Private sample body|X-Key/)
  const hook = await cli(['webhooks', 'create', '--data', '-', '--dry-run'], {
    input: JSON.stringify({ url: 'https://example.test/hidden-path', events: ['post.created'] }),
  })
  assert.equal(hook.data.body, '[hidden]')
  assert.doesNotMatch(JSON.stringify(hook), /hidden-path|post.created/)
})

test('titles and names are short, sanitised and checked for keys and addresses', async (t) => {
  const { cli } = await sandbox(t)
  for (const [title, expected] of [
    ['Basic example', 'Basic example'],
    ['Token qb_TEST', size('Token qb_TEST')],
    ['reader@example.test', size('reader@example.test')],
    ['New\n' + 'a'.repeat(170), 'New ' + 'a'.repeat(156) + '…'],
  ]) {
    const { data } = await cli(['posts', 'update', id('post'), '--title', title, '--dry-run'])
    assert.equal(data.body.title, expected)
  }
})

test('monitor previews hide even unmarked check bodies on every route', async (t) => {
  const { cli } = await sandbox(t)
  const component = id('status_component')
  const check = { method: 'POST', url: 'https://example.test/status', body: 'private payload' }
  for (const args of [
    ['monitors', 'create'],
    ['monitors', 'update', component],
    ...['components', 'services', 'monitors'].flatMap((group) => [
      ['api', 'post', '/status/' + group],
      ['api', 'patch', '/status/' + group + '/' + component],
    ]),
  ]) {
    const body = JSON.stringify({ name: 'Home', check })
    const preview = await cli([...args, '--data', body, '--dry-run'])
    assert.deepEqual(preview.data.body.check, {
      method: 'POST',
      url: 'https://example.test/…',
      body: size(check.body),
    })
    assert.doesNotMatch(JSON.stringify(preview), /private payload/)
  }
})

test('workflow webhook previews show only the destination origin', async (t) => {
  const { cli } = await sandbox(t)
  const origin = 'https://example.test:8443'
  for (const args of [
    ['workflows', 'webhook-secret'],
    ['api', 'post', '/workflows/webhook-secret'],
  ]) {
    const body = JSON.stringify({ url: origin + '/hidden-path' })
    const preview = await cli([...args, '--data', body, '--dry-run'])
    assert.equal(preview.data.body.url, origin + '/…')
    assert.doesNotMatch(JSON.stringify(preview), /hidden-path/)
  }
})

test('notes, comments, message edits and post content show only their size', async (t) => {
  const { cli } = await sandbox(t)
  for (const [group, action, prefix, text] of [
    ['tickets', 'note', 'ticket', secret],
    ['conversations', 'note', 'conversation', secret],
    ['comments', 'create', 'post', secret],
    ['messages', 'edit', 'conversation_msg', secret],
    ['posts', 'update', 'post', 'STRIPE_SECRET_KEY=made-up'],
    ['posts', 'update', 'post', '-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----'],
  ]) {
    const preview = await cli([group, action, id(prefix), '--content', text, '--dry-run'])
    assert.equal(preview.data.body.content, size(text), group)
    assert.ok(!JSON.stringify(preview).includes(text.split('\n')[0]))
  }
  const end = ['conversations', 'end', id('conversation'), '--reason', 'other']
  const { data } = await cli([...end, '--note', secret, '--dry-run'])
  assert.deepEqual(data.body, { reason: 'other', note: size(secret) })
})

test('only standalone URLs show an origin and mark omitted parts', async (t) => {
  const { cli } = await sandbox(t)
  const origin = 'https://x.example'
  const note = origin + '/path ' + secret
  const previews = []
  for (const content of [origin, origin + '/path?token=hidden', note]) {
    const args = ['posts', 'update', id('post'), '--content', content, '--dry-run']
    const { data } = await cli(args)
    previews.push(data.body.content)
  }
  assert.deepEqual(previews, [origin, origin + '/…', size(note)])
})

test('free map keys cannot expose values by borrowing declared field names', async (t) => {
  const { cli } = await sandbox(t)
  const attributes = {
    name: secret,
    title: 'https://example.test/private',
    slug: id('post'),
    date: '2025-03-21',
    time: '12:30:00Z',
    score: 42,
    emailVerified: true,
    values: [secret, true, 3],
  }
  const body = { name: 'Example', emailVerified: true, attributes }
  const args = ['users', 'update', id('principal'), '--data', JSON.stringify(body), '--dry-run']
  const { data } = await cli(args)
  assert.deepEqual(data.body, {
    name: body.name,
    emailVerified: true,
    attributes: {
      name: size(secret),
      title: size(attributes.title),
      slug: size(attributes.slug),
      date: '[date]',
      time: size(attributes.time),
      score: '[number]',
      emailVerified: '[boolean]',
      values: size(JSON.stringify(attributes.values)),
    },
  })
})

test('macro action types and referenced workflow rules stay readable', async (t) => {
  const { cli } = await sandbox(t)
  const action = { type: 'set_priority', priority: 'low' }
  const actions = Array(11).fill(action)
  const macro = await cli([
    'macros',
    'update',
    id('macro'),
    '--data',
    JSON.stringify({ actions }),
    '--dry-run',
  ])
  const audience = { all: [{ field: 'conversation.status', op: 'eq', value: secret }] }
  const workflow = {
    name: 'Triage',
    class: 'background',
    triggerType: 'conversation.created',
    triggerSettings: { audience },
  }
  const args = ['workflows', 'create', '--data', JSON.stringify(workflow), '--dry-run']
  const { data } = await cli(args)
  assert.deepEqual(data.body.triggerSettings.audience.all, [
    { field: 'conversation.status', op: 'eq', value: size(secret) },
  ])
  assert.deepEqual(macro.data.body.actions, [...actions.slice(0, 10), '…'])
})

test('a URL inside a title never shows its path or query', async (t) => {
  const { cli } = await sandbox(t)
  for (const title of [
    'https://example.test/reset?code=hidden my note',
    ' https://example.test/hidden',
  ]) {
    const args = ['posts', 'update', id('post'), '--title', title, '--dry-run']
    assert.doesNotMatch(JSON.stringify((await cli(args)).data), /hidden(?!\])/)
  }
})

test('ticket fields fit create and bulk, and a malformed change is refused', async (t) => {
  const { cli } = await sandbox(t)
  const fieldValues = { severity: 'High', count: 2, checked: true, note: null }
  const flags = ['--title', 'Export fails', '--field-values', JSON.stringify(fieldValues)]
  const created = await cli(['tickets', 'create', ...flags, '--dry-run'])
  assert.deepEqual(Object.keys(created.data.body.fieldValues), Object.keys(fieldValues))
  const set = (change, code = 0) => {
    const action = { type: 'set_field', kind: 'field', key: 'severity', value: null, ...change }
    const input = ['--ids', id('ticket'), '--action', JSON.stringify(action)]
    return cli(['tickets', 'bulk', ...input, '--dry-run'], { code })
  }
  assert.equal((await set({})).data.body.action.type, 'set_field')
  await set({ kind: 'other' }, 2)
  await set({ key: '' }, 2)
})

test('attribute values stay private even when they look like IDs, dates or URLs', async (t) => {
  const { cli } = await sandbox(t)
  const value = id('post')
  const conditions = [
    { attribute: 'name', operator: 'eq', value },
    { attribute: 'metadata_key', metadataKey: secret, operator: 'eq', value: '2025-01-01' },
  ]
  const segment = { name: 'Group', type: 'dynamic', rules: { match: 'all', conditions } }
  const actions = [
    { type: 'set_attribute', key: 'region', value: 'https://example.test/path' },
    { type: 'set_priority', priority: 'low' },
  ]
  const macro = { name: 'Reply', body: secret, actions }
  for (const [args, body] of [
    [['users', 'identify'], { email: 'reader@example.test', attributes: { area: secret } }],
    [['segments', 'create'], segment],
    [['macros', 'create'], macro],
    [['tickets', 'set-attribute', id('ticket')], { key: 'region', value }],
    [
      ['tickets', 'create'],
      { title: 'Export fails', ticketTypeId: id('ticket_type'), fieldValues: { area: secret } },
    ],
    [
      ['tickets', 'bulk'],
      { ticketIds: [id('ticket')], action: { type: 'set_field', key: 'region', value } },
    ],
  ]) {
    const preview = await cli([...args, '--data', JSON.stringify(body), '--dry-run'])
    assert.doesNotMatch(
      JSON.stringify(preview),
      /Private sample body|post_01h|2025-01-01|example.test|region/
    )
    if (body === segment)
      assert.deepEqual(preview.data.body.rules.conditions[0], {
        ...conditions[0],
        value: size(value),
      })
    if (body === macro) assert.equal(preview.data.body.actions[1].priority, 'low')
  }
})

for (const [args, asset] of [
  [
    [
      'articles',
      'create',
      '--title',
      'Start',
      '--category',
      id('kb_category'),
      '--author',
      id('principal'),
    ],
    'article-image',
  ],
  [patch, 'article-image'],
  [['changelog', 'create', '--title', 'Changes'], 'changelog-image'],
  [['changelog', 'update', entry], 'changelog-image'],
  [['changelog', 'translate', entry, 'fr', '--title', 'Changes'], 'changelog-image'],
]) {
  test(
    args.slice(0, 2).join(' ') + ' refuses local images before contacting the workspace',
    async (t) => {
      const { cli, file } = await sandbox(t)
      const { env, calls } = await mock(t, (_, send) => send({}, 400))
      await file('guide.md', '# Example\n\n![shot](./shot.png)')
      const result = await cli([...args, '--file', 'guide.md', '--yes'], { env, code: 2 })
      assert.match(result.error.message, /line 3/)
      assert.ok(result.error.message.includes('./shot.png'))
      assert.ok(result.error.message.includes('quackback assets ' + asset + ' --file'))
      assert.equal(calls.length, 0)
    }
  )
}

test('article and changelog drafts accept inline image data', async (t) => {
  const { json } = await workspace(t)
  const content = '![dot](data:image/png;base64,iVBORw0KGgo=)'
  for (const args of [patch, ['changelog', 'create', '--title', 'Changes']])
    await json([...args, '--content', content, '--dry-run'])
})

test('Markdown image validation resolves references and ignores code and external URLs', async (t) => {
  const { calls, json } = await workspace(t)
  const input = (content) => [...patch, '--data', JSON.stringify({ content }), '--dry-run']
  const examples = [
    '![image](https://example.test/x.png)',
    '![image](http://example.test/y.png)',
    '`![shot](./inline.png)`',
    '~~~md\n![shot](./block.png)\n~~~',
    '    ![shot](./indent.png)',
  ].join('\n\n')
  await json(input(examples))
  const result = await json(input('![shot][photo]\n\n[photo]: /img/shot.png'), 2)
  assert.match(result.error.message, /\/img\/shot.png/)
  assert.match(result.error.message, /line 3/)
  assert.equal(calls.length, 0)
})
