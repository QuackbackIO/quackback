import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const workspaceId = 'workspace_' + suffix
const reviewId = '12345678-1234-4123-8123-123456789abc'
const revision = 'a'.repeat(64)
const selection = { action: 'upgrade', planId: 'pro', billingPeriod: 'monthly' }
const upgrade = ['upgrade', 'pro', '--period', 'monthly']
const apply = ['apply', 'review.json']
const trialCancellationWarning =
  'This ends your trial now. The workspace moves to Free unless another plan applies. This change does not cancel billing for any separate branding add-on.'
const checkout = 'https://checkout.example.test/session/private'
// Check both parts so the test also catches a partial link in CLI output.
const privateLinkParts = /checkout\.example\.test|\/session\/private/i
const invoice = {
  id: 'sample',
  number: null,
  status: 'paid',
  amountCents: 1900,
  currency: 'usd',
  createdAt: '2026-01-02T00:00:00Z',
}
const other = 'workspace_01h455vb4pex5vsknk084sn02r'

async function billing(t) {
  const { cli, cwd } = await sandbox(t)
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
  const review = {
    workspaceId,
    reviewId,
    revision,
    status: 'reviewed',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    terms: {
      selection,
      currentPlan: 'free',
      currentPeriod: null,
      currentStatus: null,
      planId: 'pro',
      billingPeriod: 'monthly',
      currency: 'usd',
      planCents: 2500,
      addOnCents: null,
      trialDays: null,
      trialEndsAt: null,
      cancellationAt: null,
      renewalAt: null,
      brandingRemoved: false,
      trialActive: false,
      impact: null,
    },
  }
  const receipt = {
    workspaceId,
    reviewId,
    replayed: false,
    status: 'checkout_required',
    url: checkout,
  }
  const subscription = {
    plan: 'pro',
    planName: 'Pro',
    status: 'active',
    billingPeriod: 'monthly',
    canManageBilling: true,
    seats: { used: 1, pending: 0, limit: 5 },
  }
  const response = { status: 200, invoices: [] }
  const { env, calls } = await mock(t, ({ method, url }, send, res) => {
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
    if (path === 'POST /api/v1/billing/reviews' && response.status === 413)
      return send({ error: { code: 'UNAVAILABLE' } }, 413)
    if (path === 'POST /api/v1/billing/reviews' && response.reviewError)
      return send({ error: { code: response.reviewError } }, 409)
    if (path === 'GET /api/v1/billing/invoices') return send({ data: response.invoices })
    if (path === 'POST /api/v1/billing/reviews' && response.status === 409)
      return send({ error: { code: 'BILLING_PENDING' } }, 409)
    if (
      path === 'POST /api/v1/billing/reviews' ||
      path === 'GET /api/v1/billing/reviews/' + reviewId
    )
      return send({ data: review })
    if (path === 'POST /api/v1/billing/changes' && response.disconnect) return res.destroy()
    if (path === 'POST /api/v1/billing/changes')
      return response.status === 200
        ? send({ data: receipt })
        : send(
            {
              error: {
                code:
                  response.errorCode ??
                  (response.status === 409 ? 'BILLING_DECLINED' : 'UNAVAILABLE'),
              },
            },
            response.status
          )
    send({ error: { code: 'UNEXPECTED' } }, 404)
  })
  const posts = () =>
    calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.url.pathname, body: c.body }))
  const run = (args, code = 0) => cli(['billing', ...args, '--json', '--no-input'], { env, code })
  const human = async (args) =>
    (await cli(['billing', ...args, '--human', '--no-input'], { env })).stdout
  const file = join(cwd, 'review.json')
  async function save() {
    const result = await run([...upgrade, '--out', 'review.json'])
    assert.equal(result.meta.applied, false)
    assert.deepEqual(posts(), [
      { path: '/api/v1/billing/reviews', body: { workspaceId, selection } },
    ])
    assert.doesNotMatch(await readFile(file, 'utf8'), privateLinkParts)
    if (process.getuid) assert.equal((await stat(file)).mode & 0o777, 0o600)
  }
  const preview = (args) => cli(['billing', ...args, '--dry-run', '--human'], { env })
  return {
    cli,
    env,
    cwd,
    run,
    save,
    posts,
    review,
    receipt,
    response,
    file,
    me,
    calls,
    preview,
    subscription,
    human,
  }
}

