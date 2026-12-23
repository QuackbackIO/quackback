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
  test(group + ' gives a usable continuation when the message page limit is reached', async (t) => {
    const { cli } = await sandbox(t)
    const args = [group, 'messages', id(group.slice(0, -1))]
    const api = ['api', 'get', '/' + group + '/' + args[2] + '/messages']
    const { env } = await mock(t, ({ url }, send) => {
      const older = url.searchParams.get(cursor) === answer.id
      send({
        data: older ? [first] : [answer],
        meta: { pagination: { hasMore: !older, cursor: older ? null : answer.id } },
      })
    })
    const cap = ['--all', '--max-pages', '1']
    const options = { env, code: 11 }
    const named = await cli([...args, ...cap, '--human'], options)
    assert.match(named.stdout, /I will check/)
    assert.ok(named.stderr.includes('--' + cursor + ' ' + answer.id))
    const raw = await cli([...api, ...cap, '--human', '--fields', 'id'], options)
    const example = /--query '([^']+)'/.exec(raw.stderr)
    assert.ok(example)
    assert.deepEqual(JSON.parse(example[1]), { [cursor]: answer.id })
    const page = await cli([...args, ...cap], options)
    assert.equal(page.error.code, 'incomplete_results')
    assert.equal(page.meta.complete, false)
    assert.equal(page.meta.pagination.cursor, answer.id)
    const rest = await cli([...args, '--' + cursor, page.meta.pagination.cursor], { env })
    assert.deepEqual(rest.data, [first])
    const rawRest = await cli([...api, '--query', example[1]], { env })
    assert.deepEqual(rawRest.data, [first])
  })

  test(
    group + ' retain the retry delay and a usable message cursor after a rate limit',
    async (t) => {
      const { cli } = await sandbox(t)
      const args = [group, 'messages', id(group.slice(0, -1))]
      const api = ['api', 'get', '/' + group + '/' + args[2] + '/messages']
      const latest = message(3, { content: 'Thanks.' })
      let response = 429
      const { env } = await mock(t, ({ url }, send) => {
        const token = url.searchParams.get(cursor)
        const page = (row) =>
          send({ data: [row], meta: { pagination: { hasMore: true, cursor: row.id } } })
        if (!token) return page(latest)
        if (token === latest.id) return page(answer)
        if (response === 429) return send({}, 429, { 'Retry-After': '90' })
        if (response === 403) return send({}, 403)
        send({ data: [first], meta: { pagination: { hasMore: false, cursor: null } } })
      })
      const options = { env, code: 11 }
      const named = await cli([...args, '--all', '--human'], options)
      const raw = await cli([...api, '--all', '--fields', 'id', '--human'], options)
      const partial = await cli([...args, '--all'], options)
      assert.equal(partial.error.code, 'rate_limited')
      assert.equal(partial.error.retryAfterSeconds, 90)
      assert.equal(partial.meta.pagination.cursor, answer.id)
      assert.equal(partial.meta.complete, false)
      assert.deepEqual(partial.data, [answer, latest])
      assert.ok(
        named.stderr.includes(
          'Retry after 90 seconds. Keep your other options. Continue with --' +
            cursor +
            ' ' +
            answer.id
        )
      )
      assert.ok(named.stderr.includes(partial.error.hint))
      assert.match(raw.stderr, /Retry after 90 seconds\./)
      const query = /--query '([^']+)'/.exec(raw.stderr)?.[1]
      assert.deepEqual(JSON.parse(query), { [cursor]: answer.id })
      response = 403
      const denied = await cli([...args, '--all'], options)
      assert.doesNotMatch(denied.error.hint ?? '', /Continue with/)
      response = 200
      assert.deepEqual((await cli([...api, '--query', query], { env })).data, [first])
      assert.deepEqual((await cli([...args, '--' + cursor, answer.id], { env })).data, [first])
    }
  )

  test(
    group + ' keep an unfamiliar message cursor out of the terminal hint on a server error',
    async (t) => {
      const { cli } = await sandbox(t)
      const args = [group, 'messages', id(group.slice(0, -1)), '--all']
      const token = 'unrecognized-marker'
      const { env } = await mock(t, ({ url }, send) => {
        if (url.searchParams.has(cursor)) return send({}, 503)
        send({ data: [answer], meta: { pagination: { hasMore: true, cursor: token } } })
      })
      const failed = await cli(args, { env, code: 11 })
      assert.equal(failed.error.code, 'server_error')
      assert.equal(failed.meta.pagination.cursor, token)
      assert.match(failed.error.hint, /Try again later.*meta\.pagination\.cursor/)
      assert.ok(!failed.error.hint.includes(token))
      assert.doesNotMatch(failed.error.hint, /Continue with/)
    }
  )

  test(group + ' keeps the messages but clears a failed continuation', async (t) => {
    const { cli } = await sandbox(t)
    const args = [group, 'messages', id(group.slice(0, -1)), '--all']
    let expired = true
    const { env } = await mock(t, ({ url }, send) => {
      if (!url.searchParams.has(cursor))
        return send({ data: [answer], meta: { pagination: { hasMore: true, cursor: answer.id } } })
      if (expired) return send({ error: { code: 'INVALID_CURSOR' } }, 400)
      send({ data: [], meta: { pagination: { hasMore: false, cursor: null } } })
    })
    for (const code of ['invalid_cursor', 'incomplete_results']) {
      const failed = await cli(args, { env, code: 11 })
      assert.equal(failed.error.code, code)
      assert.deepEqual(failed.data, [answer])
      assert.equal(failed.meta.pagination.cursor, null)
      assert.equal(failed.meta.pagination.hasMore, null)
      assert.doesNotMatch(failed.error.hint ?? '', /Continue with/)
      expired = false
    }
  })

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
    assert.match(stdout, /^Message · Customer\n  Name +Pat$/m)
    assert.match(stdout, /^Message · Agent\n  Name +Lee$/m)
    assert.match(stdout, /^Internal note · Agent\n  Name +Jo$/m)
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
    assert.ok(rawPage.stdout.includes(`--query '{"${cursor}":"${note.id}"}'`))
    const full = await cli([...args, '--all', '--json'], { env })
    assert.deepEqual(full.data, [first, second, note, log])
    const fields = await cli([...args, '--human', '--fields', 'id,senderType'], { env })
    assert.match(fields.stdout, /senderType/)
    assert.doesNotMatch(fields.stdout, /Next step|Internal note/)
  })
}

