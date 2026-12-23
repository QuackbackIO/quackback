import assert from 'node:assert/strict'
import * as resources from './resources.mjs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const opts = { key: 'billing' }
function actions(dir) {
  return readFile(join(dir, 'simulated-actions'), 'utf8').then(
    (s) => s.trimEnd().split('\n').map(JSON.parse),
    (e) => {
      if (e.code !== 'ENOENT') throw e
      return []
    }
  )
}
async function personal({ cli, api, check }, expected = 'billing_access_required') {
  for (const key of ['automation', 'admin', 'manageSettings']) {
    await check(key + ' has no implicit billing privileges even with an owner role', async () => {
      const status = await cli(['billing', 'status'], { key, code: 1 })
      assert.equal(status.error.code, expected)
      await api('billing', { key, status: 403 })
      for (const path of ['reviews', 'changes'])
        await api('billing/' + path, { key, status: 403, method: 'POST', body: {} })
    })
  }
  await check('Read-only personal keys cannot create a billing review', async () => {
    await api('billing/reviews', { key: 'readBilling', status: 403, method: 'POST', body: {} })
    const result = await cli(['billing', 'upgrade', 'pro', '--period', 'monthly', '--dry-run'], {
      key: 'readBilling',
      code: 1,
    })
    assert.equal(result.error.code, expected)
  })
}

async function selfbilling(ctx) {
  await personal(ctx, 'billing_unavailable')
  const { cli, check } = ctx
  await check('Self-hosted workspace fails closed without calling any provider', async () => {
    const result = await cli(['billing', 'status'], { ...opts, code: 1 })
    assert.equal(result.error.code, 'billing_unavailable')
    const direct = await ctx.api('billing', { ...opts, status: 409 })
    assert.equal(direct.error.code, 'BILLING_DISABLED')
  })
}