test('overdue payment guidance respects the key and available portal without extra requests', async (t) => {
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
    assert.equal(
      meta.note.includes('quackback billing portal --help'),
      manage && portal && deployment
    )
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

test('open invoices give a next step even when the subscription is still active', async (t) => {
  const { run, human, me, response, calls } = await billing(t)
  const row = { ...invoice, status: 'open' }
  response.invoices.push(row)
  assert.equal((await run(['status'])).data.status, 'active')
  const start = calls.length
  const result = await run(['invoices'])
  assert.deepEqual(result.data, [row])
  assert.match(result.meta.note, /open invoices.*billing portal --help/)
  assert.doesNotMatch(result.meta.note, /failed|overdue/)
  assert.ok((await human(['invoices'])).includes(result.meta.note))
  me.deployment.canManageBilling = false
  assert.doesNotMatch((await run(['invoices'])).meta.note, /billing portal/)
  me.capabilities.billingManage = false
  me.scopes = ['read:billing']
  me.deployment.canManageBilling = true
  const readOnly = await run(['invoices'])
  assert.match(readOnly.meta.note, /billing administrator/)
  assert.doesNotMatch(readOnly.meta.note, /billing portal/)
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

for (const [command, suggestion] of [
  [['status'], 'billing resume'],
  [['plans'], 'billing upgrade'],
  [['review', reviewId], 'billing apply'],
]) {
  test('billing ' + command[0] + ' suggests changes only when accepted', async (t) => {
    const { human, me, subscription } = await billing(t)
    Object.assign(subscription, { plan: 'business', scheduledDowngrade: scheduled })
    for (const flag of [undefined, true, false]) {
      me.deployment.subscriptionChanges = flag
      const text = await human(command)
      assert.equal(text.includes(suggestion), flag !== false, text)
      assert.equal(text.includes('Open Plan & billing in your workspace settings.'), flag === false)
    }
  })
}

test('apply stops before confirmation if the server no longer reports hosting', async (t) => {
  const { me, save, run, posts } = await billing(t)
  await save()
  delete me.deployment
  const { error } = await run(apply, 1)
  assert.match(error.message, /did not report.*newer CLI/)
  assert.equal(posts().length, 1)
})

test('apply checks the current switch before confirmation and still returns stored results', async (t) => {
  const { me, save, run, review, posts } = await billing(t)
  await save()
  for (const flag of [undefined, true, false]) {
    me.deployment.subscriptionChanges = flag
    const blocked = flag === false
    const { error } = await run(apply, blocked ? 1 : 3)
    assert.equal(error.code, blocked ? 'billing_unavailable' : 'confirmation_required')
    if (blocked) assert.match(error.message, /Open Plan & billing in your workspace settings/)
  }
  assert.equal((await run([...apply, '--yes'], 1)).error.code, 'billing_unavailable')
  review.status = 'updated'
  const { data } = await run(apply)
  assert.equal(data.replayed, true)
  assert.equal(data.status, 'updated')
  assert.equal(posts().length, 1)
})

for (const step of ['preview', 'apply']) {
  test('disabled billing changes direct ' + step + ' to workspace settings', async (t) => {
    const { run, save, response, posts } = await billing(t)
    if (step === 'apply') await save()
    response.status = 409
    response.reviewError = 'BILLING_CHANGES_OFF'
    response.errorCode = 'BILLING_CHANGES_OFF'
    const { error } = await run(
      step === 'apply' ? [...apply, '--yes'] : [...upgrade, '--dry-run'],
      1
    )
    assert.equal(error.serverCode, 'BILLING_CHANGES_OFF')
    assert.equal(error.retryable, false)
    assert.equal(error.message, 'Subscription changes through the API are off.')
    assert.equal(error.hint, 'Open Plan & billing in your workspace settings.')
    assert.equal(posts().length, step === 'apply' ? 2 : 1)
  })
}

test('a billing hold explains the wait without retrying the request', async (t) => {
  const { run, response, posts } = await billing(t)
  response.status = 409
  const { error } = await run([...upgrade, '--dry-run'], 1)
  assert.equal(error.serverCode, 'BILLING_PENDING')
  assert.equal(error.retryable, false)
  assert.match(
    error.hint,
    /11 minutes.*Do not repeat.*original review.*billing status.*billing invoices/
  )
  assert.equal(posts().length, 1)
})

for (const [code, next] of [
  ['BILLING_OUT_OF_SYNC', /billing status.*plan and renewal date.*support/],
  ['BILLING_LEGACY_CHANGE_PENDING', /previous plan change.*Contact support.*Do not repeat/],
  ['BILLING_INTERVAL_CONFLICT', /add-on.*billing status.*--period/],
  ['BILLING_NOT_DOWNGRADE', /lower plan.*end a trial.*billing cancel --dry-run/],
  ['BILLING_DOWNGRADE_PENDING', /downgrade.*billing resume --dry-run/],
  ['BILLING_USE_RESUME', /set to end.*billing resume --dry-run/],
]) {
  test(code + ' guides the caller without suggesting a failed payment', async (t) => {
    const { run, response, posts } = await billing(t)
    await run([...upgrade, '--out', 'review.json'])
    response.status = 409
    response.errorCode = code
    const { error } = await run([...apply, '--yes'], 1)
    assert.equal(error.serverCode, code)
    assert.equal(error.retryable, false)
    assert.match(error.hint, next)
    assert.doesNotMatch(error.message + error.hint, /declined|payment method/i)
    assert.equal(posts().length, 2)
  })
}

test('a review separates unsubmitted, expired and declined outcomes from a pending change', async (t) => {
  const { run, human, review, posts } = await billing(t)
  const args = ['review', reviewId]
  const open = await run(args)
  assert.match(
    open.meta.note,
    /no submission recorded.*billing apply.*original review file.*wait for expiry/i
  )
  assert.ok((await human(args)).includes(open.meta.note))
  review.expiresAt = '2000-01-01T00:00:00Z'
  const expired = await run(args)
  assert.match(expired.meta.note, /no submission recorded.*expired.*this device.*billing status/i)
  const text = await human(args)
  assert.ok(text.includes(expired.meta.note))
  assert.doesNotMatch(text, /billing apply|Applying may charge/)
  review.status = 'declined'
  const declined = await run(args)
  assert.match(declined.meta.note, /declined.*billing status.*new review/)
  assert.ok((await human(args)).includes(declined.meta.note))
  review.status = 'pending'
  assert.match((await run(args)).meta.note, /Do not repeat/)
  assert.deepEqual(posts(), [])
})

test('trial and cancellation receipts explain the outcome without guessing a date', async (t) => {
  const { run, human, review, me, posts } = await billing(t)
  for (const [status, expected] of [
    ['started', /the trial started/i],
    ['already_started', /the trial had already started/i],
    ['scheduled', /scheduled this change/i],
    ['downgraded', /recorded a downgrade/i],
  ]) {
    const trial = status.endsWith('started')
    Object.assign(review.terms, {
      selection: trial ? { action: 'trial', planId: 'pro' } : { action: 'cancel' },
      currentPlan: trial ? 'free' : 'pro',
      currentStatus: trial ? null : 'active',
      currentPeriod: trial ? null : 'monthly',
      planId: trial ? 'pro' : 'free',
      billingPeriod: null,
      renewalAt: trial ? null : '2031-04-04T00:00:00Z',
      planCents: trial ? null : 0,
      trialDays: trial ? 14 : null,
      impact: trial ? null : { planId: 'free', issues: [], info: [], featuresDisabled: [] },
    })
    review.status = status
    me.deployment.billing = true
    const { meta } = await run(['review', reviewId])
    assert.match(meta.note, expected)
    assert.match(meta.note, /quackback billing status/)
    assert.doesNotMatch(meta.note, /2031|charge|billing invoices/)
    assert.ok((await human(['review', reviewId])).includes(meta.note))
    me.deployment.billing = false
    const held = await run(['review', reviewId])
    assert.match(held.meta.note, expected)
    assert.match(held.meta.note, /billing data is unavailable/)
  }
  assert.deepEqual(posts(), [])
})

test('cancellation and trial previews explain missing dates and charges without a support step', async (t) => {
  const { run, preview, review, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'trial', planId: 'pro' },
    trialDays: 14,
    planCents: null,
    billingPeriod: null,
  })
  const trial = await run(['trial', 'pro', '--dry-run'])
  assert.match(
    trial.meta.note,
    /does not start a paid plan or charge you.*billing status after you approve to see when it ends/
  )
  assert.ok((await preview(['trial', 'pro'])).stdout.includes(trial.meta.note))
  assert.ok((await run(['review', reviewId])).meta.note.includes(trial.meta.note))
  Object.assign(review.terms, {
    selection: { action: 'cancel' },
    currentPlan: 'pro',
    currentStatus: 'active',
    currentPeriod: 'monthly',
    billingPeriod: null,
    renewalAt: '2031-04-04T00:00:00Z',
    planId: 'free',
    planCents: 0,
    trialDays: null,
    impact: { planId: 'free', issues: [], info: [], featuresDisabled: [] },
  })
  const cancel = await run(['cancel', '--out', 'cancel.json'])
  assert.match(
    cancel.meta.note,
    /does not show the end date.*After approval, run quackback billing status.*any scheduled end date/
  )
  const text = (await preview(['cancel'])).stdout
  assert.ok(text.includes(cancel.meta.note))
  assert.doesNotMatch(text, /Starts|keep your current plan until renewal/)
  for (const note of [trial.meta.note, cancel.meta.note]) assert.doesNotMatch(note, /support/)
  assert.doesNotMatch(cancel.meta.note, /ends your trial/)
  review.terms.impact.issues.push({ message: 'Too many boards' })
  const blocked = await run(['cancel', '--dry-run'])
  assert.equal(blocked.meta.blocked, true)
  assert.match(blocked.meta.note, /Resolve the plan limits/)
  assert.ok(posts().every((p) => p.path === '/api/v1/billing/reviews'))
})

test('canceling an active trial says that it ends now, and an ended trial keeps the general check', async (t) => {
  const { run, preview, review, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'cancel' },
    currentPlan: 'pro',
    currentStatus: null,
    currentPeriod: null,
    billingPeriod: null,
    renewalAt: null,
    trialActive: true,
    trialEndsAt: '2031-04-04T00:00:00Z',
    planId: 'free',
    planCents: 0,
    impact: { planId: 'free', issues: [], info: [], featuresDisabled: [] },
  })
  await run(['cancel', '--out', 'review.json'])
  assert.equal((await run(apply, 3)).error.action, 'End the trial')
  const active = await run(['cancel', '--dry-run'])
  assert.equal(active.meta.note, trialCancellationWarning)
  assert.doesNotMatch(active.meta.note, /end date|support/)
  assert.ok((await preview(['cancel'])).stdout.includes(active.meta.note))
  assert.ok((await run(['review', reviewId])).meta.note.includes(active.meta.note))
  Object.assign(review.terms, { trialActive: false, trialEndsAt: null })
  const ended = await run(['cancel', '--dry-run'])
  assert.match(ended.meta.note, /does not show the end date.*any scheduled end date/)
  assert.doesNotMatch(ended.meta.note, /ends your trial/)
  assert.ok(posts().every((p) => p.path === '/api/v1/billing/reviews'))
})

function activeTrialCancellation(review, brandingRemoved) {
  Object.assign(review.terms, {
    selection: { action: 'cancel' },
    currentPlan: 'pro',
    billingPeriod: null,
    trialActive: true,
    trialEndsAt: '2031-04-04T00:00:00Z',
    planId: 'free',
    planCents: 0,
    brandingRemoved,
    impact: { planId: 'free', issues: [], info: [], featuresDisabled: ['SSO'] },
  })
}

