import { strict as assert } from 'node:assert'
import { test, before } from 'node:test'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { id, prefixes, examples, request } from './operation-inputs.mjs'
import { sandbox } from './helpers.mjs'

// Build the same registry as the installed executable, without starting a fresh
// Node process for every parser combination. The workspace suite separately
// runs the packed executable against PostgreSQL and the production HTTP server.
let registry, specs, cli, file
before(async (t) => {
  const env = await sandbox(t)
  ;({ cli, file } = env)
  const path = join(env.cwd, 'registry.mjs')
  await build({
    stdin: {
      contents:
        "export { Command } from 'commander'; export {commands} from './commands'; export {install} from './registry'; export {catalog,inputs,pathNames} from './api/catalog'; export { operation, listForDetail } from './api/contract';",
      resolveDir: dirname(fileURLToPath(new URL('../src/index.ts', import.meta.url))),
      loader: 'ts',
    },
    banner: {
      js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url)",
    },
    platform: 'node',
    target: 'node22.13',
    format: 'esm',
    bundle: true,
    outfile: path,
  })
  registry = await import(pathToFileURL(path))
  specs = registry.commands(new registry.Command('quackback'))
})
test('the calling key can be revoked directly with api delete', async () => {
  const { data: entry } = await invoke(['api', 'describe', 'delete', '/me/key'])
  assert.equal(entry.command, 'api delete')
  assert.equal(entry.acceptsDirectCall, true)
  assert.equal(entry.scope, null)
  assert.equal(entry.permission, null)
  assert.equal(entry.effect, 'write')
})

test('route parameters only allow dots in purpose identifiers', () => {
  const { operation } = registry
  assert.equal(operation('GET', '/posts/post_123'), 'GET /posts/{postId}')
  for (const value of ['..', 'a.b', '%2e'])
    assert.throws(() => operation('GET', '/posts/' + value), { code: 'unsupported_operation' })
  assert.equal(
    operation('PATCH', '/settings/email/switches/posts.updates'),
    'PATCH /settings/email/switches/{purposeId}'
  )
})

async function invoke(args) {
  const root = new registry.Command('quackback')
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} })
  let result
  registry.install(
    root,
    specs,
    (r) => {
      result = r
    },
    args[0]
  )
  await root.parseAsync(args, { from: 'user' })
  return result
}

test('every suggested list is an available read with no required argument', () => {
  const suggested = new Set()
  for (const entry of registry.catalog.values()) {
    const list = registry.listForDetail(entry)
    if (!list) continue
    const spec = specs.find((s) => s.path === list)
    assert.equal(spec?.effect, 'read', list)
    assert.ok(!spec.args, list)
    assert.equal(entry.method, 'GET')
    suggested.add(list)
  }
  for (const name of ['articles', 'posts', 'boards', 'tickets', 'members'])
    assert.ok(suggested.has(name + ' list'), name)
  assert.equal(registry.listForDetail({ effect: 'read', command: 'private get' }), undefined)
  assert.equal(registry.listForDetail({ effect: 'write', command: 'posts get' }), undefined)
})

test('all import guides distinguish a transfer from an archive or an inventory', async () => {
  const all = await invoke(['import', 'sources'])
  const tested = {}
  for (const entry of all.data) {
    const { data, human, meta } = await invoke(['guide', 'import', entry.id])
    assert.equal(meta.offline, true)
    assert.equal(data.id, entry.id)
    if (entry.id !== 'mintlify') assert.doesNotMatch(human, /mintlify\.com/i, entry.id)
    if (entry.id === 'research')
      assert.match(
        data.check,
        /original archive unchanged.*approved observations.*separate CSV.*redactions/
      )
    if (data.support !== 'guide') continue
    assert.equal(data.transfer, null)
    assert.equal(meta.next, null)
    assert.ok(data.guidance && human.includes(data.guidance), data.id)
    assert.match(human, /Guide only\. The CLI does not import this source\./)
    if (data.id === 'zendesk-support') {
      assert.match(human, /Save the final export cursor so you can continue/)
      assert.match(human, /tickets created or updated between the last export and the switch/)
    }
    if (data.id === 'changelog') assert.doesNotMatch(human, /connect to the service/)
    assert.ok(human.indexOf(data.guidance) < human.indexOf('Archive  '), data.id)
    assert.doesNotMatch(human, /mapped CSV, Markdown or HTML|quackback import (plan|apply)/)
    const rule = {
      'Support history': /private notes.*original archive.*Do not convert/,
      'Customers and companies':
        /cannot create customer accounts.*local inventory.*guide import people/,
      'Changelog and release history': /cannot recreate release history.*drafts/,
      'Status pages and incidents': /cannot recreate incident history.*timeline/,
    }[data.group]
    if (rule) {
      tested[data.group] = (tested[data.group] ?? 0) + 1
      assert.match(data.guidance, rule)
      assert.doesNotMatch(human, /guide import csv|before applying|Import as drafts/)
    }
    for (const [, name] of data.guidance.matchAll(/quackback guide import ([a-z-]+)/g))
      assert.equal(all.data.find((s) => s.id === name)?.support, 'inspect')
  }
  assert.deepEqual(tested, {
    'Support history': 10,
    'Customers and companies': 4,
    'Changelog and release history': 7,
    'Status pages and incidents': 4,
  })
})

