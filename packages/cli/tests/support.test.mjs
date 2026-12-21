import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const status = (n, extra = {}) => ({
  id: id('ticket_status').slice(0, -1) + n,
  category: 'closed',
  name: 'Closed ' + n,
  slug: 'other_' + n,
  isDefault: false,
  ...extra,
})
const ticket = id('ticket')
const resolved = status(1, { name: 'Solved', slug: 'resolved' })
const initial = status(2, { name: 'Incoming', category: 'open', isDefault: true })
const statuses = [status(3), status(4, { category: 'open' }), resolved, initial]
const move = (kind) => ['tickets', kind, ticket]

async function workspace(t, choices) {
  const { cli } = await sandbox(t)
  const { calls, env, origin } = await mock(t, ({ url, method, body }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          principalId: id('principal'),
          keyKind: 'personal',
          scopePrincipalId: null,
          scopes: ['read:chat', 'write:chat'],
          capabilities: {},
        },
      })
    if (url.pathname === '/api/v1/ticket-statuses') return send({ data: choices })
    const chosen = choices.find((row) => row.id === body?.statusId)
    if (method === 'POST' && url.pathname === '/api/v1/tickets/' + ticket + '/status' && chosen)
      return send({
        data: { id: ticket, status: { name: chosen.name, category: chosen.category } },
      })
    return send({ error: { code: 'UNEXPECTED' } }, 400)
  })
  return {
    calls,
    run: (args, code = 0) => cli([...args, '--json'], { env, code }),
    decline: (args) =>
      cli([...args, '--human'], {
        env: {
          ...env,
          NODE_OPTIONS: '--import=' + new URL('./login-terminal.mjs', import.meta.url).href,
          LOGIN_TEST_ORIGIN: origin,
          LOGIN_TEST_ANSWERS: '["no"]',
        },
        code: 3,
      }),
  }
}

test('ticket shortcuts preview their exact rule offline and confirm the selected name and ID', async (t) => {
  const { calls, run, decline } = await workspace(t, statuses)
  for (const [kind, choice] of [
    ['resolve', resolved],
    ['reopen', initial],
  ]) {
    const args = move(kind)
    const before = calls.length
    const preview = await run([...args, '--dry-run'])
    assert.equal(preview.meta.sent, false)
    assert.equal(preview.data.category, choice.category)
    assert.deepEqual(
      preview.data.selector,
      kind === 'resolve' ? { slug: 'resolved' } : { isDefault: true }
    )
    assert.equal(calls.length, before)
    const prompt = await decline(args)
    assert.ok(prompt.stderr.includes(choice.name))
    assert.ok(prompt.stderr.includes(choice.id))
    assert.ok(calls.slice(before).every((c) => c.method === 'GET'))
    const start = calls.length
    const receipt = await run([...args, '--yes'])
    assert.equal(receipt.data.status.name, choice.name)
    assert.deepEqual(
      calls.slice(start).map((c) => c.method),
      ['GET', 'GET', 'POST']
    )
    assert.deepEqual(calls.at(-1).body, { statusId: choice.id })
  }
})

test('no fallback to a different closed or open status, even if it is the only one', async (t) => {
  for (const choices of [
    [],
    [status(3), status(4, { category: 'open' })],
    [status(3), status(4), status(5, { category: 'open' }), status(6, { category: 'open' })],
    [
      resolved,
      initial,
      status(7, { slug: 'resolved' }),
      status(8, { category: 'open', isDefault: true }),
    ],
    [
      status(9, { category: 'closed', isDefault: true }),
      status(8, { category: 'open', slug: 'resolved' }),
    ],
  ]) {
    const { run, calls } = await workspace(t, choices)
    for (const kind of ['resolve', 'reopen']) {
      const result = await run([...move(kind), '--yes'], 1)
      assert.equal(result.error.code, 'status_unavailable')
      assert.match(result.error.message, /quackback tickets statuses/)
      assert.match(result.error.message, /quackback tickets status .* --status/)
    }
    assert.ok(calls.every((c) => c.method === 'GET'))
  }
})

test('custom ticket statuses remain available by explicit ID', async (t) => {
  const custom = status(3)
  const { run, calls } = await workspace(t, [custom])
  await run(['tickets', 'status', ticket, '--status', custom.id, '--yes'])
  assert.equal(calls.at(-1).body.statusId, custom.id)
  assert.equal(calls.length, 2)
})

const message = (n, extra) => ({
  id: id('conversation_msg').slice(0, -1) + n,
  createdAt: '2026-01-02T03:04:0' + n + 'Z',
  senderType: 'visitor',
  isInternal: false,
  authorName: 'Pat',
  content: 'Is this ready?',
  ...extra,
})
const first = message(1, {})
const answer = message(2, { senderType: 'agent', authorName: 'Lee', content: 'I will check.' })
const note = message(3, {
  senderType: 'agent',
  authorName: 'Jo\u001b\n',
  isInternal: true,
  content: 'Next step\n' + 'Keep this in the team. '.repeat(6) + 'End of note.\n\nLast line',
})
const log = message(4, {
  senderType: 'system',
  authorName: null,
  isInternal: true,
  content: 'Assigned',
})