test('a trial preview distinguishes the requested Free plan from the plan that may apply', async (t) => {
  const { run, preview, human, review, posts } = await billing(t)
  activeTrialCancellation(review, true)
  const dry = await run(['cancel', '--dry-run'])
  assert.deepEqual(dry.data.terms, review.terms)
  assert.equal(dry.meta.note, trialCancellationWarning)
  for (const output of [(await preview(['cancel'])).stdout, await human(['review', reviewId])]) {
    assert.match(output, /Change +End the trial/)
    assert.match(output, /Requested plan +free/)
    assert.match(output, /Requested price +US\$0\.00/)
    assert.match(output, /May lose +SSO/)
    assert.match(output, /Original trial end +2031-04-04/)
    assert.doesNotMatch(output, /Move the workspace to Free|^Lose +SSO|^Plan +free|still billed/m)
    assert.equal(output.split(trialCancellationWarning).length, 2)
  }
  review.terms.impact.issues.push({ message: 'Too many boards' })
  const blocked = await run(['cancel', '--dry-run'])
  assert.equal(blocked.meta.blocked, true)
  assert.doesNotMatch(blocked.meta.note, /ends your trial now|billing for any separate branding/)
  const blockedText = (await preview(['cancel'])).stdout
  assert.match(blockedText, /Blocked +Too many boards/)
  review.terms.impact.issues = []
  review.expiresAt = '2000-01-01T00:00:00Z'
  const expiredText = await human(['review', reviewId])
  assert.match(expiredText, /review has expired/)
  for (const text of [blockedText, expiredText]) {
    assert.match(text, /Change +End the trial/)
    assert.match(text, /Requested plan +free/)
    assert.doesNotMatch(text, /ends your trial now|Move the workspace to Free|billing apply/)
  }
  assert.ok(posts().every((p) => p.path === '/api/v1/billing/reviews'))
})

for (const branding of [false, true]) {
  test(
    'an active trial cancellation receipt reports the result ' +
      (branding ? 'with branding removal' : 'without branding removal'),
    async (t) => {
      const { run, human, review, receipt, posts, me } = await billing(t)
      activeTrialCancellation(review, branding)
      const saved = await run(['cancel', '--out', 'review.json'])
      assert.equal(saved.meta.note, trialCancellationWarning)
      receipt.status = 'downgraded'
      delete receipt.url
      const first = await run([...apply, '--yes'])
      assert.equal(first.data.replayed, false)
      const note = first.meta.note
      assert.match(
        note,
        /trial ended\. This change did not cancel billing for any separate branding add-on\..*billing status/i
      )
      assert.equal(note.split('branding add-on').length, 2)
      assert.match(note, /Updates can take time to appear\. Check quackback billing status/)
      assert.doesNotMatch(
        note,
        /2031|now|will end|scheduled|you ended|this command|stays active|still billed|is Free|moved to Free|downgraded/i
      )
      review.status = 'downgraded'
      const replay = await run([...apply, '--yes'])
      assert.equal(replay.data.replayed, true)
      assert.equal(replay.meta.note, note)
      const lookup = ['review', reviewId]
      const checked = await run(lookup)
      assert.equal(checked.meta.note, note)
      assert.equal(checked.data.status, 'downgraded')
      assert.equal(checked.data.terms.planId, 'free')
      assert.deepEqual(checked.data.terms.impact.featuresDisabled, ['SSO'])
      assert.equal(checked.data.terms.trialEndsAt, saved.data.terms.trialEndsAt)
      for (const args of [[...apply, '--yes'], lookup]) {
        const text = await human(args)
        assert.equal(text.split(note).length, 2)
        assert.doesNotMatch(
          text,
          /Trial ends |2031-04-04|Current subscription includes|moved to Free|downgraded|Lose +SSO|Plan +free/i
        )
        assert.ok(text.includes(reviewId))
        if (args === lookup) assert.match(text, /Request +Move the workspace to Free/)
      }
      me.deployment.billing = false
      const held = await run(lookup)
      assert.match(
        held.meta.note,
        /trial ended\. This change did not cancel billing.*separate branding add-on.*billing data is unavailable/i
      )
      assert.equal(posts().filter((p) => p.path === '/api/v1/billing/changes').length, 1)
    }
  )
}

test('the first active trial cancellation receipt in text describes that change only', async (t) => {
  const { run, human, review, receipt, posts } = await billing(t)
  activeTrialCancellation(review, true)
  await run(['cancel', '--out', 'review.json'])
  receipt.status = 'downgraded'
  delete receipt.url
  const first = await human([...apply, '--yes'])
  review.status = 'downgraded'
  const stored = await run(['review', reviewId])
  assert.ok(first.includes(reviewId))
  assert.equal(first.split(stored.meta.note).length, 2)
  assert.match(
    first,
    /trial ended\. This change did not cancel billing.*separate branding add-on.*billing status/i
  )
  assert.doesNotMatch(
    first,
    /stays active|still billed|previous result|Trial ends |2031-04-04|moved to Free|downgraded/i
  )
  assert.equal(posts().filter((p) => p.path === '/api/v1/billing/changes').length, 1)
})

test('a billing review size refusal does not suggest shortening the selection', async (t) => {
  const { run, response, posts } = await billing(t)
  response.status = 413
  const { error } = await run([...upgrade, '--out', 'review.json'], 1)
  assert.equal(error.code, 'too_large')
  assert.match(error.hint, /server.*proxy/)
  assert.doesNotMatch(error.hint, /shorten|fewer items/i)
  assert.deepEqual(
    posts().map((p) => p.path),
    ['/api/v1/billing/reviews']
  )
})

test('a billing apply size refusal points to the server and proxy limits', async (t) => {
  const { run, response, posts, save } = await billing(t)
  await save()
  response.status = 413
  const { error } = await run([...apply, '--yes'], 1)
  assert.equal(error.code, 'too_large')
  assert.match(error.hint, /server.*proxy/)
  assert.doesNotMatch(error.hint, /shorten|fewer items/i)
  assert.equal(posts().filter((p) => p.path === '/api/v1/billing/changes').length, 1)
})

test('a stale trial cancellation does not claim a move to Free', async (t) => {
  const { run, review, response, posts } = await billing(t)
  activeTrialCancellation(review, true)
  await run(['cancel', '--out', 'review.json'])
  response.status = 412
  response.errorCode = 'BILLING_STALE'
  const refused = await run([...apply, '--yes'], 1)
  assert.equal(refused.error.serverCode, 'BILLING_STALE')
  assert.doesNotMatch(JSON.stringify(refused), /trial ended|did not cancel billing|moved to Free/i)
  review.terms.trialActive = false
  const changed = await run([...apply, '--yes'], 1)
  assert.equal(changed.error.code, 'review_mismatch')
  assert.equal(posts().filter((p) => p.path === '/api/v1/billing/changes').length, 1)
})

test('an uncertain or scheduled trial cancellation does not claim a move to Free', async (t) => {
  const { run, human, review, posts } = await billing(t)
  activeTrialCancellation(review, true)
  for (const status of ['pending', 'declined', 'unknown', 'scheduled']) {
    review.status = status
    const { meta } = await run(['review', reviewId])
    assert.doesNotMatch(meta.note, /trial ended|did not cancel billing|moved to Free/i)
    assert.match(meta.note, /billing status/)
    const output = await human(['review', reviewId])
    assert.ok(output.includes(meta.note))
    assert.match(output, /Request +End the trial/)
    assert.match(output, /Requested plan +free/)
    assert.match(output, /May lose +SSO/)
    assert.doesNotMatch(
      output,
      /ends your trial now|Move the workspace to Free|^Lose +SSO|^Plan +free/m
    )
  }
  assert.deepEqual(posts(), [])
})