test('a roadmap column must use the serialized ID, even for a local preview', async () => {
  for (const prefix of ['roadmap_column', 'roadmap', 'board']) {
    await assert.rejects(
      () => invoke(['roadmaps', 'remove-column', id('roadmap'), id(prefix), '--dry-run']),
      (e) => e.code === 'invalid_usage'
    )
  }
})

test('a column returned by the server works in the update and remove commands', async () => {
  const roadmap = id('roadmap')
  const column = id('roadmap_col')
  const path = '/api/v1/roadmaps/' + roadmap + '/columns/' + column
  for (const [command, method, flags] of [
    ['update-column', 'PATCH', ['--name', 'Reviewed']],
    ['remove-column', 'DELETE', []],
  ]) {
    const preview = await invoke(['roadmaps', command, roadmap, column, ...flags, '--dry-run'])
    assert.equal(preview.meta.sent, false)
    assert.equal(preview.data.method, method)
    assert.equal(preview.data.path, path)
  }
})

test('the command catalog has unique paths, discoverable arguments, no option collisions and an exact policy per operation', async () => {
  const all = await cli(['commands', '--json'])
  assert.equal(new Set(specs.map((s) => s.path)).size, specs.length)
  assert.equal(all.data.length, specs.length)
  for (const spec of specs) {
    assert.ok(spec.example.startsWith('quackback ' + spec.path), spec.path)
    const flags = (spec.options ?? []).map(([flag]) => flag.split(' ')[0])
    assert.equal(new Set(flags).size, flags.length, spec.path)
    for (const flag of ['--json', '--human', '--version', '--profile', '--no-input', '--help'])
      assert.ok(!flags.includes(flag), spec.path + ' ' + flag)
  }
  const list = (await cli(['api', 'list'])).data
  assert.equal(list.length, registry.catalog.size)
  for (const row of list) {
    const key = row.method + ' ' + row.path
    const spec = specs.find((s) => s.path === row.command)
    assert.ok(spec, key + ' ' + row.command)
    const description = (await invoke(['api', 'describe', row.method, row.path])).data
    assert.equal(description.key, key)
    assert.equal(row.permission, description.permission)
    assert.equal(row.scope, description.scope)
    assert.equal(row.dedicated, !description.acceptsDirectCall)
    if (row.method === 'GET') assert.equal(row.effect, 'read')
    else assert.ok(['write', 'stage'].includes(row.effect))
  }
})

test('search ranks every exact command first, including opposite actions and reversed paths', async () => {
  const discovery = specs.find((s) => s.path === 'commands')
  const missed = []
  for (const { path } of specs) {
    for (const search of new Set([path, path.replaceAll('-', ' ')])) {
      const { data } = await discovery.run([], { search })
      const first = data[0]?.path.join(' ')
      if (first !== path) missed.push({ path, search, first })
    }
  }
  assert.deepEqual(missed, [])
})