async function cloudfree(ctx) {
  await personal(ctx)
  const { cli, check, workspaceId, dir, api, read, file } = ctx
  for (const command of ['plans', 'usage', 'status', 'invoices']) {
    await check('Readable ' + command + ' with no payment links', async () => {
      const r = await cli(['billing', command], { key: 'readBilling' })
      assert.equal(r.meta.workspaceId, workspaceId)
      assert.ok(!JSON.stringify(r).includes('private-'))
      if (command === 'invoices') assert.equal(r.data[0].amountCents, 5600)
      if (command === 'plans') assert.equal(r.data.plans.length, 4)
      if (command === 'status') assert.equal(r.data.plan, 'free')
      const { stdout } = await cli(['billing', command], { ...opts, human: true })
      assert.ok(stdout.trim() && !/undefined|NaN|private-/.test(stdout))
    })
  }
  const upgrade = ['billing', 'upgrade', 'pro', '--period', 'annual', '--branding-removal']
  await check('Unattended upgrade requires a saved review', async () => {
    await cli(upgrade, { ...opts, code: 3 })
    await cli([...upgrade, '--yes'], { ...opts, code: 2 })
    await cli(['billing', 'upgrade', 'pro', '--out', 'missing-period.json'], { ...opts, code: 2 })
    await cli(['billing', 'upgrade', 'invented', '--period', 'monthly', '--dry-run'], {
      ...opts,
      code: 2,
    })
    const { stdout } = await cli([...upgrade, '--dry-run'], { ...opts, human: true })
    assert.match(stdout, /US\$280\.00 \/ year/)
    assert.match(stdout, /US\$100\.00 \/ year/)
    assert.match(stdout, /charge/)
    assert.equal((await actions(dir)).length, 0)
  })
  await check('Review is bound to workspace, exact key, terms and price', async () => {
    const result = await cli([...upgrade, '--out', 'first.json'], opts)
    const { reviewId, revision } = result.data
    assert.equal(result.data.terms.planCents, 28000)
    assert.equal(result.data.terms.addOnCents, 10000)
    assert.equal((await stat(join(dir, 'first.json'))).mode & 0o777, 0o600)
    assert.equal((await cli(['billing', 'review', reviewId], opts)).data.status, 'reviewed')
    await api('billing/reviews/' + reviewId, { key: 'otherBilling', status: 404 })
    await api('billing/changes', {
      key: 'otherBilling',
      status: 404,
      method: 'POST',
      body: { workspaceId, reviewId, revision },
    })
    await cli(['billing', 'apply', 'first.json', '--yes'], { key: 'otherBilling', code: 1 })
    await cli(['billing', 'apply', 'first.json'], { ...opts, code: 3 })
    const original = await read('first.json')
    original.review.terms.planCents = 100
    await file('wrongprice.json', original)
    assert.equal(
      (await cli(['billing', 'apply', 'wrongprice.json', '--yes'], { ...opts, code: 1 })).error
        .code,
      'review_mismatch'
    )
    await file('mode', 'increase')
    const stale = await cli(['billing', 'apply', 'first.json', '--yes'], { ...opts, code: 1 })
    assert.equal(stale.error.serverCode, 'BILLING_STALE')
    await file('mode', 'seat')
    assert.equal(
      (await cli([...upgrade, '--dry-run'], { ...opts, code: 1 })).error.serverCode,
      'BILLING_PRICE_UNAVAILABLE'
    )
    await file('mode', '')
    assert.equal((await actions(dir)).length, 0)
  })
  await check(
    'Private hosted checkout is written once, never in receipts, with no repeat charge',
    async () => {
      await file('mode', 'checkout')
      const before = (await actions(dir)).length
      const result = await cli([...upgrade, '--out', 'checkout.json'], opts)
      const args = ['billing', 'apply', 'checkout.json', '--yes']
      const r = await cli(args, opts)
      assert.equal(r.data.status, 'checkout_required')
      assert.equal(r.data.replayed, false)
      assert.equal((await stat(r.data.linkFile)).mode & 0o777, 0o600)
      assert.match(await readFile(r.data.linkFile, 'utf8'), /private-checkout/)
      const replay = await cli([...args, '--show-url'], opts)
      assert.equal(replay.data.replayed, true)
      const review = await cli(['billing', 'review', result.data.reviewId], opts)
      assert.ok(!JSON.stringify([result, review, r, replay]).includes('private-checkout'))
      const calls = await actions(dir)
      assert.equal(calls.length, before + 1)
      assert.deepEqual(calls.at(-1), {
        action: 'checkout',
        planId: 'pro',
        billingPeriod: 'annual',
        brandingRemoval: true,
      })
      await file('mode', '')
    }
  )
  await check('Trial uses the trial endpoint and honours the catalogue', async () => {
    const r = await cli(['billing', 'trial', 'business', '--out', 'trial.json'], opts)
    assert.equal(r.data.terms.trialDays, 14)
    const result = await cli(['billing', 'apply', 'trial.json', '--yes'], opts)
    assert.equal(result.data.status, 'started')
    assert.deepEqual((await actions(dir)).at(-1), { planId: 'business' })
  })
}
const paid = ['upgrade', 'enterprise', '--period', 'annual']
async function review(ctx, args, name, options = opts) {
  const { data, meta } = await ctx.cli(['billing', ...args, '--out', name + '.json'], options)
  assert.equal(meta.applied, false)
  assert.equal(meta.blocked, false)
  return data
}
const reference = ({ workspaceId, reviewId, revision }) => ({ workspaceId, reviewId, revision })
async function change(ctx, args, name, status) {
  const before = (await actions(ctx.dir)).length
  const r = await review(ctx, args, name)
  const result = await ctx.cli(['billing', 'apply', name + '.json', '--yes'], opts)
  assert.equal(result.data.status, status)
  const calls = await actions(ctx.dir)
  assert.equal(calls.length, before + 1)
  const again = await ctx.api('billing/changes', { ...opts, method: 'POST', body: reference(r) })
  assert.equal(again.data.replayed, true)
  assert.equal(again.data.url, undefined)
  assert.equal(again.data.status, status)
  assert.equal((await actions(ctx.dir)).length, before + 1)
  return calls.at(-1)
}