test('a refused trial gives setup and eligibility checks without blaming a card provider', async (t) => {
  const { run, response, review, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'trial', planId: 'pro' },
    trialDays: 14,
    planCents: null,
    billingPeriod: null,
  })
  await run(['trial', 'pro', '--out', 'review.json'])
  response.status = 409
  const { error } = await run([...apply, '--yes'], 1)
  assert.equal(error.serverCode, 'BILLING_DECLINED')
  assert.equal(error.code, 'conflict')
  assert.equal(error.retryable, false)
  assert.match(error.hint, /setup.*trial.*billing status.*billing plans/)
  assert.doesNotMatch(error.message + error.hint, /provider|card|payment/i)
  review.status = 'declined'
  const replay = await run([...apply, '--yes'], 1)
  assert.equal(replay.error.code, 'billing_declined')
  assert.equal(replay.error.hint, error.hint)
  assert.equal(posts().length, 2)
})

test('an updated plan can still have an unpaid invoice, including on replay', async (t) => {
  const { save, run, human, review, receipt, posts } = await billing(t)
  await save()
  receipt.status = 'updated'
  delete receipt.url
  const first = await run([...apply, '--yes'])
  assert.deepEqual(first.data, receipt)
  assert.match(first.meta.note, /Payment may still be due.*quackback billing invoices/)
  review.status = 'updated'
  const replay = await run([...apply, '--yes'])
  assert.deepEqual(replay.data, { ...receipt, replayed: true })
  assert.equal(replay.meta.note, first.meta.note)
  assert.ok((await human([...apply, '--yes'])).includes(first.meta.note))
  const result = await run(['review', reviewId])
  assert.deepEqual(result.data, review)
  assert.equal(result.meta.note, first.meta.note)
  const text = await human(['review', reviewId])
  assert.match(text, /Before +free/)
  assert.doesNotMatch(text, /Applying may charge|Expires|Now +free/)
  assert.ok(text.includes(first.meta.note))
  assert.match(text, /quackback billing status/)
  assert.equal(posts().length, 2)
})

test('other paid plan changes and branding point to invoices on updated receipts only', async (t) => {
  const { run, review, posts } = await billing(t)
  for (const action of ['switch', 'downgrade', 'branding']) {
    Object.assign(review.terms, {
      currentPlan: action === 'downgrade' ? 'business' : 'pro',
      currentPeriod: action === 'switch' ? 'annual' : 'monthly',
      currentStatus: 'active',
      selection:
        action === 'branding' ? { action, billingPeriod: 'monthly' } : { ...selection, action },
      planCents: action === 'branding' ? null : 2500,
      addOnCents: action === 'branding' ? 5900 : null,
      impact:
        action === 'downgrade'
          ? { planId: 'pro', issues: [], info: [], featuresDisabled: [] }
          : null,
    })
    review.status = 'updated'
    const { meta } = await run(['review', reviewId])
    assert.match(meta.note, /billing invoices/)
    assert.equal(meta.note.includes('credits'), action === 'downgrade')
    review.status = 'scheduled'
    assert.equal((await run(['review', reviewId])).meta.note, undefined)
  }
  assert.deepEqual(posts(), [])
})

const scheduled = {
  planId: 'pro',
  billingPeriod: 'annual',
  effectiveAt: '2031-08-01T12:00:00.000Z',
  brandingRemoval: true,
  revision: 'c0074ee2-4105-4fea-a1eb-c0762579b15e',
}

for (const change of ['upgrade', 'switch', 'branding', 'downgrade', 'dated downgrade']) {
  test(change + ' explains the same billing effect before approval in text and JSON', async (t) => {
    const { run, review, posts, preview, cli, env } = await billing(t)
    const dated = change === 'dated downgrade'
    const action = dated ? 'downgrade' : change
    const args =
      action === 'branding'
        ? [action, '--period', 'monthly']
        : [action, 'pro', '--period', 'monthly']
    if (action !== 'upgrade') {
      Object.assign(review.terms, {
        currentPlan: action === 'downgrade' ? 'business' : 'pro',
        currentPeriod: action === 'switch' ? 'annual' : 'monthly',
        currentStatus: 'active',
        selection:
          action === 'branding' ? { action, billingPeriod: 'monthly' } : { ...selection, action },
        planCents: action === 'branding' ? null : 2500,
        addOnCents: action === 'branding' ? 5900 : null,
        impact:
          action === 'downgrade'
            ? { planId: 'pro', issues: [], info: [], featuresDisabled: [] }
            : null,
        ...(dated ? { effectiveAt: scheduled.effectiveAt } : {}),
      })
    }
    const saved = await run([...args, '--out', 'review.json'])
    const dry = await run([...args, '--dry-run'])
    const lookup = await run(['review', reviewId])
    const text = await preview(args)
    const refused = await run(apply, 3)
    const human = await cli(['billing', ...apply, '--human', '--no-input'], { env, code: 3 })
    assert.deepEqual(
      posts().map((p) => p.path),
      Array(3).fill('/api/v1/billing/reviews')
    )
    assert.equal(refused.error.code, 'confirmation_required')
    assert.equal(refused.error.resource, reviewId)
    assert.deepEqual(refused.error.warnings, [saved.meta.note])
    assert.equal(dry.meta.note, saved.meta.note)
    assert.ok(lookup.meta.note.includes(saved.meta.note))
    assert.ok(text.stdout.includes(saved.meta.note))
    assert.ok(human.stderr.includes(saved.meta.note))
    if (dated) {
      assert.match(saved.meta.note, /keep your current plan until renewal.*no charge or credit/)
      assert.doesNotMatch(saved.meta.note, /immediately|checkout/)
    } else {
      assert.match(saved.meta.note, /may charge your saved payment method immediately/)
      assert.doesNotMatch(saved.meta.note, /no charge or credit/)
    }
  })
}

test('cancel help explains when a trial ends before sign-in', async (t) => {
  const { cli } = await sandbox(t)
  const { stdout } = await cli(['billing', 'cancel', '--help'])
  const text = stdout.replace(/\s+/g, ' ')
  assert.match(text, /Cancel a subscription or end a trial/)
  assert.ok(text.includes(trialCancellationWarning))
  assert.doesNotMatch(text, /Move the workspace to Free|stays active and is still billed/)
  assert.match(text, /Neither option changes your subscription/)
  assert.match(text, /For other cancellations,.*billing status.*any scheduled end date/)
})

test('removing the branding add-on explains the timing before approval', async (t) => {
  const { cli, run, preview, review, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'branding-remove' },
    planId: 'free',
    billingPeriod: null,
    planCents: null,
    addOnCents: 0,
    brandingRemoved: true,
  })
  const { stdout } = await cli(['billing', 'branding-remove', '--help'])
  const saved = await run(['branding-remove', '--out', 'review.json'])
  const notice = saved.meta.note
  assert.match(notice, /restore Quackback branding immediately/)
  assert.match(notice, /quackback billing status.*quackback billing invoices/)
  assert.doesNotMatch(notice, /trial|scheduled end date|to Free/)
  assert.match(notice, /Updates can take time to appear/)
  assert.equal(stdout.replace(/\s+/g, ' ').split(notice).length, 2)
  assert.equal((await preview(['branding-remove'])).stdout.split(notice).length, 2)
  assert.equal((await run(['review', reviewId])).meta.note.split(notice).length, 2)
  assert.deepEqual((await run(apply, 3)).error.warnings, [notice])
  assert.ok(posts().every((p) => p.path === '/api/v1/billing/reviews'))
})

test('a branding removal receipt tells the caller what to check without requesting another change', async (t) => {
  const { run, human, review, receipt, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'branding-remove' },
    currentPlan: 'pro',
    currentStatus: 'active',
    currentPeriod: 'monthly',
    planCents: null,
    addOnCents: 0,
    brandingRemoved: true,
  })
  await run(['branding-remove', '--out', 'review.json'])
  receipt.status = 'updated'
  delete receipt.url
  const { meta } = await run([...apply, '--yes'])
  assert.match(
    meta.note,
    /quackback billing status.*quackback billing invoices.*charges or credits/
  )
  assert.match(meta.note, /Updates can take time to appear/)
  assert.doesNotMatch(meta.note, /restore|approval|end date|checkout/i)
  review.status = 'updated'
  assert.equal((await run([...apply, '--yes'])).meta.note, meta.note)
  assert.equal((await run(['review', reviewId])).meta.note, meta.note)
  assert.equal((await human(['review', reviewId])).split(meta.note).length, 2)
  assert.equal(posts().filter((p) => p.path === '/api/v1/billing/changes').length, 1)
})