test('task search distinguishes short names and points to the requested action', async () => {
  const examples = [
    ['Quackback Integrations Connect', 'integrations connect'],
    ['log in', 'auth login'],
    ['sign in', 'auth login'],
    ['sign in methods', 'identity methods'],
    ['sign in domains', 'domains sign-in'],
    ['email log in last 50', 'email log'],
    ['sign out', 'auth logout'],
    ['email log', 'email log'],
    ['AI', 'ai tools'],
    ['AI assistant', 'agent get'],
    ['switch workspace', 'auth switch'],
    ['whoami', 'auth status'],
    ['set up self hosting', 'workspace setup'],
    ['what can my key do?', 'access commands'],
    ['check subscription', 'billing status'],
    ['check status', 'auth status'],
    ['edit a help article', 'articles update'],
    ['edit post', 'posts update'],
    ['export', 'exports workspace'],
    ['export posts', 'posts list'],
    ['add a private ticket note', 'tickets note'],
    ['close a ticket', 'tickets resolve'],
    ['create ticket', 'tickets create'],
    ['create post', 'posts create'],
    ['create company', 'companies create'],
    ['delete company', 'companies delete'],
    ['edit company', 'companies update'],
    ['create category', 'categories create'],
    ['create status', 'statuses create'],
    ['make a segment', 'segments create'],
    ['connect Make', 'integrations catalog'],
    ['connect Segment', 'integrations catalog'],
    ['show me how to create a ticket', 'tickets create'],
    ['show me how to publish an article', 'articles publish'],
    ['show me how to delete a post', 'posts delete'],
    ['create a ticket type', 'ticket-types create'],
    ['create incident template', 'incident-templates create'],
    ['list user tags', 'user-tags list'],
    ['show me my boards', 'boards list'],
    ['show me my exports', 'exports list'],
    ['show me my user tags', 'user-tags list'],
    ['show me my auth', 'auth list'],
    ['show unread tickets', 'inbox list'],
    ['show unread conversations', 'inbox list'],
    ['ticket-statuses list', 'tickets statuses'],
    ['ban user', 'users block'],
    ['label conversation', 'conversations add-tag'],
    ['publish draft release', 'changelog update'],
    ['update settings', 'settings plan'],
    ['test a workflow', 'workflows preview'],
    ['find a user by email', 'users list'],
    ['connect Slack', 'integrations catalog'],
    ['connect GitLab', 'integrations catalog'],
    ['disconnect Slack', 'integrations list'],
    ['list unread conversations', 'inbox list'],
    ['unreadCount', 'inbox list'],
    ['--write-map', 'import inspect'],
    ['write-map', 'import inspect'],
    ['read:billing', 'billing status'],
  ]
  for (const [query, expected] of examples) {
    const result = await invoke(['commands', '--search', query])
    assert.equal(result.data[0]?.path.join(' '), expected, query)
    assert.ok(result.data.length <= 5)
    assert.ok(result.meta.matches >= result.data.length)
  }
  for (const query of ['--dry-run', 'dry-run']) {
    const result = await invoke(['commands', '--search', query])
    assert.ok(result.meta.matches > 0, query)
  }
  const ai = await invoke(['commands', '--search', 'ai'])
  assert.ok(!ai.data.some(({ path }) => ['email', 'maintenance'].includes(path[0])))
  const publish = await invoke(['commands', '--search', 'publish draft release'])
  assert.ok(!publish.data.some(({ path }) => path[1] === 'unpublish'))
  const unknown = await invoke(['commands', '--search', 'invoice no-such-task'])
  assert.equal(unknown.meta.matches, 0)
})