async function cloudpaid(ctx) {
  const { cli, check, api, sql, file, dir } = ctx
  await check(
    'Plan, cycle, lower tier, branding and scheduled cancellation reach distinct provider actions',
    async () => {
      assert.deepEqual(await change(ctx, paid, 'higher', 'updated'), {
        action: 'checkout',
        planId: 'enterprise',
        billingPeriod: 'annual',
      })
      assert.deepEqual(
        await change(ctx, ['switch', 'business', '--period', 'annual'], 'cycle', 'updated'),
        { action: 'checkout', planId: 'business', billingPeriod: 'annual' }
      )
      assert.deepEqual(
        await change(ctx, ['downgrade', 'pro', '--period', 'monthly'], 'lower', 'scheduled'),
        {
          action: 'checkout',
          planId: 'pro',
          billingPeriod: 'monthly',
          downgrade: {
            planId: 'business',
            billingPeriod: 'monthly',
            effectiveAt: '2031-06-01T00:00:00.000Z',
            revision: null,
          },
        }
      )
      assert.deepEqual(await change(ctx, ['branding', '--period', 'monthly'], 'addon', 'updated'), {
        action: 'branding',
        billingPeriod: 'monthly',
      })
      assert.deepEqual(await change(ctx, ['cancel'], 'cancel', 'scheduled'), {
        action: 'downgrade',
        planId: 'free',
      })
    }
  )
  await check(
    'A scheduled change keeps the paid plan active and requires a current review',
    async () => {
      const before = (await actions(dir)).length
      const annual = ['downgrade', 'pro', '--period', 'annual']
      await file('mode', 'separate-addon')
      const conflict = await cli(['billing', ...annual, '--dry-run'], { ...opts, code: 1 })
      assert.equal(conflict.error.serverCode, 'BILLING_INTERVAL_CONFLICT')
      assert.match(conflict.error.hint, /--period/)
      await file('mode', 'pending')
      const current = await cli(['billing', 'status'], { key: 'readBilling' })
      assert.equal(current.data.plan, 'business')
      assert.equal(current.data.scheduledDowngrade.planId, 'pro')
      assert.equal(current.data.scheduledDowngrade.effectiveAt, '2031-06-01T00:00:00.000Z')
      for (const args of [paid, ['branding', '--period', 'monthly']]) {
        const blocked = await cli(['billing', ...args, '--dry-run'], { ...opts, code: 1 })
        assert.equal(blocked.error.serverCode, 'BILLING_DOWNGRADE_PENDING')
      }
      await review(ctx, ['resume'], 'old-keep')
      await review(ctx, ['cancel'], 'old-cancel')
      // A new approval for the same plan and date must invalidate both reviews.
      await file('mode', 'replaced')
      for (const name of ['old-keep', 'old-cancel']) {
        const stale = await cli(['billing', 'apply', name + '.json', '--yes'], { ...opts, code: 1 })
        assert.equal(stale.error.serverCode, 'BILLING_STALE')
      }
      assert.equal((await actions(dir)).length, before)
      const revision = '882732bc-dc81-41e7-8395-d279aa12ed38'
      assert.deepEqual(await change(ctx, ['resume'], 'keep-paid', 'updated'), {
        action: 'keep-plan',
        revision,
      })
      assert.deepEqual(await change(ctx, ['cancel'], 'replace-free', 'scheduled'), {
        action: 'downgrade',
        planId: 'free',
        revision,
      })
      const replacement = await change(ctx, annual, 'replace-paid', 'scheduled')
      assert.equal(replacement.billingPeriod, 'annual')
      assert.equal(replacement.downgrade.revision, revision)
      await file('mode', '')
    }
  )
  await check('Hosted card and billing address changes use separate portal flows', async () => {
    assert.deepEqual(await change(ctx, ['portal', '--flow', 'card'], 'card', 'portal_ready'), {
      action: 'portal',
    })
    await review(ctx, ['portal', '--flow', 'details'], 'details')
    const confirmed = await cli(['billing', 'apply', 'details.json', '--yes', '--show-url'], opts)
    assert.equal(confirmed.data.status, 'portal_ready')
    assert.match(confirmed.data.url, /^https:\/\/pay.example.test\//)
    assert.deepEqual((await actions(dir)).at(-1), { action: 'portal', flow: 'details' })
    const kv =
      await sql`SELECT count(*)::int AS found FROM kv_store WHERE value::text LIKE '%private-checkout%'`
    assert.equal(kv[0].found, 0)
  })
  await check(
    'Wrong direction, active trial restrictions and same-period switches fail before provider writes',
    async () => {
      const before = (await actions(dir)).length
      for (const [args, code] of [
        [['upgrade', 'pro', '--period', 'monthly'], 'BILLING_NOT_UPGRADE'],
        [['downgrade', 'enterprise', '--period', 'monthly'], 'BILLING_NOT_DOWNGRADE'],
        [['switch', 'business', '--period', 'monthly'], 'BILLING_ALREADY_ON_PLAN'],
        [['trial', 'business'], 'BILLING_TRIAL_UNAVAILABLE'],
        [['resume'], 'BILLING_CANNOT_RESUME'],
      ]) {
        const r = await cli(['billing', ...args, '--dry-run'], { ...opts, code: 1 })
        assert.equal(r.error.serverCode, code)
      }
      assert.equal((await actions(dir)).length, before)
    }
  )
  await check('Expired and superseded reviews cannot be submitted', async () => {
    const r = await review(ctx, paid, 'expire')
    const key = 'billing-review:plan:' + r.reviewId
    await sql`UPDATE kv_store SET value=jsonb_set(value,'{expiresAt}',to_jsonb('2000-01-01T00:00:00.000Z'::text)) WHERE key=${key}`
    await api('billing/changes', { ...opts, status: 412, method: 'POST', body: reference(r) })
    await review(ctx, paid, 'superseded')
    await change(ctx, ['switch', 'business', '--period', 'annual'], 'newer', 'updated')
    const stale = await cli(['billing', 'apply', 'superseded.json', '--yes'], { ...opts, code: 1 })
    assert.equal(stale.error.serverCode, 'BILLING_STALE')
  })
  await check(
    'Concurrent approvals of two distinct reviews dispatch only one provider request',
    async () => {
      const before = (await actions(dir)).length
      await file('mode', 'delay')
      const list = await Promise.all(['one', 'two'].map((name) => review(ctx, paid, name)))
      const outcomes = await Promise.all(
        list.map((r) =>
          api('billing/changes', {
            ...opts,
            method: 'POST',
            body: reference(r),
            status: [200, 409, 412],
          })
        )
      )
      assert.equal(outcomes.filter((x) => x.data?.status === 'updated').length, 1)
      assert.equal((await actions(dir)).length, before + 1)
      await file('mode', '')
    }
  )
  await check('Provider rejection is final, redacted and safe to reconcile', async () => {
    const before = (await actions(dir)).length
    await file('mode', 'declined')
    const r = await review(ctx, paid, 'reject')
    for (let i = 0; i < 2; i++) {
      const result = await cli(['billing', 'apply', 'reject.json', '--yes'], { ...opts, code: 1 })
      assert.ok(!JSON.stringify(result).includes('private-provider-error'))
      assert.equal((await cli(['billing', 'review', r.reviewId], opts)).data.status, 'declined')
    }
    assert.equal((await actions(dir)).length, before + 1)
    await file('mode', '')
  })
  await check('A lost receipt after dispatch is never replayed as another charge', async () => {
    const before = (await actions(dir)).length
    const r = await review(ctx, paid, 'lost')
    await file('mode', 'disconnect')
    for (let i = 0; i < 2; i++) {
      const result = await cli(['billing', 'apply', 'lost.json', '--yes'], { ...opts, code: 12 })
      assert.equal(result.error.retryable, false)
      assert.ok(result.error.hint.includes(r.reviewId))
      assert.equal((await cli(['billing', 'review', r.reviewId], opts)).data.status, 'unknown')
    }
    assert.equal((await actions(dir)).length, before + 1)
  })
}

async function cloudroles(ctx) {
  const { check, api, sql, cli, dir } = ctx
  await check(
    'Owner preset with settings access but no billing permission cannot confirm a pre-existing review',
    async () => {
      const r = await review(ctx, paid, 'demotion')
      await sql`INSERT INTO principal_role_assignments(id,principal_id,role_id)
        SELECT gen_random_uuid(),p.id,r.id FROM principal p CROSS JOIN roles r WHERE p.type='user' AND p.role='admin' AND r.key='admin'`
      await api('billing/changes', { ...opts, status: 403, method: 'POST', body: reference(r) })
      await api('billing/reviews/' + r.reviewId, { ...opts, status: 403 })
      assert.equal(
        (await cli(['billing', 'apply', 'demotion.json', '--yes'], { ...opts, code: 1 })).error
          .code,
        'billing_access_required'
      )
      await sql`DELETE FROM principal_role_assignments WHERE role_id=(SELECT id FROM roles WHERE key='admin')`
      assert.equal((await actions(dir)).length, 0)
    }
  )
  await check(
    'A custom role with only billing.manage permits billing, respects missing grants immediately',
    async () => {
      const custom = { key: 'customBilling' }
      const identity = (await api('me', custom)).data
      assert.equal(identity.capabilities.billingManage, true)
      assert.equal(identity.capabilities.messengerChange, false)
      const r = await review(ctx, paid, 'custom', custom)
      await sql`DELETE FROM role_permissions WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing')`
      await api('billing/changes', { ...custom, status: 403, method: 'POST', body: reference(r) })
      await api('billing', { ...custom, status: 403 })
      await cli(['billing', 'apply', 'custom.json', '--yes'], { ...custom, code: 1 })
      // Promotion gives the human a broader set, while the original key keeps its ceiling.
      await sql`UPDATE principal SET role='admin' WHERE id IN (SELECT principal_id FROM principal_role_assignments WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing'))`
      await sql`DELETE FROM principal_role_assignments WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing')`
      const promoted = (await api('me', custom)).data
      assert.equal(promoted.capabilities.billingManage, true)
      assert.equal(promoted.capabilities.messengerChange, false)
      assert.equal((await actions(dir)).length, 0)
    }
  )
  await check(
    'Blocked creator and revoked keys lose authority, with no provider traffic',
    async () => {
      const r = await review(ctx, paid, 'revoke')
      await sql`UPDATE principal SET blocked_at=now() WHERE type='user' AND role='admin'`
      await api('billing/changes', { ...opts, status: 401, method: 'POST', body: reference(r) })
      await sql`UPDATE principal SET blocked_at=null WHERE type='user' AND role='admin'`
      await sql`UPDATE api_keys SET revoked_at=now() WHERE name='Personal billing'`
      await api('billing/changes', { ...opts, status: 401, method: 'POST', body: reference(r) })
      await cli(['billing', 'apply', 'revoke.json', '--yes'], { ...opts, code: 4 })
      assert.equal((await actions(dir)).length, 0)
    }
  )
}
async function cloudcanceled(ctx) {
  await ctx.check('Resume pins the exact scheduled cancellation timestamp', async () => {
    const status = await ctx.cli(['billing', 'status'], opts)
    assert.ok(status.data.cancellationAt)
    assert.deepEqual(await change(ctx, ['resume'], 'resume', 'updated'), {
      action: 'checkout',
      planId: 'business',
      billingPeriod: 'monthly',
      resume: {
        planId: 'business',
        billingPeriod: 'monthly',
        cancelAt: status.data.cancellationAt,
      },
    })
  })
}
async function cloudbranded(ctx) {
  await ctx.check('Remove add-on and refuse duplicate purchases', async () => {
    const err = await ctx.cli(['billing', 'branding', '--period', 'monthly', '--dry-run'], {
      ...opts,
      code: 1,
    })
    assert.equal(err.error.serverCode, 'BILLING_ALREADY_ON_ADDON')
    assert.deepEqual(await change(ctx, ['branding-remove'], 'remove', 'updated'), {
      action: 'branding-remove',
    })
  })
}
async function cloudlimits(ctx) {
  const { cli, check, api, sql, dir } = ctx
  await check(
    'New usage blocks cancellation, explains the cap and prevents provider writes',
    async () => {
      const original = await review(ctx, ['cancel'], 'original')
      await sql`INSERT INTO boards(id,name,slug) SELECT gen_random_uuid(),'Board '||n,'board-'||n FROM generate_series(1,6)n`
      const preview = await cli(['billing', 'cancel', '--out', 'limited.json'], opts)
      assert.equal(preview.meta.blocked, true)
      assert.ok(preview.data.terms.impact.issues.some((issue) => issue.key === 'maxBoards'))
      await cli(['billing', 'apply', 'limited.json', '--yes'], { ...opts, code: 1 })
      await api('billing/changes', {
        ...opts,
        status: 412,
        method: 'POST',
        body: reference(original),
      })
      await api('billing/changes', {
        ...opts,
        status: 409,
        method: 'POST',
        body: reference(preview.data),
      })
      assert.equal((await actions(dir)).length, 0)
    }
  )
}
export const operations = {
  ...resources,
  selfbilling,
  cloudfree,
  cloudpaid,
  cloudroles,
  cloudcanceled,
  cloudbranded,
  cloudlimits,
}
