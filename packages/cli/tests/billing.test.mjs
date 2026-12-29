import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const workspaceId = 'workspace_' + suffix
const checkout = 'https://checkout.example.test/session/private'
const invoice = {
  id: 'sample',
  number: null,
  status: 'paid',
  amountCents: 1900,
  currency: 'usd',
  createdAt: '2026-01-02T00:00:00Z',
}

async function billing(t) {
  const { cli } = await sandbox(t)
  const me = {
    workspaceId,
    workspaceName: 'Billing example',
    keyKind: 'personal',
    principalId: 'principal_' + suffix,
    scopePrincipalId: 'principal_' + suffix,
    scopes: ['read:billing', 'write:billing'],
    capabilities: { billingRead: true, billingManage: true },
    deployment: {
      protocol: 1,
      hosting: 'cloud',
      browserLogin: true,
      billing: true,
      canUpgrade: true,
      canManageBilling: true,
      entitlements: {},
    },
  }
  const subscription = {
    plan: 'pro',
    planName: 'Pro',
    status: 'active',
    billingPeriod: 'monthly',
    canManageBilling: true,
    seats: { used: 1, pending: 0, limit: 5 },
  }
  const response = { invoices: [] }
  const { env, calls } = await mock(t, ({ method, url }, send) => {
    const path = method + ' ' + url.pathname
    if (path === 'GET /api/v1/me') return send({ data: me })
    if (path === 'GET /api/v1/billing') return send({ data: subscription })
    if (path === 'GET /api/v1/billing/plans')
      return send({
        data: {
          currency: 'usd',
          plans: [],
          brandingRemoval: { monthlyCents: 100, annualCents: 1000 },
        },
      })
    if (path === 'GET /api/v1/billing/invoices') return send({ data: response.invoices })
    send({ error: { code: 'UNEXPECTED' } }, 404)
  })
  const posts = () =>
    calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.url.pathname, body: c.body }))
  const run = (args, code = 0) => cli(['billing', ...args, '--json', '--no-input'], { env, code })
  const human = async (args) =>
    (await cli(['billing', ...args, '--human', '--no-input'], { env })).stdout
  return { run, human, me, response, calls, posts, subscription }
}

test('billing reads with overdue payments respect the key and available portal without extra requests', async (t) => {
  const { run, human, subscription, me, calls } = await billing(t)
  assert.equal((await run(['status'])).meta.note, undefined)
  assert.match(await human(['status']), /billing plans or quackback billing usage/)
  subscription.status = 'past_due'
  for (const [manage, portal, deployment] of [
    [true, true, true],
    [false, true, true],
    [true, false, true],
    [true, true, false],
  ]) {
    me.capabilities.billingManage = manage
    me.scopes = manage ? ['read:billing', 'write:billing'] : ['read:billing']
    subscription.canManageBilling = portal
    me.deployment.canManageBilling = deployment
    const start = calls.length
    const { data, meta } = await run(['status'])
    assert.deepEqual(data, subscription)
    assert.match(meta.note, /Payment is overdue.*quackback billing invoices/)
    assert.equal(meta.note.includes('quackback billing open'), manage && portal && deployment)
    assert.equal(meta.note.includes('billing administrator'), !manage)
    assert.equal(meta.note.includes('Settings > Billing'), manage && !(portal && deployment))
    const text = await human(['status'])
    assert.ok(text.includes(meta.note))
    assert.doesNotMatch(text, /billing usage/)
    assert.deepEqual(
      calls.slice(start).map((call) => call.method + ' ' + call.url.pathname),
      ['GET /api/v1/me', 'GET /api/v1/billing', 'GET /api/v1/me', 'GET /api/v1/billing']
    )
  }
})