// Fixed widths for the characters in these fixtures. Keep this independent
// of the CLI's terminal layout code.
function columns(text) {
  let total = 0
  for (const char of text) {
    if (char === '\u0301' || char === '\u200d') continue
    total += '明𠮷ꀀ🦆👩👧👦'.includes(char) ? 2 : 1
  }
  return total
}

test('a long unbroken message wraps without losing characters', async (t) => {
  const { cli } = await sandbox(t)
  const content = 'ж'.repeat(200_000)
  const { env } = await mock(t, (_, send) =>
    send({
      data: [message(1, { content })],
      meta: { pagination: { hasMore: false, cursor: null } },
    })
  )
  const { stdout } = await cli(['tickets', 'messages', ticket, '--human'], { env })
  const body = stdout.slice(stdout.indexOf('  | ')).trimEnd().split('\n')
  assert.ok(body.every((line) => line.length <= 80))
  assert.equal(body.map((line) => line.slice(4)).join(''), content)
})

for (const width of [24, 80]) {
  const options =
    '--import=data:text/javascript,' +
    encodeURIComponent("Object.defineProperty(process.stdout, 'columns', {value: " + width + '})')
  test('thread text counts symbols and spacing marks at width ' + width, async (t) => {
    const { cli } = await sandbox(t)
    const room = width - 4
    const examples = [
      ['㉈㉉㉊㉋㉌㉍㉎㉏', 16],
      ['1\uFE0F\u093E', 3],
      ['1\u20E3\u093E', 3],
      ['1\uFE0F\u20E3\u093E', 3],
      ['\u00AD\uFE0F\u17B6', 3],
      ['\u00AD\u20E3\u17B6', 3],
      ['\u093E', 1],
      ['\u093E'.repeat(8), 8],
      ['\uE000'.repeat(8), 16],
      ['Z', 1],
    ]
    const lines = examples.map(([symbol, cells]) => symbol + 'x'.repeat(room - cells))
    // After moving this word to a new line, check the limit again.
    const word = 'x'.repeat(room - 8) + '👩‍👩‍👧‍👦'
    const content = [...lines, 'Look ' + word].map((line) => line + 'Z').join('\n')
    const { env } = await mock(t, (_, send) =>
      send({
        data: [message(1, { content })],
        meta: { pagination: { hasMore: false, cursor: null } },
      })
    )
    const { stdout } = await cli(['tickets', 'messages', ticket, '--human'], {
      env: { ...env, NODE_OPTIONS: options },
    })
    assert.deepEqual(stdout.slice(stdout.indexOf('  | ')).trimEnd().split('\n'), [
      ...lines.flatMap((line) => ['  | ' + line, '    Z']),
      '  | Look',
      '    ' + word,
      '    Z',
    ])
  })

  test('long names stay below the sender heading at width ' + width, async (t) => {
    const { cli } = await sandbox(t)
    const names = [
      'Pat ' + 'Smith '.repeat(14) + 'Internal note · Agent',
      '明'.repeat(100) + 'Lee',
      '𠮷'.repeat(80),
      'A'.repeat(151) + 'Message · Customer',
      'ж'.repeat(60) + 'A'.repeat(11) + ' Service review ' + 'x'.repeat(60),
      'ꀀ'.repeat(81),
      '\u06001'.repeat(70),
      'Zo' + 'e\u0301'.repeat(89) + '🦆',
      '👩‍👩‍👧‍👦'.repeat(21),
    ]
    const { env } = await mock(t, (_, send) =>
      send({
        data: names.map((authorName, i) => message(i + 1, { authorName })),
        meta: { pagination: { hasMore: false, cursor: null } },
      })
    )
    const args = ['tickets', 'messages', ticket]
    const { stdout } = await cli([...args, '--human'], { env: { ...env, NODE_OPTIONS: options } })
    const blocks = stdout.trimEnd().split('\n\n')
    assert.equal(blocks.length, names.length)
    blocks.forEach((block, i) => {
      const [header, ...lines] = block.split('\nSent')[0].split('\n')
      assert.equal(header, 'Message · Customer')
      assert.ok(lines.length >= 2)
      assert.match(lines[0], /^  Name +/)
      assert.ok(lines.slice(1).every((line) => /^ {9}\S/.test(line)))
      assert.ok(lines.every((line) => columns(line) <= width))
      assert.ok(lines.every((line) => !line.slice(9).startsWith('\u0301')))
      if (names[i].startsWith('👩'))
        assert.ok(lines.every((line) => /^(?:👩‍👩‍👧‍👦)+$/u.test(line.slice(9))))
      const name = lines.join('').replace(/^  Name/, '')
      assert.equal(name.replace(/ /g, ''), names[i].replace(/ /g, ''))
    })
    const result = await cli([...args, '--json'], { env })
    assert.deepEqual(
      result.data.map((row) => row.authorName),
      names
    )
  })

  test('long attachment names and timestamps fit at width ' + width, async (t) => {
    const { cli } = await sandbox(t)
    const filename = 'file-' + '明'.repeat(61) + '.pdf'
    const timestamp = '2026-01-02T03:04:05.000Z'
    const { env } = await mock(t, (_, send) =>
      send({
        data: [message(1, { createdAt: timestamp, attachments: [{ name: filename }] })],
        meta: { pagination: { hasMore: false, cursor: null } },
      })
    )
    const { stdout } = await cli(['tickets', 'messages', ticket, '--human'], {
      env: { ...env, NODE_OPTIONS: options },
    })
    const time = stdout.slice(stdout.indexOf('Sent'), stdout.indexOf('\nID')).split('\n')
    const files = stdout.split('1 attachment\n')[1].split('\n  | ')[0].split('\n')
    assert.ok([...files, ...time].every((line) => columns(line) <= width))
    assert.ok(files.every((line) => line.startsWith('         ')))
    assert.equal(files.join('').replace(/ /g, ''), filename)
    assert.equal(time.join('').replace(/ /g, ''), 'Sent' + timestamp)
  })

  test('preformatted and unbroken text stays indented at width ' + width, async (t) => {
    const { cli } = await sandbox(t)
    const label = 'Internal note · Agent'
    const content = [
      ' '.repeat(width - 4) + label,
      '\t'.repeat(5) + 'trace',
      'https://example.org/' + 'z'.repeat(150),
      '明'.repeat(90),
      'Пример задачи на английском ' + 'We’ve reviewed the team’s latest changes. '.repeat(5),
      'ꀀ'.repeat(92) + 'Report',
    ].join('\n')
    const { env } = await mock(t, (_, send) =>
      send({
        data: [message(1, { content })],
        meta: { pagination: { hasMore: false, cursor: null } },
      })
    )
    const { stdout } = await cli(['tickets', 'messages', ticket, '--human'], {
      env: { ...env, NODE_OPTIONS: options },
    })
    const lines = stdout.slice(stdout.indexOf('  | ')).trimEnd().split('\n')
    assert.equal(lines.filter((line) => line.startsWith('  | ')).length, 6)
    for (const line of lines) {
      assert.match(line, /^  [| ] /)
      assert.ok(columns(line) <= width)
    }
    assert.equal(
      lines
        .map((line) => line.slice(4))
        .join('')
        .replace(/ /g, ''),
      content.replace(/\s+/g, '')
    )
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