test('trial warnings match the current review when approval is missing', async (t) => {
  const { cli, env, run, review, posts } = await billing(t)
  const initial = review.terms
  const cancel = {
    selection: { action: 'cancel' },
    planId: 'free',
    billingPeriod: null,
    planCents: 0,
    impact: { planId: 'free', issues: [], info: [], featuresDisabled: [] },
  }
  for (const [args, terms, notice] of [
    [
      ['trial', 'pro'],
      {
        selection: { action: 'trial', planId: 'pro' },
        billingPeriod: null,
        planCents: null,
        trialDays: 14,
      },
      /does not start a paid plan or charge you/,
    ],
    ...[false, true].map((brandingRemoved) => [
      ['cancel'],
      {
        ...cancel,
        currentPlan: 'pro',
        trialActive: true,
        trialEndsAt: '2031-04-04T00:00:00Z',
        brandingRemoved,
      },
      /ends your trial now.*Free unless another plan applies.*does not cancel billing/,
    ]),
    [
      ['cancel'],
      { ...cancel, currentPlan: 'free', trialActive: false, trialEndsAt: null },
      /check the plan and any scheduled end date/,
    ],
  ]) {
    review.terms = { ...initial, ...terms }
    const file = 'review-' + posts().length + '.json'
    const saved = await run([...args, '--out', file])
    const lookup = await run(['review', reviewId])
    const { error } = await run(['apply', file], 3)
    const { stderr } = await cli(['billing', 'apply', file, '--no-input', '--human'], {
      env,
      code: 3,
    })
    assert.match(saved.meta.note, notice)
    if (args[0] === 'cancel') {
      const { stdout } = await cli(['billing', 'review', reviewId, '--human'], { env })
      assert.doesNotMatch(stdout, /Cancel the paid plan/)
      if (terms.trialActive) {
        assert.match(stdout, /Change +End the trial/)
        assert.equal(saved.meta.note, trialCancellationWarning)
        assert.doesNotMatch(stdout, /Move the workspace to Free|still billed/)
      } else {
        assert.match(stdout, /Change +Move the workspace to Free/)
      }
    }
    assert.deepEqual(error.warnings, [saved.meta.note])
    assert.ok(lookup.meta.note.includes(saved.meta.note))
    assert.equal(stderr.split(saved.meta.note).length, 2)
  }
  assert.ok(posts().every((p) => p.path === '/api/v1/billing/reviews'))
})

test('cancelling a plan with a scheduled downgrade explains both effects before approval', async (t) => {
  const { run, review, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'cancel' },
    currentPlan: 'business',
    currentStatus: 'active',
    currentPeriod: 'monthly',
    planId: 'free',
    billingPeriod: null,
    planCents: 0,
    scheduledDowngrade: scheduled,
    impact: { planId: 'free', issues: [], info: [], featuresDisabled: [] },
  })
  const saved = await run(['cancel', '--out', 'review.json'])
  const { error } = await run(apply, 3)
  assert.equal(error.warnings.length, 2)
  assert.match(error.warnings[0], /replaces the scheduled downgrade/)
  assert.match(
    error.warnings[1],
    /does not show the end date.*After approval, run quackback billing status.*any scheduled end date/
  )
  assert.equal(error.warnings.join(' '), saved.meta.note)
  assert.ok(posts().every((p) => p.path.endsWith('/reviews')))
})

test('replacing a scheduled downgrade without a date keeps the charge warning', async (t) => {
  const { run, review, posts } = await billing(t)
  Object.assign(review.terms, {
    currentPlan: 'business',
    currentStatus: 'active',
    currentPeriod: 'monthly',
    selection: { ...selection, action: 'downgrade' },
    scheduledDowngrade: scheduled,
    impact: { planId: 'pro', issues: [], info: [], featuresDisabled: [] },
  })
  const saved = await run(['downgrade', 'pro', '--period', 'monthly', '--out', 'review.json'])
  const { error } = await run(apply, 3)
  assert.equal(error.warnings.length, 2)
  assert.match(error.warnings[0], /replaces the scheduled downgrade/)
  assert.match(error.warnings[1], /may charge your saved payment method immediately/)
  assert.equal(error.warnings.join(' '), saved.meta.note)
  assert.deepEqual(
    posts().map((p) => p.path),
    ['/api/v1/billing/reviews']
  )
})

test('a paid downgrade has a date and no immediate charge warning only when confirmed', async (t) => {
  const { preview, run, review, posts } = await billing(t)
  const args = ['downgrade', 'pro', '--period', 'monthly']
  Object.assign(review.terms, {
    currentPlan: 'business',
    currentPeriod: 'annual',
    currentStatus: 'active',
    selection: { ...selection, action: 'downgrade' },
    impact: { planId: 'pro', issues: [], info: [], featuresDisabled: ['Custom domain'] },
  })
  const legacy = await preview(args)
  assert.match(legacy.stdout, /charge your saved payment method immediately/)
  Object.assign(review.terms, { effectiveAt: scheduled.effectiveAt, scheduledDowngrade: scheduled })
  const { stdout } = await preview(args)
  assert.match(stdout, /Starts\s+2031-08-01T12:00:00.000Z/)
  assert.match(stdout, /keep your current plan until renewal/)
  assert.match(stdout, /replaces the scheduled downgrade/)
  assert.match(stdout, /no charge or credit/)
  assert.match(stdout, /Custom domain/)
  assert.doesNotMatch(stdout, /immediately|hosted checkout/)
  review.status = 'scheduled'
  const result = await run(['review', reviewId])
  assert.match(result.meta.note, /scheduled for 2031-08-01.*billing status/)
  assert.equal(result.data.terms.effectiveAt, scheduled.effectiveAt)
  assert.equal(posts().length, 2)
})

test('status shows the scheduled plan separately and suggests an authorized next step', async (t) => {
  const { human, run, subscription, me, posts } = await billing(t)
  Object.assign(subscription, {
    plan: 'business',
    planName: 'Business',
    scheduledDowngrade: scheduled,
  })
  const text = await human(['status'])
  assert.match(text, /Plan\s+Business · monthly · active/)
  assert.match(text, /Scheduled\s+pro · annual · add branding removal · 2031-08-01/)
  assert.match(text, /quackback billing resume --dry-run/)
  assert.doesNotMatch(text, new RegExp(scheduled.revision))
  me.capabilities.billingManage = false
  subscription.status = 'past_due'
  const { data, meta } = await run(['status'])
  assert.deepEqual(data.scheduledDowngrade, scheduled)
  assert.match(meta.note, /overdue.*billing invoices.*Ask a billing administrator to cancel/)
  assert.doesNotMatch(meta.note, /billing resume/)
  assert.deepEqual(posts(), [])
})

test('resume can keep a paid plan without a cancellation date or a new checkout', async (t) => {
  const { preview, run, review, receipt, posts } = await billing(t)
  Object.assign(review.terms, {
    currentPlan: 'business',
    planId: 'business',
    currentPeriod: 'monthly',
    currentStatus: 'active',
    selection: { action: 'resume' },
    scheduledDowngrade: scheduled,
  })
  const { stdout } = await preview(['resume'])
  assert.match(stdout, /Cancel the downgrade and keep the current plan/)
  assert.match(stdout, /Scheduled\s+pro · annual/)
  assert.doesNotMatch(stdout, /checkout|charge your saved/)
  const saved = await run(['resume', '--out', 'review.json'])
  const refused = await run(apply, 3)
  assert.equal(refused.error.action, 'Cancel the downgrade and keep the current plan')
  assert.deepEqual(refused.error.warnings, [saved.meta.note])
  assert.match(saved.meta.note, /renew at its existing price and billing period/)
  assert.doesNotMatch(saved.meta.note, /may charge|checkout/)
  assert.ok(posts().every((p) => p.path.endsWith('/reviews')))
  receipt.status = 'updated'
  delete receipt.url
  const result = await run([...apply, '--yes'])
  assert.equal(result.data.status, 'updated')
  assert.equal(posts().filter((p) => p.path.endsWith('/changes')).length, 1)
})