test('every registered operation can be resolved to a concrete path, validated offline or directed to its reviewed workflow', async () => {
  const upload = await file('doc.pdf', 'fake test bytes')
  const failed = []
  for (const ep of registry.catalog.values()) {
    try {
      const { args, path, query, body } = request(ep)
      const generic = ['api', ep.method.toLowerCase(), '/api/v1' + path, '--dry-run']
      if (ep.dedicated) {
        await assert.rejects(
          () => invoke(generic),
          (e) => e.code === 'invalid_usage' && e.message.includes(ep.dedicated)
        )
        continue
      }
      const fileArgs = ep.binary ? ['--file', upload] : []
      if (Object.keys(query).length) generic.push('--query', JSON.stringify(query))
      const payload = JSON.stringify(body)
      if (ep.privateInput) {
        assert.ok(!registry.inputs(ep).some((i) => i.source === 'body'))
        for (const cmd of [generic, [...ep.command.split(' '), ...args, '--dry-run']]) {
          await assert.rejects(
            () => invoke([...cmd, '--data', payload]),
            (e) =>
              e.code === 'invalid_usage' &&
              e.message.includes('--data @file') &&
              !e.message.includes('synthetic-only')
          )
        }
        fileArgs.push(
          '--data',
          '@' + (await file('private-' + ep.command.replaceAll(' ', '-') + '.json', payload))
        )
      } else if (Object.keys(body).length) generic.push('--data', payload)
      const { meta, data } = await invoke([...generic, ...fileArgs])
      assert.equal(meta.sent, false)
      assert.equal(meta.offline, true)
      assert.equal(data.method, ep.method)
      assert.equal(data.path, '/api/v1' + path)
      if (ep.command) {
        const flags = []
        for (const opt of registry.inputs(ep)) {
          const fields = opt.source === 'query' ? query : body
          if (!Object.hasOwn(fields, opt.name)) continue
          const value = fields[opt.name]
          flags.push('--' + opt.flag, typeof value === 'string' ? value : JSON.stringify(value))
        }
        const named = await invoke([
          ...ep.command.split(' '),
          ...args,
          ...flags,
          ...fileArgs,
          '--dry-run',
        ])
        assert.equal(named.meta.sent, false)
        assert.deepEqual(named.data, data)
        assert.equal(named.meta.permission, ep.permission)
      }
    } catch (e) {
      failed.push([ep.key, e.message])
    }
  }
  assert.deepEqual(failed, [])
})

test('protected mutations, invalid path types, malformed input and option collisions fail before connecting', async () => {
  const board = id('board')
  const post = id('post')
  for (const args of [
    ['api', 'get', 'https://example.test/api/v1/posts'],
    ['api', 'get', '//posts'],
    ['api', 'get', '/posts?limit=4'],
    ['api', 'get', '/posts#x'],
    ['api', 'get', '/posts/..'],
    ['api', 'get', '/me/'],
    ['api', 'get', '/admin'],
    ['api', 'get', '/posts/' + board],
    ['api', 'get', '/api/v1/auth/session'],
    ['api', 'post', '/billing/changes', '--yes'],
    ['api', 'patch', '/settings/messenger', '--data', '{"enabled":true}', '--yes'],
    [
      'posts',
      'create',
      '--title',
      'Title',
      '--data',
      JSON.stringify({ boardId: board, title: 'Duplicate' }),
    ],
    ['posts', 'create', '--title', 'One', '--board', post],
    ['posts', 'create', '--title', 'One'],
    ['posts', 'update', post],
    ['posts', 'update', post, '--data', '{"unknown":true}'],
    ['posts', 'create', '--data', '{"__proto__":{"value":true}}'],
    ['api', 'get', '/posts', '--query', '{"debug":true}'],
    ['tickets', 'list', '--status-category', 'bad'],
    ['tickets', 'list', '--company', post],
    ['settings', 'plan', 'messenger', '--data', '{"themeMode":"dark"}', '--out', 'new.json'],
    ['api', 'get', '/boards', '--all'],
    ['api', 'delete', '/posts/' + post, '--dry-run', '--yes'],
    ['conversations', 'assign', id('conversation')],
    ['tickets', 'assign', id('ticket'), '--unassign', '--to', id('principal')],
    ['webhooks', 'create', '--data', '{not json}'],
  ])
    await assert.rejects(
      () => invoke(args),
      (e) => e.code === 'invalid_usage',
      args[0] + ' ' + args[1]
    )
})

test('nested workflow messages are validated from local schemas before dispatch', async () => {
  const args = [
    'workflows',
    'create',
    '--name',
    'Welcome',
    '--trigger-type',
    'conversation.created',
    '--class',
    'customer_facing',
    '--dry-run',
  ]
  const msg = { type: 'text', text: 'Private message' }
  const graph = {
    nodes: [
      { id: 't', type: 'trigger' },
      {
        id: 'm',
        type: 'message',
        body: { type: 'doc', content: [{ type: 'paragraph', content: [msg] }] },
      },
    ],
    edges: [{ from: 't', to: 'm' }],
  }
  const preview = () => invoke([...args, '--graph', JSON.stringify(graph)])
  const result = await preview()
  assert.equal(result.meta.sent, false)
  assert.ok(!JSON.stringify(result).includes(msg.text))
  msg.text = 123
  await assert.rejects(preview, (e) => e.code === 'invalid_usage')
  msg.text = 'Hello'
  graph.edges[0].to = 'missing'
  await assert.rejects(preview, (e) => e.code === 'invalid_usage')
  graph.edges[0].to = 'm'
  graph.nodes.push(graph.nodes[0])
  await assert.rejects(preview, (e) => e.code === 'invalid_usage')
  await assert.rejects(
    () => invoke(['sla', 'create', '--name', 'Help', '--dry-run']),
    (e) => e.code === 'invalid_usage'
  )
})

