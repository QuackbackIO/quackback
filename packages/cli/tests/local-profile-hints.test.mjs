import assert from 'node:assert/strict'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const name = 'work-private'
const selected = ['--profile', name]
const placeholder = ' --profile "<name>"'
const note = 'Use the same profile name.'
const store = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
const post = ['posts', 'update', id('post')]
const invalid = [
  [[...post, '--status', 'planned'], 'statuses list'],
  [[...post, '--notify', 'false'], 'statuses list'],
  [['billing', 'trial', 'free'], 'billing plans'],
  [['billing', 'upgrade', 'free', '--period', 'monthly'], 'billing plans'],
  [['billing', 'trial'], 'billing plans'],
]
const warnings = [
  [['labels', 'archive', id('conversation_tag')], 'labels restore'],
  [['ticket-types', 'archive', id('ticket_type')], 'ticket-types restore'],
  [['sla', 'archive', id('sla_policy')], 'sla restore'],
  [
    [
      'tickets',
      'create-issue',
      id('ticket'),
      '--provider',
      'linear',
      '--message',
      'omit',
      '--revision',
      'a'.repeat(64),
    ],
    'tickets issue-preview',
  ],
]

function advice(text, command, expectedNote = note) {
  const example = 'quackback ' + command + placeholder
  assert.ok(text.includes(example + ' '), text)
  assert.equal(text.split(expectedNote).length, 2, text)
  assert.ok(!text.includes(name), text)
  return example
}

