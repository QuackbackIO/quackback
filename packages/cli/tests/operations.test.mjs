import { strict as assert } from 'node:assert'
import { test, before } from 'node:test'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import manifest from '../src/api/manifest.json' with { type: 'json' }
import { id, prefixes, examples, request } from './operation-inputs.mjs'
import { mock, sandbox } from './helpers.mjs'
import { tasks, holdout, targetedActions } from './search-phrases.mjs'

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
      contents: `
        export { Command } from 'commander'
        export {commands} from './commands'
        export {install} from './registry'
        export {catalog,inputs,kinds,pathNames} from './api/catalog'
        export {prepareInputs} from './api/inputs'
        export { operation, listForDetail } from './api/contract'
        export { threadMessage } from './api/catalog'
        export { select } from './api/read'
        export { recoverWrite } from './api/recovery'
        export { Client, uncertain } from './api/client'
      `,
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
    .option('--profile <name>')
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

async function recovery(operation, changes, origin = 'https://example.test') {
  const ep =
    typeof operation === 'string'
      ? [...registry.catalog.values()].find((e) => e.command === operation)
      : operation
  const { path, body } = request(ep)
  const client = new registry.Client({ origin, key: 'synthetic-only', profile: 'work' })
  const error = registry.uncertain(path, ep.method, client.profileFlag)
  const reply = registry.threadMessage(ep)
    ? {
        key: 'attempt',
        opts: { file: await file('reply.md', 'Example') },
        named: true,
        labels: new Map([['content', '--file']]),
      }
    : undefined
  const details = await registry
    .recoverWrite(error, client, ep, path, { ...body, ...changes }, reply)
    .catch((e) => {
      assert.equal(e.code, 'outcome_unknown')
      return e.details
    })
  const { hint, checkCommand, retryCommand } = details
  if (checkCommand) {
    assert.ok(checkCommand.endsWith(' --profile work'), ep.key)
    assert.ok(hint.includes(checkCommand), ep.key)
    assert.doesNotMatch(checkCommand, /[$"{}]/, ep.key)
  }
  if (retryCommand) assert.ok(hint.includes(retryCommand), ep.key)
  for (const part of hint.split('quackback ').slice(1)) {
    const command = part.match(/^.*? --profile work\b/)?.[0]
    assert.ok(command, ep.key + ' -> ' + part)
    const args = command
      .replace('"$POST_ID"', id('post'))
      .replace('"$MONITOR_ID"', id('status_component'))
      .replace('"$CONVERSATION_ID"', id('conversation'))
      .split(' ')
    const name = args.slice(0, 2).join(' ')
    const spec = specs.find((s) => s.path === name)
    assert.ok(spec, command)
    if (checkCommand === 'quackback ' + command) assert.equal(spec.effect, 'read', command)
    const read = [...registry.catalog.values()].find((r) => (r.command ?? r.via) === name)
    assert.ok(read, command)
    const expected = request(read).args
    assert.deepEqual(args.slice(2, 2 + expected.length), expected, command)
    const index = args.indexOf('--fields')
    if (['list', 'get'].includes(args[1]) || name === 'email log') {
      assert.ok(index > 0, command)
      const fields = registry.select(spec.fields, args[index + 1])
      if (spec.fields.includes('id')) assert.equal(fields[0], 'id', command)
      for (const field of Object.keys({ ...body, ...changes })) {
        if (spec.fields.includes(field) && !read.privateFields?.includes(field))
          assert.ok(fields.includes(field), command + ' missing ' + field)
      }
    }
    if (read.via)
      await assert.rejects(invoke([...args, '--help']), { code: 'commander.helpDisplayed' })
    else assert.equal((await invoke([...args, '--dry-run'])).meta.sent, false, command)
  }
  return details
}

test('every recovery command parses offline with the selected profile', async (t) => {
  const { origin } = await mock(t, (_, send) => send({}, 403))
  let checked = 0
  let writes = 0
  for (const ep of registry.catalog.values()) {
    if (ep.effect !== 'write' || ep.dedicated) continue
    writes++
    const { checkCommand, hint } = await recovery(ep, {}, origin)
    if (checkCommand) checked++
    if (checkCommand && !registry.threadMessage(ep))
      assert.match(hint, /Retry only if you confirm it was not saved\.$/, ep.key)
    if (
      !registry.threadMessage(ep) &&
      ep.method === 'POST' &&
      ep.success.includes(201) &&
      ep.fields.includes('id')
    )
      assert.match(hint, /second record/i, ep.key)
  }
  const macro = await recovery('conversations bulk', { action: { type: 'macro' } })
  assert.match(macro.hint, /quackback conversations messages/)
  assert.ok(checked > 0)
  t.diagnostic(checked + ' of ' + writes + ' direct writes have a check')
})

const emailLog = 'email log --fields id,direction,emailType,status,createdAt'
const portalList = 'portal-invitations list --fields id,email,status,lastSentAt --all --limit 100'
const invitationList = 'invitations list --fields id,email,lastSentAt'
const conversationState = 'conversations get ' + id('conversation') + ' --fields id,status'
const incident = 'incidents get ' + id('status_incident') + ' --fields id,status,updates'

for (const [name, check, changes, advice] of [
  ['invitations create', invitationList, {}, /link.*cannot be read back/i],
  ['invitations resend', invitationList, {}, /link.*cannot be read back/i],
  ['portal-invitations create', portalList, {}, /each.*invitation ID/i],
  ['portal-invitations resend', portalList, {}, new RegExp(id('invite'))],
  ['email test', emailLog, {}, /email again.*inbox/i],
  ['email test-address', emailLog, {}, /email again.*inbox/i],
  ['widget send-instructions', null, {}, /ask the recipient/i],
  ['integrations connect', null, { sendTest: true }, /provider|destination/i],
  ['incidents retry-replies', 'incidents conversations ' + id('status_incident')],
  ['downtimes retry-replies', 'downtimes conversations ' + id('status_downtime')],
  [
    'incidents create',
    'incidents list --fields id,kind,title,status,affectedComponents,updates',
    { notifySubscribers: true },
  ],
  ['incidents update', incident, { notifySubscribers: true }],
  ['incidents update', incident, { status: 'resolved' }, /replies again.*incidents conversations/i],
  ['downtimes post', null, { notifySubscribers: true }],
  ['downtimes past-incident', null, { notifySubscribers: true }],
  [
    'maintenance create',
    'maintenance list --fields id,title,monitorIds,startsOn,startTime,durationMinutes,postOnStatusPage',
    { postOnStatusPage: true },
  ],
  [
    'changelog create',
    'changelog list --fields id,title,content,publishedAt',
    { publishedAt: '2030-01-01', notify: true },
  ],
  [
    'changelog update',
    'changelog get ' + id('changelog') + ' --fields id,title,publishedAt',
    { publishedAt: '2030-01-01', notify: true },
  ],
  ['comments create', 'comments list ' + id('post') + ' --fields id,content,replies'],
  ['messages edit', 'messages get ' + id('conversation_msg') + ' --fields id,content'],
  [
    'posts update',
    undefined,
    { statusId: id('post_status'), notifySubscribers: true },
    /posts get/,
  ],
  ['posts bulk-status', undefined, { notifySubscribers: true }, /comments list/],
  [
    'tickets create',
    'tickets list --fields id,title,type,requesterPrincipalId,createdAt',
    { type: 'customer', requesterPrincipalId: id('principal') },
    /opening message/i,
  ],
  ['tickets status', 'tickets get ' + id('ticket') + ' --fields id,status'],
  ['tickets assign', 'tickets get ' + id('ticket') + ' --fields id,assigneePrincipalId'],
  ['tickets create-issue', 'tickets issues ' + id('ticket'), { message: 'include' }, /tracker/i],
  [
    'tickets bulk',
    null,
    { action: { type: 'set_status', statusId: id('ticket_status') } },
    /email again/i,
  ],
  ['conversations status', conversationState, { status: 'closed' }],
  ['conversations end', conversationState],
  ['conversations bulk', null, { action: { type: 'close' } }, /messages in each conversation/i],
  ...['approve-post', 'reject-post', 'approve-comment', 'reject-comment'].map((action) => [
    'moderation ' + action,
    null,
  ]),
]) {
  test(
    name +
      (changes?.status === 'resolved' ? ' on resolution' : '') +
      ' warns that repeating can send again',
    async () => {
      const { checkCommand, hint } = await recovery(name, changes)
      assert.equal(checkCommand, check ? 'quackback ' + check + ' --profile work' : undefined)
      if (check) assert.ok(hint.includes(checkCommand))
      assert.match(hint, /repeat.*can send.*again/i)
      if (advice) assert.match(hint, advice)
      if (!name.startsWith('posts '))
        assert.match(hint, /Retry only if you confirm it was not saved\.$/)
    }
  )
}

for (const name of [
  'keys rotate',
  'webhooks rotate',
  'monitors rotate-ping',
  'monitors rotate-webhook',
]) {
  test(name + ' warns about both secrets without suggesting a read', async () => {
    const { checkCommand, hint } = await recovery(name)
    assert.equal(checkCommand, undefined)
    assert.match(hint, /old .*may .*stopped working/i)
    assert.match(hint, /cannot be read back/i)
    assert.match(hint, /rotate again/i)
    assert.ok(hint.includes('quackback ' + name + ' '))
  })
}

for (const [name, advice] of [
  ['widget rotate-secret', /old .*may .*stopped working.*current secret.*rotate again/i],
  ['widget secret', /current secret/i],
  ['workflows webhook-secret', /same destination/i],
  ['widget pair', /new code/i],
  ['connectors authorize', /new link/i],
  ['integrations authorize', /new link/i],
  [
    'integrations enable-sync',
    /old .*may .*stopped working.*cannot be read back.*disable.*enable/i,
  ],
]) {
  test(name + ' explains how to recover a lost private value', async () => {
    const { checkCommand, hint } = await recovery(name)
    assert.equal(checkCommand, undefined)
    assert.match(hint, advice)
    if (name.startsWith('widget ') && name !== 'widget pair')
      assert.ok(hint.includes('quackback widget secret --profile work'))
    if (name === 'widget rotate-secret')
      assert.ok(hint.includes('quackback widget rotate-secret --profile work'))
  })
}

test('an update can keep the current monitor URL', async () => {
  const { hint } = await recovery('monitors update', { checkType: 'heartbeat' })
  assert.match(hint, /only if the check type changed/i)
  assert.match(hint, /test the current URL first.*only if it no longer works/i)
})

test('monitor creation and type changes can issue a one-time URL, including through aliases', async () => {
  for (const ep of registry.catalog.values()) {
    if (
      !ep.privateFields?.includes('pingUrl') ||
      !ep.fields.includes('id') ||
      ep.effect !== 'write'
    )
      continue
    for (const checkType of ['heartbeat', 'inbound']) {
      const { checkCommand, hint } = await recovery(ep, { checkType })
      assert.equal(checkCommand, undefined)
      assert.match(hint, /cannot be read back/i)
      const rotate = checkType === 'heartbeat' ? 'rotate-ping' : 'rotate-webhook'
      const monitor = ep.method === 'POST' ? '"$MONITOR_ID"' : id('status_component')
      assert.ok(hint.includes('quackback monitors ' + rotate + ' ' + monitor + ' --profile work'))
      if (ep.method === 'POST') assert.doesNotMatch(hint, /test the current URL/i)
    }
  }
})

test('resend checks identify the invitation and its last send time', async () => {
  for (const name of ['invitations resend', 'portal-invitations resend']) {
    const { hint } = await recovery(name)
    assert.ok(hint.includes(id('invite')))
    assert.match(hint, /lastSentAt/)
  }
})

test('a second record warning distinguishes a new ID from an existing one', async () => {
  for (const name of [
    'boards create',
    'comments create',
    'roadmaps add-column',
    'keys create',
    'conversations create-post',
  ])
    assert.match((await recovery(name)).hint, /second record/i, name)
  for (const name of ['boards delete', 'conversations status', 'tickets priority', 'keys rotate'])
    assert.doesNotMatch((await recovery(name)).hint, /second record/i, name)
})

test('list checks include changed fields hidden by the default columns', async () => {
  const { checkCommand } = await recovery(registry.catalog.get('POST /boards'), {
    description: 'Example',
  })
  assert.match(checkCommand, /^quackback boards list --fields .*description/)
})

test('an internal ticket with a requester does not send a customer confirmation', async () => {
  const { hint } = await recovery(registry.catalog.get('POST /tickets'), {
    type: 'tracker',
    requesterPrincipalId: id('principal'),
  })
  assert.doesNotMatch(hint, /send.*again/i)
})

test('a lost snooze status needs the conversation state', async () => {
  const ep = registry.catalog.get('POST /conversations/{conversationId}/status')
  const { checkCommand } = await recovery(ep, { status: 'snoozed' })
  assert.equal(checkCommand, 'quackback ' + conversationState + ' --profile work')
})

test('only a requested test send warns about contacting the provider again', async () => {
  const ep = registry.catalog.get('POST /integrations/connect')
  const { checkCommand, hint } = await recovery(ep)
  assert.equal(checkCommand, undefined)
  assert.doesNotMatch(hint, /send.*again/i)
})

test('a lost workflow status response can be checked without the resume warning', async () => {
  const status = registry.catalog.get('PUT /workflows/{workflowId}/status')
  assert.ok(status.fields.includes('resumeWarning'))
  const { checkCommand } = await recovery(status, { status: 'live' })
  assert.equal(
    checkCommand,
    'quackback workflows get ' + id('workflow') + ' --fields id,status --profile work'
  )
})

test('a workflow cannot put an unvalidated conversation ID in a command', async () => {
  const { checkCommand, hint } = await recovery(
    registry.catalog.get('POST /workflows/{workflowId}/run'),
    { conversationId: 'private; echo' }
  )
  assert.equal(checkCommand, undefined)
  assert.doesNotMatch(hint, /private|echo/)
  assert.match(hint, /webhooks.*again/i)
})

test('a read must expose the changed fields, including optional inputs', async () => {
  for (const [name, changes] of [
    ['conversations add-tag'],
    ['conversations snooze'],
    ['conversations read'],
    ['tickets unread'],
    ['tickets link-conversation'],
    ['email set-sender'],
    ['identity set-secret'],
    ['connectors set-token'],
    ['users update', { externalId: 'hidden' }],
    ['webhooks update', { url: 'https://example.test/private' }],
    ['comments pin'],
    ['conversation-attributes preview'],
    ['changelog draft-translation'],
    ['tags backfill'],
  ]) {
    const { checkCommand, hint } = await recovery(name, changes)
    assert.equal(checkCommand, undefined, name)
    assert.match(hint, /workspace/i, name)
    assert.doesNotMatch(hint, /quackback |hidden|private/, name)
  }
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
    for (const flag of [
      '--json',
      '--human',
      '--quiet',
      '--version',
      '--profile',
      '--no-input',
      '--help',
    ])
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
  const undo = await invoke(['commands', '--search', 'undo article publish'])
  assert.ok(!undo.data.some(({ path }) => path[1] === 'publish'))
  const merge = await invoke(['commands', '--search', 'merge duplicate posts'])
  assert.ok(!merge.data.some(({ path }) => path[1] === 'unmerge'))
  const unknown = await invoke(['commands', '--search', 'invoice no-such-task'])
  assert.equal(unknown.meta.closest, true)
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

for (const [name, phrases] of Object.entries({ tasks, holdout })) {
  test('top three task search results: ' + name, async (t) => {
    const discovery = specs.find((s) => s.path === 'commands')
    const missed = []
    for (const [search, ...expected] of phrases) {
      const { data } = await discovery.run([], { search })
      const top = data.slice(0, 3).map((c) => c.path.join(' '))
      if (!expected.some((path) => top.includes(path))) missed.push({ search, top })
    }
    t.diagnostic(phrases.length - missed.length + '/' + phrases.length + ' in top three')
    assert.ok(missed.length <= (name === 'tasks' ? 3 : 2), JSON.stringify(missed))
  })
}

test('a weak search labels the three closest commands and tolerates misspellings', async () => {
  for (const search of ['ticktes', 'no-such-task', 'invoice no-such-task']) {
    const { data, meta, human } = await invoke(['commands', '--search', search])
    assert.equal(data.length, 3)
    assert.equal(meta.closest, true)
    assert.match(human, /three closest/i)
    if (search === 'ticktes') assert.equal(data[0].path[0], 'tickets')
    if (search === 'invoice no-such-task') assert.deepEqual(data[0].path, ['billing', 'invoices'])
  }
})

test('vague and mistyped searches avoid destructive actions', async () => {
  for (const search of [
    'delete',
    'revoke',
    'disconnect',
    'remove',
    'purge',
    'cancel',
    'rotate',
    'posts del',
    'keys revok',
    'tickets delet',
  ]) {
    const { data } = await invoke(['commands', '--search', search])
    assert.ok(data.length, search)
    assert.ok(['offline', 'read'].includes(data[0].effect), search)
    assert.ok(
      !data.some(({ path }) => /delete|purge|revoke|disconnect|cancel|rotate/.test(path[1])),
      search
    )
  }
})

test('task synonyms and uncommon words outweigh generic matches', async () => {
  for (const [search, expected] of [
    ['set up slack', 'integrations catalog'],
    ['list open tickets', 'tickets list'],
    ['open tickets', 'tickets list'],
    ['unread tickets', 'inbox list'],
    ['how do I sign in', 'auth login'],
    ['import docusaurus', 'import inspect'],
    ['list docusaurus', 'import inspect'],
    ['install slack', 'integrations catalog'],
    ['turn off integration sync', 'integrations disable-sync'],
    ['list all my slack connections', 'integrations list'],
  ]) {
    const { data } = await invoke(['commands', '--search', search])
    assert.equal(data[0]?.path.join(' '), expected, search)
  }
})

test('the JSON index lists each summary once and keeps full command detail on demand', async () => {
  const { data, meta } = await cli(['commands', '--json'])
  assert.equal(data.length, specs.length)
  assert.ok(
    data.every(
      (row) =>
        Object.keys(row).join() === 'path,description,effect,stability' &&
        !row.description.includes('\n')
    )
  )
  const group = await cli(['commands', 'posts', '--json'])
  const single = await cli(['commands', 'posts', 'create', '--json'])
  assert.ok(single.data.flags.some((f) => f.flag.startsWith('--board ')))
  assert.deepEqual(
    group.data.find((row) => row.path[1] === 'create'),
    single.data
  )
  assert.deepEqual(meta.globalFlags, single.data.globalFlags)
  assert.deepEqual(meta.exitCodes, single.data.exitCodes)
  assert.ok(meta.globalFlags.some((f) => f.flag === '--json'))
  assert.equal(meta.exitCodes[2], 'invalid_usage')
})

test('JSON-only arrays have working inline examples and reject comma lists', async () => {
  let count = 0
  for (const ep of registry.catalog.values()) {
    if (!ep.command) continue
    const spec = specs.find((s) => s.path === ep.command)
    for (const { name, flag, schema } of registry.inputs(ep)) {
      if (schema.description || !registry.kinds(schema).includes('array')) continue
      const [option, help] = spec.options.find(([o]) => o.startsWith('--' + flag + ' '))
      if (!option.endsWith('<json>')) continue
      count++
      assert.doesNotMatch(help, /comma-separated/i)
      const example = help.match(/'(.+)'/)?.[1]
      assert.ok(JSON.parse(example).length, spec.path + ' ' + flag)
      const { args, body } = request(ep)
      delete body[name]
      const cmd = [
        ...spec.path.split(' '),
        ...args,
        '--dry-run',
        '--data',
        JSON.stringify(body),
        '--' + flag,
      ]
      assert.equal((await invoke([...cmd, example])).meta.sent, false)
      await assert.rejects(() => invoke([...cmd, 'one,two']), /valid JSON/)
    }
  }
  assert.equal(count, 20)
  for (const group of ['tickets', 'conversations']) {
    const spec = specs.find((s) => s.path === group + ' set-attribute')
    assert.match(spec.options.find(([f]) => f === '--value <value>')[1], /text.*--data/i)
  }
  const update = specs.find((s) => s.path === 'posts update')
  assert.match(update.options.find(([f]) => f.startsWith('--tags '))[1], /comma-separated/i)
})

test('missing options point to the relevant ID list and preserve profile selection', async () => {
  for (const [args, lists] of [
    [['posts', 'create'], ['boards list']],
    [['api', 'post', '/posts'], ['boards list']],
    [['tickets', 'status', id('ticket')], ['tickets statuses']],
    [
      ['articles', 'create'],
      ['categories list', 'members list'],
    ],
    [
      ['posts', 'bulk-status'],
      ['posts list', 'statuses list'],
    ],
    [['keys', 'create'], ['keys roles']],
    [['workflows', 'reorder'], ['workflows list']],
  ]) {
    const { error } = await cli([...args, '--dry-run'], { code: 2 })
    assert.match(error.message, /Missing/)
    for (const list of lists)
      assert.ok(error.hint.includes('Run quackback ' + list + ' to find the ID.'), error.hint)
    assert.doesNotMatch(error.message, /api describe/)
    for (const list of lists) assert.equal(specs.find((s) => s.path === list)?.effect, 'read')
  }
  const { error } = await cli(['posts', 'create', '--profile', 'test', '--dry-run'], { code: 2 })
  assert.match(error.hint, /boards list --profile "<name>" to find the ID/)
  const other = await cli(['boards', 'create', '--dry-run'], { code: 2 })
  assert.match(other.error.message, /api describe/)
})

test('a vague search for a harmful action needs a target before it can rank first', async () => {
  for (const search of ['close', 'end', 'undo', 'dismiss', 'replace', 'keep', 'reset']) {
    const { data } = await invoke(['commands', '--search', search])
    assert.ok(['read', 'offline'].includes(data[0].effect), search)
  }
})

test('a partial match can return a write with a clear target and an extra word', async () => {
  const { data, meta } = await invoke(['commands', '--search', 'create ticket tomorrow'])
  assert.deepEqual(data[0].path, ['tickets', 'create'])
  assert.equal(meta.closest, undefined)
})

test('explicit actions with everyday targets rank the named command first', async () => {
  const missed = []
  for (const [search, expected, second] of [
    ...targetedActions,
    ['revoke key right now', 'keys revoke'],
    ['archive ticket type', 'ticket-types archive'],
    ['remove sending domain', 'email remove-domain'],
    ['close a conversation', 'conversations close', 'conversations end'],
    ['open a post', 'posts get'],
    ['undo a post merge', 'posts unmerge'],
    ['delete a customer', 'users delete'],
    ['delete api post', 'posts delete'],
    ['how do I log in', 'auth login'],
    ['open a ticket', 'tickets create'],
    ['list how to import consenting changelog subscribers', 'changelog import-subscribers'],
  ]) {
    const { data } = await invoke(['commands', '--search', search])
    const first = data[0]?.path.join(' ')
    if (first !== expected) missed.push({ search, first, expected })
    if (second) assert.equal(data[1]?.path.join(' '), second, search)
  }
  assert.deepEqual(missed, [])
})

test('removing a relationship or disabling a workflow ranks above deleting a record', async () => {
  const missed = []
  for (const [search, expected] of [
    ['remove user', 'users delete'],
    ['remove tag from user', 'users untag'],
    ['remove user from company', 'users detach-company'],
    ['remove vote from post', 'posts unvote-for'],
    ['remove reaction from message', 'messages unreact'],
    ['remove pin from comment', 'comments unpin'],
    ['remove pin from inbox view', 'inbox-views unpin'],
    ['remove message from saved', 'messages unsave'],
    ['disable workflow', 'workflows status'],
  ]) {
    const { data } = await invoke(['commands', '--search', search])
    const first = data[0]?.path.join(' ')
    if (first !== expected) missed.push({ search, first, expected })
  }
  assert.deepEqual(missed, [])
})

test('a list as the object of an import does not favor reads', async () => {
  const { data } = await invoke(['commands', '--search', 'import a list of subscribers'])
  assert.deepEqual(
    data
      .slice(0, 2)
      .map((c) => c.path.join(' '))
      .sort(),
    ['changelog import-subscribers', 'status-subscribers import']
  )
})

test('destructive requests only suggest writes for the requested action and target', async () => {
  for (const [search, ...expected] of [
    ['delete everything'],
    ['delete my account'],
    ['delete a customer', 'users delete'],
    ['delete or revoke'],
    ['cancel it all'],
    ['cancel everything now'],
    ['cancel scheduled maintenance'],
    ['undo a post edit'],
    ['undo a post merge', 'posts unmerge'],
  ]) {
    const { data } = await invoke(['commands', '--search', search])
    assert.ok(data.length, search)
    const writes = data.filter((c) => !['read', 'offline'].includes(c.effect))
    assert.deepEqual(
      writes.map((c) => c.path.join(' ')),
      expected,
      search
    )
  }
})

test('missing inputs point to the records eligible for the action', async () => {
  const missed = []
  for (const [args, list, field] of [
    [['tickets', 'link', id('ticket')], 'tickets list --type tracker', 'id'],
    [['tickets', 'unlink', id('ticket')], 'tickets links <ticket-id>', 'trackerTicketId'],
    [
      ['integrations', 'remove-channel', id('integration')],
      'integrations get <integration-id>',
      'mappings',
    ],
    [['posts', 'unvote-for', id('post')], 'posts voters <post-id>', 'principalId'],
    [['segments', 'remove-members', 'beta'], 'segments members <slug>', 'id'],
  ]) {
    const { error } = await cli([...args, '--dry-run'], { code: 2 })
    if (!error.hint?.includes('Run quackback ' + list + ' '))
      missed.push({ args, hint: error.hint })
    const [group, action] = list.split(' ')
    const detail = (await invoke(['commands', group, action])).data
    assert.ok(detail.output.fields.includes(field), list)
    if (list.includes('<')) assert.equal(list, [group, action, detail.arguments].join(' '))
    if (field === 'mappings') {
      assert.ok(detail.output.fields.includes('revision'))
      assert.match(error.hint, /--revision/)
    }
  }
  const tickets = (await invoke(['commands', 'tickets', 'list'])).data
  assert.match(tickets.flags.find((f) => f.flag.startsWith('--type ')).description, /tracker/)
  assert.deepEqual(missed, [])
})

test('keep commands find candidates and revisions in the matching limits', async () => {
  const limits = await invoke(['commands', 'workspace', 'limits'])
  assert.ok(limits.data.output.fields.includes('choices'))
  for (const choice of ['board', 'seats', 'components', 'domains']) {
    const args = ['workspace', 'keep-' + choice]
    const ep = registry.catalog.get(specs.find((s) => s.path === args.join(' ')).operation)
    const { body } = request(ep)
    delete body.revision
    for (const input of [{}, body, { revision: examples.revision }]) {
      await assert.rejects(
        () => registry.prepareInputs(ep, { data: JSON.stringify(input) }, true),
        (error) => {
          const { hint } = error.details
          assert.ok(hint?.includes('Run quackback workspace limits '), hint)
          assert.match(hint, /--revision/)
          return true
        }
      )
    }
  }
})

test('every missing input hint names an existing read command', async () => {
  const lists = new Set()
  for (const ep of registry.catalog.values()) {
    const required = registry.inputs(ep).filter((p) => p.required)
    if (!required.length || ep.dedicated) continue
    const { body } = request(ep)
    for (const { name } of required) delete body[name]
    try {
      await registry.prepareInputs(
        ep,
        Object.keys(body).length ? { data: JSON.stringify(body) } : {},
        true
      )
    } catch (error) {
      if (!error.details.hint) continue
      for (const [, path] of error.details.hint.matchAll(/Run quackback (\S+ \S+)/g)) {
        assert.equal(specs.find((s) => s.path === path)?.effect, 'read', path)
        lists.add(path)
      }
    }
  }
  for (const path of ['tickets links', 'segments members', 'posts voters', 'workspace limits'])
    assert.ok(lists.has(path), path)
})

test('every registered command has explicit stability in discovery and help', async () => {
  const { data } = await cli(['commands', '--json'])
  const groups = (await cli(['--help'])).stdout
  const supported = new Set(
    `commands help auth doctor guide version workspace access profile posts comments boards tags
    statuses changelog changelog-labels articles categories inbox inbox-views tickets ticket-types
    ticket-statuses conversations messages labels conversation-attributes files settings keys
    webhooks exports audit billing`.split(/\s+/)
  )
  const preview = new Set(
    `import post-views suggestions moderation roadmaps apps languages companies company-attributes
    users user-attributes user-tags segments members invitations portal-invitations teams macros
    assets notifications email analytics developers`.split(/\s+/)
  )
  for (const { path, effect, stability } of data) {
    const group = path[0]
    const expected =
      supported.has(group) || (group === 'api' && effect !== 'write')
        ? 'supported'
        : preview.has(group)
          ? 'preview'
          : 'experimental'
    assert.equal(stability, expected, path.join(' '))
  }
  for (const [name, level] of [
    ['help', 'supported'],
    ['posts list', 'supported'],
    ['conversations bulk', 'supported'],
    ['macros list', 'preview'],
    ['import plan', 'preview'],
    ['workflows create', 'experimental'],
    ['api post', 'experimental'],
  ]) {
    const path = name.split(' ')
    const { stdout } = await cli([...path, '--help'])
    assert.ok(stdout.includes('Stability: ' + level), name)
    assert.equal((await cli(['commands', ...path])).data.stability, level)
  }
  assert.match(groups, /posts .*\[supported\]/)
  assert.match(groups, /workflows .*\[experimental\]/)
  assert.match(groups, /import .*\[preview\]/)
  assert.match((await cli(['api', '--help'])).stdout, /post .*\[experimental\]/)
  assert.match((await cli(['commands', 'posts', '--human'])).stdout, /posts list .*supported/)
  assert.match(
    (await cli(['import', 'plan', '--help'])).stdout,
    /website imports and draft sync\s+are experimental/i
  )
})

test('conversations bulk identifies experimental macros in discovery and help', async () => {
  const path = ['conversations', 'bulk']
  const { data } = await cli(['commands', ...path])
  assert.match(data.description, /macros are experimental/i)
  assert.match((await cli([...path, '--help'])).stdout, /macros\s+are\s+experimental/i)
})

test('a new command group needs a stability entry before registration', () => {
  const root = new registry.Command('quackback')
  const unknown = { ...specs[0], path: 'unclassified list' }
  assert.throws(() => registry.install(root, [unknown], () => {}), /stability.*unclassified/i)
})

test('the operation manifest and command registry expose only billing reads and open', () => {
  const reads = [
    'GET /billing',
    'GET /billing/plans',
    'GET /billing/usage',
    'GET /billing/invoices',
    'GET /billing/limits',
  ]
  for (const [key, ep] of Object.entries(manifest)) {
    assert.doesNotMatch(ep.scope ?? '', /write:billing/, key)
    if (!/ \/billing(?:\/|$)/.test(key)) continue
    assert.ok(reads.includes(key), key)
    assert.equal(ep.effect, 'read', key)
  }
  for (const key of reads) assert.ok(registry.catalog.has(key), key)
  const paths = []
  for (const spec of specs) {
    assert.doesNotMatch(spec.scope ?? '', /write:billing/, spec.path)
    if (spec.operation?.includes(' /billing')) assert.ok(reads.includes(spec.operation), spec.path)
    if (!spec.path.startsWith('billing ')) continue
    assert.ok(['offline', 'read'].includes(spec.effect), spec.path)
    paths.push(spec.path.slice(8))
  }
  assert.deepEqual(paths.sort(), ['invoices', 'limits', 'open', 'plans', 'status', 'usage'])
})