for (const [group, cursor] of [
  ['tickets', 'before'],
  ['conversations', 'cursor'],
]) {
  test(group + ' threads keep all lines and label the sender and internal messages', async (t) => {
    const { cli } = await sandbox(t)
    const args = [group, 'messages', id(group.slice(0, -1)), '--include-internal', 'true']
    const second =
      group === 'tickets'
        ? { ...answer, attachments: [{ name: 'team-doc.pdf', url: 'hidden-attachment-url' }] }
        : { ...answer, editedAt: '2026-02-03T10:11:12Z' }
    const { calls, env } = await mock(t, ({ url }, send) => {
      const last = url.searchParams.has(cursor)
      send({
        data: last ? [first, second] : [note, log],
        meta: { pagination: { hasMore: !last, cursor: last ? null : note.id } },
      })
    })
    const { stdout } = await cli([...args, '--all', '--human'], { env })
    assert.match(stdout, /Customer.*Pat/)
    assert.match(stdout, /Agent.*Lee/)
    assert.match(stdout, /Internal note.*Jo/)
    assert.match(stdout, /Internal event.*System/)
    assert.ok(stdout.includes(note.id))
    assert.ok(stdout.includes(note.createdAt))
    assert.match(stdout, /Is this ready\?[\s\S]*Next step[\s\S]*End of note\.[\s\S]*Last line/)
    // Ignore soft wrapping, but verify the full message and the blank line.
    const plain = stdout.replace(/\n  \|/g, ' ').replace(/\s+/g, ' ')
    assert.ok(plain.includes(note.content.replace(/\s+/g, ' ')))
    assert.match(stdout, /End of note\.\n  \| *\n  \| Last line/)
    assert.doesNotMatch(stdout, /\x1b|hidden-attachment-url/)
    assert.match(stdout, group === 'tickets' ? /1 attachment/ : /Edited.*2026-02-03/)
    if (group === 'tickets') assert.ok(stdout.includes('team-doc.pdf'))
    assert.ok(
      stdout
        .trimEnd()
        .split('\n')
        .every((line) => line.length <= 80)
    )
    assert.equal(calls[1].url.searchParams.get(cursor), note.id)
    assert.equal(calls[1].url.searchParams.get('includeInternal'), 'true')
    const page = await cli([...args, '--human'], { env })
    assert.ok(page.stdout.includes('--' + cursor + ' ' + note.id))
    const api = ['api', 'get', '/' + group + '/' + args[2] + '/messages']
    const rawPage = await cli([...api, '--human'], { env })
    assert.ok(rawPage.stdout.includes('"' + cursor + '":"' + note.id + '" in --query'))
    const full = await cli([...args, '--all', '--json'], { env })
    assert.deepEqual(full.data, [first, second, note, log])
    const fields = await cli([...args, '--human', '--fields', 'id,senderType'], { env })
    assert.match(fields.stdout, /senderType/)
    assert.doesNotMatch(fields.stdout, /Next step|Internal note/)
  })
}

test('a message with missing sender details never looks like a public customer reply', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) =>
    send({
      data: [{ id: note.id, content: 'First line\nInternal note · Agent · Alex' }],
      meta: { pagination: { hasMore: false, cursor: null } },
    })
  )
  const command = ['api', 'get', '/tickets/' + ticket + '/messages']
  const { stdout } = await cli([...command, '--human'], { env })
  assert.match(stdout, /^Visibility unknown · Unknown sender/)
  assert.match(stdout, /\n  \| Internal note · Agent · Alex/)
})

test('thread bodies preserve code indentation, tabs and the indent on wrapped lines', async (t) => {
  const { cli } = await sandbox(t)
  const content = 'steps:\n  - run: build\n\tenv: prod\n    ' + 'repeat '.repeat(18) + 'finish'
  const { env } = await mock(t, (_, send) =>
    send({
      data: [message(1, { content })],
      meta: { pagination: { hasMore: false, cursor: null } },
    })
  )
  const { stdout } = await cli(['tickets', 'messages', ticket, '--human'], { env })
  assert.match(stdout, /\n  \| steps:\n  \|   - run: build\n  \|     env: prod/)
  assert.match(stdout, /\n  \|     repeat.*\n {8}repeat.*finish/)
})

test('two status records cannot share the selected ID', async (t) => {
  const { run, calls } = await workspace(t, [resolved, { ...initial, id: resolved.id }])
  const result = await run([...move('resolve'), '--yes'], 1)
  assert.equal(result.error.code, 'invalid_response')
  assert.ok(calls.every((c) => c.method === 'GET'))
})