test('a mismatched renewal never gets to confirmation', async (t) => {
  const { run, review, posts, subscription } = await billing(t)
  Object.assign(review.terms, {
    currentPlan: 'business',
    planId: 'business',
    currentPeriod: 'monthly',
    currentStatus: 'active',
    selection: { action: 'resume' },
  })
  for (const field of [
    { planId: 'business' },
    { billingPeriod: 'weekly' },
    { brandingRemoval: 'yes' },
    { effectiveAt: '2027-01-01' },
    { effectiveAt: 'not-a-date' },
    { revision: '' },
  ]) {
    review.terms.scheduledDowngrade = { ...scheduled, ...field }
    assert.equal((await run(['resume', '--dry-run'], 1)).error.code, 'invalid_response')
  }
  review.terms.scheduledDowngrade = scheduled
  review.terms.effectiveAt = scheduled.effectiveAt
  assert.equal((await run(['resume', '--dry-run'], 1)).error.code, 'invalid_response')
  subscription.scheduledDowngrade = scheduled
  assert.equal((await run(['status'], 1)).error.code, 'invalid_response')
  assert.ok(posts().every((p) => p.path.endsWith('/reviews')))
})

test('a receipt for resuming renewal does not warn about a new charge', async (t) => {
  const { human, run, review, posts } = await billing(t)
  review.status = 'updated'
  Object.assign(review.terms, {
    currentPlan: 'pro',
    currentPeriod: 'monthly',
    currentStatus: 'active',
    cancellationAt: new Date(Date.now() + 86400000).toISOString(),
    selection: { action: 'resume' },
  })
  const text = await human(['review', reviewId])
  assert.match(text, /quackback billing status/)
  assert.doesNotMatch(text, /billing invoices|payment method|complete checkout/i)
  assert.equal((await run(['review', reviewId])).meta.note, undefined)
  assert.deepEqual(posts(), [])
})

test('billing help leads to prices and a preview without applying a change', async (t) => {
  const { run, posts, calls } = await billing(t)
  const missing = await run(['upgrade'], 2)
  assert.match(missing.error.hint, /quackback billing plans/)
  assert.deepEqual(missing.error.helpArgs, ['commands', 'billing', 'upgrade', '--json'])
  const { data } = await run(['upgrade', '--help'])
  assert.match(data.help, /quackback billing plans/)
  assert.match(data.help, /Neither option changes your subscription/)
  const help = data.help.replace(/\s+/g, ' ')
  assert.match(help, /Without either option.*--json.*--no-input.*pipe.*code 3 and makes no change/)
  assert.match(help, /--dry-run Create a server review\. It expires after 10 minutes\./)
  assert.match(help, /asks for approval in a terminal.*may charge.*immediately or require checkout/)
  assert.match(help, /saves the link in the billing folder.*prints the file path/)
  assert.match(data.help, /quackback billing upgrade business --period monthly --dry-run/)
  const resume = (await run(['resume', '--help'])).data.help.replace(/\s+/g, ' ')
  assert.match(resume, /renewal date and recurring price/)
  assert.doesNotMatch(resume, /charge your saved payment method immediately/)
  assert.equal(calls.length, 0)
  const preview = await run([...upgrade, '--dry-run'])
  assert.equal(preview.meta.applied, false)
  assert.deepEqual(
    posts().map((p) => p.path),
    ['/api/v1/billing/reviews']
  )
})

test('downgrade help and command metadata explain when approval can charge immediately', async (t) => {
  const { cli } = await sandbox(t)
  const { stdout } = await cli(['billing', 'downgrade', '--help'])
  const { data } = await cli(['commands', 'billing', 'downgrade', '--json'])
  for (const text of [stdout.replace(/\s+/g, ' '), data.description]) {
    assert.match(text, /scheduled downgrade starts at the next renewal/)
    assert.match(text, /Scheduling creates no charge or credit/)
    assert.match(text, /start date.*data\.terms\.effectiveAt/)
    assert.match(
      text,
      /Without a start date, approval may charge .* immediately or require checkout/
    )
  }
})

test('a resume preview describes renewal while an upgrade still warns about a possible charge', async (t) => {
  const { preview, run, posts, review } = await billing(t)
  const upgradeReview = await preview(upgrade)
  assert.match(upgradeReview.stdout, /may charge your saved payment method immediately/)
  Object.assign(review.terms, {
    currentPlan: 'pro',
    currentPeriod: 'monthly',
    currentStatus: 'active',
    cancellationAt: new Date(Date.now() + 86400000).toISOString(),
    selection: { action: 'resume' },
  })
  const { stdout } = await preview(['resume'])
  assert.match(stdout, /renewal date and recurring price.*checkout.*automatic renewal/)
  assert.match(stdout, /No billing change submitted/)
  assert.doesNotMatch(stdout, /charge your saved payment method immediately|amount due now/)
  const saved = await run(['resume', '--out', 'review.json'])
  const refused = await run(apply, 3)
  assert.deepEqual(refused.error.warnings, [saved.meta.note])
  assert.match(saved.meta.note, /checkout.*automatic renewal/)
  assert.deepEqual(
    posts().map((p) => p.path),
    Array(3).fill('/api/v1/billing/reviews')
  )
})

test('billing requires a review and explicit approval before submitting a change', async (t) => {
  const { run, save, posts, calls } = await billing(t)
  assert.equal((await run(upgrade, 3)).error.code, 'confirmation_required')
  assert.equal(calls.length, 0)
  assert.deepEqual(posts(), [])
  await save()
  assert.equal((await run(apply, 3)).error.code, 'confirmation_required')
  assert.equal(posts().length, 1)
})

test('a failed private link save keeps the review ID without printing a link or retrying', async (t) => {
  const { cli, env, cwd, save, posts } = await billing(t)
  await save()
  const config = join(cwd, 'config', 'quackback')
  await mkdir(config, { recursive: true, mode: 0o700 })
  await writeFile(join(config, 'billing'), 'occupied')
  const { stdout, stderr } = await cli(['billing', ...apply, '--yes', '--human'], { env, code: 11 })
  assert.ok(stdout.includes(reviewId))
  assert.match(stdout, /checkout required/)
  assert.ok(stderr.includes('quackback billing review ' + reviewId))
  assert.match(stderr, /link_not_saved/)
  assert.doesNotMatch(stdout + stderr, privateLinkParts)
  assert.doesNotMatch(stdout + stderr, /Open this private link/)
  assert.equal(posts().filter((p) => p.path.endsWith('/changes')).length, 1)
})

test('billing availability comes first and Cloud receipts survive missing subscription data', async (t) => {
  const { run, me, calls, review, save, human, posts } = await billing(t)
  await save()
  const start = calls.length
  me.deployment.hosting = 'self-hosted'
  me.deployment.billing = false
  for (const grants of [true, false]) {
    me.capabilities.billingRead = grants
    me.capabilities.billingManage = grants
    for (const args of [
      ['status'],
      [...upgrade, '--dry-run'],
      ['review', reviewId],
      [...apply, '--yes'],
    ]) {
      const { error } = await run(args, 1)
      assert.equal(error.code, 'billing_unavailable')
      assert.doesNotMatch(JSON.stringify(error), /billing\.manage|personal key/)
    }
  }
  me.deployment.hosting = 'cloud'
  const held = await run([...apply, '--yes'], 1)
  assert.ok(held.error.hint.includes('quackback billing review ' + reviewId))
  assert.equal((await run(['status'], 1)).error.code, 'billing_unavailable')
  assert.equal((await run(['review', reviewId], 1)).error.code, 'billing_access_required')
  assert.ok(calls.slice(start).every((c) => c.url.pathname === '/api/v1/me'))
  me.capabilities.billingManage = true
  for (const [status, fact] of [
    ['reviewed', /no submission recorded/],
    ['declined', /request was declined/],
    ['checkout_required', /same after payment/],
    ['pending', /pending.*Do not repeat/],
    ['unknown', /unknown.*Do not repeat/],
    ['scheduled', /scheduled this change/],
    ['updated', /changed.*Payment may still be due/],
  ]) {
    review.status = status
    const { meta } = await run(['review', reviewId])
    assert.match(meta.note, fact)
    assert.match(meta.note, /billing data is unavailable.*Wait for it to return/)
    if (!['pending', 'unknown'].includes(status)) assert.doesNotMatch(meta.note, /Do not repeat/)
    const text = await human(['review', reviewId])
    assert.ok(text.includes(meta.note))
    assert.doesNotMatch(text, /billing apply|Applying may charge/)
  }
  assert.equal(posts().length, 1)
  delete me.deployment
  assert.equal((await run(['status'], 1)).error.code, 'billing_access_required')
  me.capabilities.billingRead = true
  assert.equal((await run(['status'])).data.plan, 'pro')
})