for (const variable of [false, true]) {
  const label = variable ? 'QUACKBACK_PROFILE' : '--profile'
  const flag = variable ? [] : selected
  const env = variable ? { ...store, QUACKBACK_PROFILE: name } : store
  test(
    'local errors keep ' + label + ' in the suggested read without selecting the default workspace',
    { skip: process.platform !== 'linux' },
    async (t) => {
      const { cli } = await sandbox(t)
      const data = {
        workspaceId: id('workspace'),
        principalId: id('principal'),
        scopePrincipalId: null,
        keyKind: 'personal',
        scopes: ['read:feedback'],
        capabilities: {},
      }
      const other = await mock(t, (_, send) => send({ data }))
      await cli(['auth', 'login', '--profile', 'other', '--url', other.origin, '--with-token'], {
        input: 'qb_SYNTHETIC_LOGIN\n',
        env: store,
      })
      const before = other.calls.length
      for (const [args, command] of invalid) {
        const r = await cli([...args, ...flag, ...(variable ? ['--human'] : [])], { env, code: 2 })
        if (!variable) assert.equal(r.error.code, 'invalid_usage')
        const text = variable ? r.stderr : [r.error.message, r.error.hint].join(' ')
        const printed = advice(text, command)
        // Simulate pasting the printed command into a fresh shell with a different default.
        const pasted = printed.replaceAll('"', '').split(' ').slice(1)
        const { error } = await cli(pasted, { env: store, code: 2 })
        assert.equal(error.code, 'invalid_usage')
        assert.match(error.message, /profile name/)
        assert.equal(other.calls.length, before)
      }
    }
  )
  test('offline warnings keep ' + label + ' without reading credentials', async (t) => {
    const { cli } = await sandbox(t)
    for (const [args, command] of warnings) {
      const r = await cli([...args, '--dry-run', ...flag, ...(variable ? ['--human'] : [])], {
        env: { ...env, TEST_PROFILE_FAILURE: 'lookup' },
      })
      if (!variable) assert.equal(r.meta.sent, false)
      if (variable) {
        assert.match(r.stdout, /"path": "\/api\/v1\//)
        assert.match(r.stdout, /"method": "(DELETE|POST|PATCH)"/)
      }
      advice(variable ? r.stdout : r.data.warnings.join(' '), command)
    }
  })
}

test('environment choices never send a suggested read to a conflicting workspace', async (t) => {
  const { cli } = await sandbox(t)
  const direct = await mock(t, (_, send) => send({ data: [] }))
  // Include empty values. The CLI treats a partial pair as a configuration error.
  const values = (value) => [value, '', undefined]
  for (const url of values(direct.origin)) {
    for (const key of values(direct.env.QUACKBACK_API_KEY)) {
      for (const source of ['flag', 'variable', 'none']) {
        const named = source !== 'none'
        const pair = url !== undefined || key !== undefined
        const env = {
          QUACKBACK_URL: url,
          QUACKBACK_API_KEY: key,
          QUACKBACK_PROFILE: source === 'variable' ? name : undefined,
        }
        for (const human of [false, true]) {
          const args = [...post, '--status', 'planned']
          if (source === 'flag') args.push(...selected)
          if (human) args.push('--human')
          const before = direct.calls.length
          const result = await cli(args, { env, code: 2 })
          const message = human ? result.stderr : result.error.message
          const needsKey = named && pair && process.platform === 'win32'
          const command = named
            ? advice(
                message,
                'statuses list',
                needsKey ? 'Saved profiles are unavailable on Windows.' : note
              )
            : 'quackback statuses list'
          assert.ok(message.includes(command + ' to find it.'))
          assert.equal(
            message.includes('Unset QUACKBACK_URL and QUACKBACK_API_KEY'),
            named && pair && !needsKey
          )
          if (needsKey) assert.ok(message.includes('remove --profile and unset QUACKBACK_PROFILE'))
          assert.ok(!message.includes(direct.origin))
          assert.ok(!message.includes(direct.env.QUACKBACK_API_KEY))
          assert.equal(direct.calls.length, before)

          // Paste the suggestion in this shell. Only a complete pair without a profile can send a request.
          const pasted = command.replaceAll('"', '').split(' ').slice(1)
          const allowed = !named && Boolean(url && key)
          const unconfigured = !named && !pair
          await cli(pasted, { env, code: allowed ? 0 : unconfigured ? 3 : 2 })
          const reads = direct.calls.slice(before).map((c) => [c.method, c.url.pathname])
          assert.deepEqual(reads, allowed ? [['GET', '/api/v1/statuses']] : [])
        }
      }
    }
  }
})

test('macOS supports saved profiles and Windows explains the environment pair', async (t) => {
  const { cli } = await sandbox(t)
  const direct = await mock(t, (_, send) => send({ data: [] }))
  for (const platform of ['darwin', 'win32']) {
    // Change only the CLI child process so Linux CI also checks this advice.
    const hook = "Object.defineProperty(process, 'platform', { value: '" + platform + "' })"
    const env = {
      ...direct.env,
      NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook),
    }
    const { error } = await cli([...post, '--status', 'planned', ...selected], { env, code: 2 })
    if (platform === 'darwin') {
      advice(error.message, 'statuses list')
      assert.match(error.message, /Unset QUACKBACK_URL/)
      continue
    }
    advice(error.message, 'statuses list', 'Saved profiles are unavailable on Windows.')
    assert.match(error.message, /Check QUACKBACK_URL and QUACKBACK_API_KEY/)
    assert.match(error.message, /remove --profile and unset QUACKBACK_PROFILE/)
    assert.doesNotMatch(error.message, /Unset QUACKBACK_URL/)
    assert.ok(!error.message.includes(direct.origin))
    assert.ok(!error.message.includes(direct.env.QUACKBACK_API_KEY))
  }
  assert.equal(direct.calls.length, 0)
})

test('local errors leave default and direct key commands unchanged', async (t) => {
  const { cli } = await sandbox(t)
  const direct = { QUACKBACK_URL: 'http://127.0.0.1:1', QUACKBACK_API_KEY: 'qb_SYNTHETIC_LOGIN' }
  for (const env of [{}, direct]) {
    const result = await cli([...post, '--status', 'planned'], { env, code: 2 })
    assert.equal(
      result.error.message,
      'Use a post_status_… ID for the new status. Run quackback statuses list to find it.'
    )
    const preview = await cli([...warnings[0][0], '--dry-run'], { env })
    assert.deepEqual(preview.data.warnings, [
      'This archives the label. Use quackback labels restore to restore it.',
    ])
  }
})