test('published examples resolve to runnable, offline requests with real flag spellings', async () => {
  const variables = {
    conversationTagId: id('conversation_tag'),
    postStatusId: id('post_status'),
    principalId: id('principal'),
    canonicalPostId: id('post'),
    externalId: 'ext-1',
    integrationType: 'github',
    text: 'Example text',
  }
  const upload = await file('example.pdf', 'A short test note.')
  const issues = []
  for (const spec of specs) {
    if (!spec.operation) continue
    const ep = registry.catalog.get(spec.operation)
    if (ep.dedicated) continue
    try {
      const args = spec.example
        .match(/"[^"]*"|'[^']*'|[^\s]+/g)
        .slice(1)
        .map((token) => token.replace(/^['"]|['"]$/g, ''))
        .filter((t) => t !== '--json')
      if (!args.includes('--dry-run')) args.push('--dry-run')
      for (let i = 0; i < args.length; i++) {
        if (args[i].startsWith('$')) {
          const key = args[i]
            .slice(1)
            .toLowerCase()
            .replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
            .replace(/Ids$/, 'Id')
          args[i] = variables[key] ?? (prefixes[key] ? id(prefixes[key]) : examples[key])
          assert.ok(args[i], 'Missing example variable ' + key)
        }
        if (args[i] === '--file')
          args[++i] = spec.example.includes('subscribers.csv')
            ? await file('example.csv', 'Email\nuser@example.test\n')
            : upload
        if (args[i] === '--data') {
          const body = request(ep).body
          if (args[i + 1].startsWith('@'))
            args[++i] =
              '@' +
              (await file('body-' + spec.path.replaceAll(' ', '-') + '.json', JSON.stringify(body)))
        }
      }
      const result = await invoke(args)
      assert.equal(result.meta.sent, false)
    } catch (e) {
      issues.push([spec.path, e.message])
    }
  }
  assert.deepEqual(issues, [])
})

test('subscriber CSV previews report duplicates without disclosing addresses or adjacent columns', async () => {
  const csv = await file(
    'valid.csv',
    '\ufeffName,Email\r\n"Lee, Jo",jo@example.test\r\n"Smith, Jo", JO@example.test\r\n'
  )
  for (const cmd of [
    ['status-subscribers', 'import'],
    ['changelog', 'import-subscribers'],
  ]) {
    const req = [...cmd, '--dry-run', '--file', csv]
    const preview = await invoke([...req, '--consent'])
    assert.equal(preview.data.records, 2)
    assert.equal(preview.data.uniqueAddresses, 1)
    assert.doesNotMatch(JSON.stringify(preview), /@example|Smith|Lee,/i)
    await assert.rejects(
      () => invoke(req),
      (e) => e.code === 'invalid_usage'
    )
    for (const [i, text] of [
      '',
      'Email\n',
      'Email,EMAIL\nx,y',
      'One\na@example.test',
      'Email\nbad',
      'Email\n"a@example.test',
      'Email,Other\na@example.test',
      'Email\n' + 'a@example.test\n'.repeat(5001),
    ].entries()) {
      const path = await file('invalid-subs-' + i + '.csv', text)
      await assert.rejects(
        () => invoke([...cmd, '--file', path, '--consent', '--dry-run']),
        (e) => e.code === 'invalid_usage' && !e.message.includes('@example')
      )
    }
  }
})

test('named query flags use literal terms. Generic api takes JSON', async () => {
  for (const query of ['maintenance window', '@do-not-open', '-']) {
    const named = await invoke(['incidents', 'linkable', '--query', query, '--dry-run'])
    const raw = await invoke([
      'api',
      'get',
      '/status/incidents/linkable',
      '--query',
      JSON.stringify({ query }),
      '--dry-run',
    ])
    assert.deepEqual(named.data, raw.data)
    assert.deepEqual(named.data.queryFields, ['query'])
  }
})