test('billing requires an authorized personal key and checks the review workspace', async (t) => {
  const { run, posts, review, me } = await billing(t)
  me.capabilities.billingManage = false
  assert.equal((await run([...upgrade, '--dry-run'], 1)).error.code, 'billing_access_required')
  assert.deepEqual(posts(), [])
  me.capabilities.billingManage = true
  review.workspaceId = other
  assert.equal((await run([...upgrade, '--dry-run'], 1)).error.code, 'invalid_response')
  assert.deepEqual(
    posts().map((p) => p.path),
    ['/api/v1/billing/reviews']
  )
})

for (const [change, expected] of [
  ['workspace', 'invalid_response'],
  ['terms', 'review_mismatch'],
  ['revision', 'review_mismatch'],
  ['expiry', 'review_expired'],
  ['pending', 'outcome_unknown'],
  ['unknown', 'outcome_unknown'],
  ['declined', 'billing_declined'],
]) {
  test('billing apply refuses a change after a review update to ' + change, async (t) => {
    const { run, save, posts, review, file, human } = await billing(t)
    await save()
    if (change === 'workspace') review.workspaceId = other
    else if (change === 'terms') review.terms.planCents += 100
    else if (change === 'revision') review.revision = 'b'.repeat(64)
    else if (change === 'expiry') {
      // Both copies agree. Only the clock makes this review unusable.
      const saved = JSON.parse(await readFile(file, 'utf8'))
      review.expiresAt = saved.review.expiresAt = '2000-01-01T00:00:00.000Z'
      await writeFile(file, JSON.stringify(saved))
    } else review.status = change
    const result = await run([...apply, '--yes'], expected === 'outcome_unknown' ? 12 : 1)
    assert.equal(result.error.code, expected)
    if (expected === 'outcome_unknown') {
      assert.equal(result.error.retryable, false)
      assert.match(result.error.hint, /billing review .*billing status.*billing invoices/)
      const { data, meta } = await run(['review', reviewId])
      assert.equal(data.status, change)
      assert.match(meta.note, /Do not repeat.*billing status.*billing invoices.*time to appear/)
      const text = await human(['review', reviewId])
      assert.ok(text.includes(meta.note))
      assert.doesNotMatch(text, /Applying may charge/)
    }
    assert.equal(posts().length, 1)
  })
}

if (process.platform === 'linux') {
  test('billing suggestions keep the non-default profile in every command that contacts a workspace', async (t) => {
    const { cli, env, me, review, response, subscription, posts } = await billing(t)
    const fallback = await mock(t, (_, send) => send({ data: { ...me, workspaceId: other } }))
    const session = {
      NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href,
    }
    for (const [name, url] of [
      ['work.', fallback.origin],
      ['work', env.QUACKBACK_URL],
    ])
      await cli(['auth', 'login', '--profile', name, '--url', url, '--with-token'], {
        input: 'qb_SYNTHETIC_LOGIN\n',
        env: session,
      })
    const checked = new Set()
    const missed = []
    async function check(args, code = 0, human = false) {
      const result = await cli(['billing', ...args, human ? '--human' : '--json', '--no-input'], {
        env: { ...session, QUACKBACK_PROFILE: 'work' },
        code,
      })
      const text = human
        ? result.stdout
        : [result.meta?.note, result.error?.hint, ...(result.error?.warnings ?? [])].join('\n')
      for (const part of text.split('quackback ').slice(1)) {
        const command = part.split('\n')[0]
        if (command.includes('--help')) continue
        checked.add(command.split(' ').slice(0, 2).join(' ').replace(/[.,]$/, ''))
        // A full stop after "work" would select the default profile "work.".
        if (!/ --profile work(?:\s|$)/.test(command)) missed.push(command)
      }
    }
    const receipt = ['review', reviewId]
    await check(['plans'], 0, true)
    await check(['status'], 0, true)
    Object.assign(subscription, {
      status: 'past_due',
      plan: 'business',
      scheduledDowngrade: scheduled,
    })
    await check(['status'])
    await check([...upgrade, '--out', 'review.json'], 0, true)
    for (const status of [
      'reviewed',
      'pending',
      'unknown',
      'checkout_required',
      'declined',
      'updated',
    ]) {
      review.status = status
      await check(receipt)
    }
    review.status = 'declined'
    await check(apply, 1)
    review.status = 'reviewed'
    const expires = review.expiresAt
    review.expiresAt = '2000-01-01T00:00:00Z'
    await check(receipt)
    review.expiresAt = expires
    me.deployment.billing = false
    await check(receipt)
    me.deployment.billing = true
    const impact = { planId: 'free', issues: [], info: [], featuresDisabled: [] }
    for (const [args, selection, terms, statuses] of [
      [
        ['portal', '--flow', 'card'],
        { action: 'portal', flow: 'card' },
        { currentPlan: 'pro', currentPeriod: 'monthly' },
        ['portal_ready'],
      ],
      [
        ['downgrade', 'pro', '--period', 'monthly'],
        { action: 'downgrade', planId: 'pro', billingPeriod: 'monthly' },
        {
          currentPlan: 'business',
          currentPeriod: 'monthly',
          planCents: 2500,
          impact: { ...impact, planId: 'pro' },
        },
        ['updated', 'scheduled', 'declined'],
      ],
      [
        ['trial', 'pro'],
        { action: 'trial', planId: 'pro' },
        { trialDays: 14, planCents: null },
        ['started', 'already_started', 'declined'],
      ],
      [
        ['branding-remove'],
        { action: 'branding-remove' },
        { currentPlan: 'pro', brandingRemoved: true },
        ['updated'],
      ],
      [
        ['cancel'],
        { action: 'cancel' },
        { currentPlan: 'pro', planId: 'free', planCents: 0, impact },
        ['scheduled', 'downgraded'],
      ],
    ]) {
      review.status = 'reviewed'
      Object.assign(review.terms, terms, { selection })
      await check([...args, '--dry-run'])
      for (const status of statuses) {
        review.status = status
        await check(receipt)
      }
    }
    review.status = 'reviewed'
    impact.issues.push({ message: 'Reduce usage' })
    await check(['cancel', '--out', 'blocked.json'])
    await check(['apply', 'blocked.json', '--yes'], 1)
    for (const key of [
      'BILLING_NOT_DOWNGRADE',
      'BILLING_USE_RESUME',
      'BILLING_OUT_OF_SYNC',
      'BILLING_INTERVAL_CONFLICT',
      'BILLING_CANNOT_RESUME',
      'BILLING_DOWNGRADE_PENDING',
      'BILLING_DOWNGRADE_UNAVAILABLE',
      'BILLING_PENDING',
    ]) {
      response.reviewError = key
      await check([...upgrade, '--dry-run'], 1)
    }
    assert.equal(posts().filter((p) => p.path.endsWith('/changes')).length, 0)
    assert.equal(fallback.calls.length, 1)
    assert.deepEqual([...checked].sort(), [
      'billing apply',
      'billing cancel',
      'billing invoices',
      'billing plans',
      'billing resume',
      'billing status',
      'billing upgrade',
      'billing usage',
    ])
    assert.deepEqual(missed, [])
  })

  test('a billing hold keeps the selected profile on both payment checks', async (t) => {
    const { cli, env, response, posts } = await billing(t)
    const session = {
      NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href,
    }
    await cli(['auth', 'login', '--profile', 'work', '--url', env.QUACKBACK_URL, '--with-token'], {
      input: 'qb_SYNTHETIC_LOGIN\n',
      env: session,
    })
    response.status = 409
    const { error } = await cli(['billing', ...upgrade, '--dry-run'], {
      env: { ...session, QUACKBACK_PROFILE: 'work' },
      code: 1,
    })
    assert.equal(error.code, 'conflict')
    assert.equal(error.serverCode, 'BILLING_PENDING')
    assert.equal(error.retryable, false)
    assert.match(error.hint, /Do not repeat/)
    for (const action of ['status', 'invoices'])
      assert.ok(error.hint.includes('quackback billing ' + action + ' --profile work '))
    assert.equal(posts().length, 1)
  })

  test('interrupted billing recovery checks the selected workspace without a second change', async (t) => {
    const { cli, env, save, response, review, posts, me } = await billing(t)
    await save()
    const otherServer = await mock(t, (_, send) => send({ data: { ...me, workspaceId: other } }))
    const session = {
      NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href,
    }
    for (const [name, url] of [
      ['work.', otherServer.origin],
      ['work', env.QUACKBACK_URL],
    ])
      await cli(['auth', 'login', '--profile', name, '--url', url, '--with-token'], {
        input: 'qb_SYNTHETIC_LOGIN\n',
        env: session,
      })
    response.disconnect = true
    const { error } = await cli(['billing', ...apply, '--profile', 'work', '--yes'], {
      env: session,
      code: 12,
    })
    assert.equal(error.code, 'outcome_unknown')
    assert.equal(error.retryable, false)
    assert.match(error.message, /do not repeat/i)
    assert.doesNotMatch(error.hint, /qb_TEST|--yes|--show-url/)
    review.status = 'pending'
    const commands = ['review ' + reviewId, 'status', 'invoices']
    let note
    for (const action of commands) {
      const command = 'billing ' + action + ' --profile work'
      assert.ok(error.hint.includes('quackback ' + command + ' '))
      const result = await cli(command.split(' '), { env: session })
      if (action.startsWith('review')) {
        assert.equal(result.data.status, 'pending')
        note = result.meta.note
      } else assert.ok(note.includes('quackback ' + command + ' '))
    }
    assert.equal(otherServer.calls.length, 1)
    assert.equal(posts().filter((p) => p.path.endsWith('/changes')).length, 1)
  })
}