test('missing arguments, access checks and ticket IDs use the same placeholder', async (t) => {
  const { cli } = await sandbox(t)
  for (const [args, command] of [
    [['posts', 'get'], 'posts list'],
    [['access', 'check', 'wrong'], 'access permissions'],
    [['tickets', 'status', id('ticket'), '--status', 'open'], 'tickets statuses'],
    [[...post, '--status'], 'statuses list'],
    [[...post, '--status', id('post_status')], 'posts status-audience <post-id>'],
    [
      ['articles', 'update', id('article'), '--published-at', '2099-01-15T09:00:00Z'],
      'articles publish <article-id>',
    ],
  ]) {
    const { error } = await cli([...selected, ...args], { code: 2 })
    advice(error.message + ' ' + error.hint, command)
    assert.deepEqual(error.helpArgs, ['commands', ...args.slice(0, 2), '--json'])
  }
})

test('API calls that require a dedicated workflow keep the selected profile', async (t) => {
  const { cli } = await sandbox(t)
  for (const [path, action] of [
    ['/billing/reviews', 'billing upgrade'],
    ['/imports/plans', 'import plan'],
    ['/exports', 'exports start'],
  ]) {
    const r = await cli(['api', 'post', path, '--dry-run', ...selected], { code: 2 })
    advice(r.error.message, action)
  }
})
test('offline inspection and mapping errors keep the selected profile private', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('page.md', '# A page\n\nSample text.\n')
  const args = [
    'import',
    'inspect',
    'page.md',
    '--from',
    'markdown',
    '--profile',
    'qb_NEVER_REPEAT',
  ]
  const report = await cli([...args, '--write-map', 'mapping.json'])
  const hint = report.meta.planning.message
  for (const cmd of ['categories list', 'members list']) advice(hint, cmd)
  assert.ok(!JSON.stringify(report).includes('qb_NEVER_REPEAT'))
  await file('review.json', JSON.stringify({ source: 'markdown:example', version: 1, columns: {} }))
  const mapped = await cli([...args, '--map', 'review.json'])
  advice(mapped.meta.planning.message, 'categories list')
  assert.ok(!JSON.stringify(mapped).includes('qb_NEVER_REPEAT'))

  await file(
    'ready.json',
    JSON.stringify({
      version: 1,
      source: 'markdown:example',
      columns: {},
      targetCategoryId: id('kb_category'),
      authorId: id('principal'),
    })
  )
  const ready = await cli([...args, '--map', 'ready.json'])
  assert.equal(ready.meta.planning.status, 'ready')
  advice(ready.meta.planning.message, 'import plan')
  assert.match(ready.meta.planning.message, /Planning uploads/)
  assert.ok(!JSON.stringify(ready).includes('qb_NEVER_REPEAT'))
})

test('human inspection keeps each copyable command and profile on one line', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('page.md', '# Sample\n\nPrivate draft.\n')
  await file('review.json', JSON.stringify({ version: 1, source: 'markdown:example', columns: {} }))
  const args = ['import', 'inspect', 'page.md', '--from', 'markdown', '--human']
  const first = await cli(['import', ...selected, ...args.slice(1), '--write-map', 'template.json'])
  advice(first.stdout, 'categories list')
  advice(first.stdout, 'members list')
  for (const width of [24, 77]) {
    const columns = "Object.defineProperty(process.stdout,'columns',{value:" + width + '})'
    const env = {
      QUACKBACK_PROFILE: name,
      NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(columns),
    }
    const report = await cli(args, { env })
    advice(report.stdout, 'categories list')
    advice(report.stdout, 'members list')
    const mapped = await cli([...args, '--map', 'review.json'], { env })
    advice(mapped.stdout, 'categories list')
  }
})