test('a zero amount points to the full invoice without guessing the credit or exposing a link', async (t) => {
  const { run, human, response, posts } = await billing(t)
  response.invoices.push({ ...invoice, hostedUrl: checkout })
  assert.equal((await run(['invoices'])).meta.note, undefined)
  response.invoices[0].amountCents = 0
  const result = await run(['invoices'])
  assert.deepEqual(result.data, [{ ...invoice, amountCents: 0 }])
  assert.match(result.meta.note, /zero amount.*Settings > Billing.*check for credits/)
  const text = await human(['invoices'])
  assert.match(text, /0\.00 USD/)
  assert.ok(text.includes(result.meta.note))
  assert.doesNotMatch(text, /https?:\/\//i)
  assert.doesNotMatch(JSON.stringify(result), /https?:\/\//i)
  assert.deepEqual(posts(), [])
})

test('billing reads for open invoices give a next step even when the subscription is still active', async (t) => {
  const { run, human, me, response, calls } = await billing(t)
  const row = { ...invoice, status: 'open' }
  response.invoices.push(row)
  assert.equal((await run(['status'])).data.status, 'active')
  const start = calls.length
  const result = await run(['invoices'])
  assert.deepEqual(result.data, [row])
  assert.match(result.meta.note, /open invoices.*billing open/)
  assert.doesNotMatch(result.meta.note, /failed|overdue/)
  assert.ok((await human(['invoices'])).includes(result.meta.note))
  me.deployment.canManageBilling = false
  assert.doesNotMatch((await run(['invoices'])).meta.note, /billing open/)
  me.capabilities.billingManage = false
  me.scopes = ['read:billing']
  me.deployment.canManageBilling = true
  const readOnly = await run(['invoices'])
  assert.match(readOnly.meta.note, /billing administrator/)
  assert.doesNotMatch(readOnly.meta.note, /billing open/)
  for (const state of ['uncollectible', 'draft', 'unknown']) {
    row.status = state
    assert.match((await run(['invoices'])).meta.note, /confirm the payment status/)
  }
  row.status = 'void'
  assert.equal((await run(['invoices'])).meta.note, undefined)
  assert.ok(
    calls
      .slice(start)
      .every(
        (call) =>
          call.method === 'GET' &&
          ['/api/v1/me', '/api/v1/billing/invoices'].includes(call.url.pathname)
      )
  )
})

const scheduled = {
  planId: 'pro',
  billingPeriod: 'annual',
  effectiveAt: '2031-08-01T12:00:00.000Z',
  brandingRemoval: true,
  revision: 'c0074ee2-4105-4fea-a1eb-c0762579b15e',
}

test('billing reads show the scheduled plan separately and suggest an authorized next step', async (t) => {
  const { human, run, subscription, me, posts } = await billing(t)
  Object.assign(subscription, {
    plan: 'business',
    planName: 'Business',
    scheduledDowngrade: scheduled,
  })
  const text = await human(['status'])
  assert.match(text, /Plan\s+Business · monthly · active/)
  assert.match(text, /Scheduled\s+pro · annual · add branding removal · 2031-08-01/)
  assert.match(text, /quackback billing open/)
  assert.doesNotMatch(text, new RegExp(scheduled.revision))
  me.capabilities.billingManage = false
  subscription.status = 'past_due'
  const { data, meta } = await run(['status'])
  assert.deepEqual(data.scheduledDowngrade, scheduled)
  assert.match(meta.note, /overdue.*billing invoices.*Ask a billing administrator to cancel/)
  assert.doesNotMatch(meta.note, /billing resume/)
  assert.deepEqual(posts(), [])
})

test('billing reads direct plan comparisons to workspace settings', async (t) => {
  const { human } = await billing(t)
  assert.match(await human(['plans']), /quackback billing open/)
})

test('billing routes outside the read list fail before sending a request', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({}, 404))
  for (const [method, path] of [
    ['post', 'changes'],
    ['post', 'reviews'],
    ['post', 'portal'],
    ['put', 'limits/board'],
    ['get', 'reviews/12345678-1234-4123-8123-123456789abc'],
  ]) {
    for (const prefix of ['/billing/', '/api/v1/billing/']) {
      const args = ['api', method, prefix + path]
      if (method !== 'get') args.push('--yes')
      const result = await cli(args, { env, code: 2 })
      assert.equal(result.error.code, 'invalid_usage')
      assert.doesNotMatch(result.error.message, /billing (upgrade|apply)/)
    }
  }
  assert.equal(calls.length, 0)
})

test('billing open prints the workspace page and launches only in a human terminal', async (t) => {
  const { cli } = await sandbox(t)
  const { env, origin, calls } = await mock(t, (_, send) => send({}, 404))
  const url = origin + '/admin/settings/billing'
  const setup = `
    import processes from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    if (process.env.TEST_TTY)
      for (const stream of [process.stdin, process.stdout, process.stderr])
        Object.defineProperty(stream, 'isTTY', { value: true })
    processes.spawn = (program, args, options) => {
      process.stderr.write(JSON.stringify({ args, shell: options.shell, key: options.env.QUACKBACK_API_KEY }))
      return { on() {}, unref() {} }
    }
    syncBuiltinESMExports()
  `
  env.NODE_OPTIONS = '--import=data:text/javascript,' + encodeURIComponent(setup)
  const args = ['billing', 'open']
  const piped = await cli([...args, '--human'], { env })
  assert.deepEqual(piped, { stdout: url + '\n', stderr: '' })
  assert.deepEqual((await cli(args, { env })).data, { url })
  env.TEST_TTY = '1'
  assert.deepEqual((await cli([...args, '--json'], { env })).data, { url })
  const terminal = await cli(args, { env, raw: true })
  assert.equal(terminal.stdout, url + '\n')
  const launched = JSON.parse(terminal.stderr)
  assert.deepEqual(launched, {
    args: process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url],
    shell: false,
  })
  assert.equal(calls.length, 0)
})

test('billing open uses a validated workspace origin without needing a key', async (t) => {
  const { cli } = await sandbox(t)
  const args = ['billing', 'open', '--json']
  const env = { QUACKBACK_URL: 'https://workspace.example.test/' }
  const result = await cli(args, { env })
  assert.deepEqual(result.data, { url: 'https://workspace.example.test/admin/settings/billing' })
  for (const url of [
    'https://workspace.example.test/private',
    'https://user@workspace.example.test',
    'http://workspace.example.test',
  ]) {
    const rejected = await cli(args, { env: { QUACKBACK_URL: url }, code: 2 })
    assert.equal(rejected.error.code, 'invalid_usage')
  }
})

if (process.platform === 'linux')
  test('billing open uses the selected saved workspace with the keyring locked', async (t) => {
    const { cli } = await sandbox(t)
    const env = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
    const origins = []
    for (const profile of ['first', 'second']) {
      const { origin } = await mock(t, (_, send) =>
        send({
          data: {
            workspaceId,
            principalId: 'principal_' + suffix,
            scopePrincipalId: null,
            keyKind: 'workspace',
            scopes: [],
            capabilities: {},
          },
        })
      )
      origins.push(origin)
      await cli(['auth', 'login', '--profile', profile, '--url', origin, '--with-token'], {
        env,
        input: 'qb_SYNTHETIC_LOGIN\n',
      })
    }
    const { data } = await cli(['billing', 'open', '--profile', 'second'], {
      env: { ...env, TEST_PROFILE_FAILURE: 'lookup' },
    })
    assert.deepEqual(data, { url: origins[1] + '/admin/settings/billing' })
  })