test('the first trial result and replay agree with the stored receipt', async (t) => {
  const { run, review, receipt, posts } = await billing(t)
  Object.assign(review.terms, {
    selection: { action: 'trial', planId: 'pro' },
    trialDays: 14,
    planCents: null,
    billingPeriod: null,
  })
  receipt.status = 'started'
  delete receipt.url
  const saved = await run(['trial', 'pro', '--out', 'review.json'])
  const refused = await run(apply, 3)
  assert.deepEqual(refused.error.warnings, [saved.meta.note])
  assert.match(saved.meta.note, /does not start a paid plan or charge you.*when it ends/)
  assert.ok(posts().every((p) => p.path.endsWith('/reviews')))
  const first = await run([...apply, '--yes'])
  assert.equal(first.data.replayed, false)
  assert.match(first.meta.note, /trial started.*billing status/)
  review.status = 'started'
  const again = await run([...apply, '--yes'])
  assert.equal(again.data.replayed, true)
  assert.equal(again.meta.note, first.meta.note)
  assert.equal((await run(['review', reviewId])).meta.note, first.meta.note)
  assert.equal(posts().filter((p) => p.path.endsWith('/changes')).length, 1)
})

test('a private portal link is returned once and later receipts explain how to get a new one', async (t) => {
  const { run, human, posts, review, receipt, me } = await billing(t)
  review.terms.selection = { action: 'portal', flow: 'card' }
  review.terms.currentPlan = 'pro'
  review.terms.currentPeriod = 'monthly'
  receipt.status = 'portal_ready'
  await run(['portal', '--flow', 'card', '--out', 'review.json'])
  const initial = await run([...apply, '--yes'])
  assert.equal((await readFile(initial.data.linkFile, 'utf8')).trim(), checkout)
  assert.match(initial.meta.note, /portal link.*only once.*billing portal --help/)
  review.status = 'portal_ready'
  const replay = await run([...apply, '--yes', '--show-url'])
  const lookup = await run(['review', reviewId])
  const text = await human(['review', reviewId])
  assert.equal(replay.data.replayed, true)
  assert.equal(replay.meta.note, initial.meta.note)
  assert.equal(lookup.meta.note, initial.meta.note)
  assert.ok(text.includes(initial.meta.note))
  me.deployment.billing = false
  const unavailable = await run(['review', reviewId])
  assert.match(unavailable.meta.note, /portal link.*only once.*unavailable/)
  assert.doesNotMatch(unavailable.meta.note, /billing portal --help/)
  assert.doesNotMatch(
    JSON.stringify([initial, replay, lookup, text, unavailable]),
    privateLinkParts
  )
  assert.equal(posts().length, 2)
})

for (const show of [false, true]) {
  test(
    'billing checkout ' +
      (show ? 'prints a link only on request' : 'stores the link privately') +
      ' and replays without resubmitting',
    async (t) => {
      const { run, save, posts, review } = await billing(t)
      await save()
      const result = await run([...apply, '--yes', ...(show ? ['--show-url'] : [])])
      assert.equal(result.data.status, 'checkout_required')
      assert.match(
        result.meta.note,
        /checkout link.*same after payment.*billing status.*billing invoices/
      )
      assert.doesNotMatch(result.meta.note, privateLinkParts)
      assert.deepEqual(posts()[1], {
        path: '/api/v1/billing/changes',
        body: { workspaceId, reviewId, revision },
      })
      if (show) {
        assert.equal(result.data.url, checkout)
        assert.equal(result.data.linkFile, undefined)
      } else {
        assert.doesNotMatch(JSON.stringify(result), privateLinkParts)
        const file = result.data.linkFile
        assert.equal((await readFile(file, 'utf8')).trim(), checkout)
        if (process.getuid) {
          assert.equal((await stat(file)).mode & 0o777, 0o600)
          assert.equal((await stat(dirname(file))).mode & 0o777, 0o700)
        }
      }
      review.status = 'checkout_required'
      const replay = await run([...apply, '--yes', '--show-url'])
      assert.equal(replay.meta.note, result.meta.note)
      const checked = await run(['review', reviewId])
      assert.equal(checked.meta.note, result.meta.note)
      assert.doesNotMatch(JSON.stringify(checked), privateLinkParts)
      assert.deepEqual(replay.data, {
        workspaceId,
        reviewId,
        status: 'checkout_required',
        replayed: true,
      })
      assert.doesNotMatch(JSON.stringify(replay), privateLinkParts)
      assert.equal(posts().length, 2)
    }
  )
}

for (const failure of [
  'http link',
  'credentials in link',
  'wrong receipt',
  'server error',
  'a dropped connection',
]) {
  test('billing never retries or exposes a checkout after ' + failure, async (t) => {
    const { run, save, posts, receipt, response } = await billing(t)
    await save()
    if (failure === 'http link') receipt.url = 'http://checkout.example.test/session/private'
    if (failure === 'credentials in link')
      receipt.url = 'https://user:test@checkout.example.test/session/private'
    if (failure === 'wrong receipt') receipt.workspaceId = other
    if (failure === 'server error') response.status = 503
    if (failure === 'a dropped connection') response.disconnect = true
    const result = await run([...apply, '--yes', '--show-url'], 12)
    assert.equal(result.error.code, 'outcome_unknown')
    assert.equal(result.error.retryable, false)
    assert.match(result.error.message, /do not repeat/i)
    assert.ok(result.error.hint.includes(reviewId))
    assert.doesNotMatch(JSON.stringify(result), privateLinkParts)
    assert.equal(posts().length, 2)
  })
}
