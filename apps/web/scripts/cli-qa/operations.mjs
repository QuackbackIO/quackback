import assert from 'node:assert/strict'
import * as resources from './resources.mjs'

const opts = { key: 'billing' }

async function personal({ cli, api, check }, expected = 'billing_access_required') {
  for (const key of ['automation', 'admin', 'manageSettings']) {
    await check(key + ' has no implicit billing privileges even with an owner role', async () => {
      const status = await cli(['billing', 'status'], { key, code: 1 })
      assert.equal(status.error.code, expected)
      await api('billing', { key, status: 403 })
    })
  }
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
  const { cli, check, workspaceId } = ctx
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
}

async function cloudpaid({ cli, check }) {
  await check('A scheduled downgrade keeps the paid plan active until renewal', async () => {
    const current = await cli(['billing', 'status'], { key: 'readBilling' })
    assert.equal(current.data.plan, 'business')
    assert.equal(current.data.scheduledDowngrade.planId, 'pro')
    assert.equal(current.data.scheduledDowngrade.effectiveAt, '2031-06-01T00:00:00.000Z')
  })
}

async function cloudroles({ check, api, sql, cli }) {
  await check(
    'A custom role loses billing access as soon as billing.manage is removed',
    async () => {
      const custom = { key: 'customBilling' }
      const identity = (await api('me', custom)).data
      assert.equal(identity.capabilities.billingRead, true)
      assert.equal(identity.capabilities.messengerChange, false)
      await cli(['billing', 'status'], custom)
      await sql`DELETE FROM role_permissions WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing')`
      await api('billing', { ...custom, status: 403 })
      await cli(['billing', 'status'], { ...custom, code: 1 })
      // Promotion gives the human a broader set, while the original key keeps its ceiling.
      await sql`UPDATE principal SET role='admin' WHERE id IN (SELECT principal_id FROM principal_role_assignments WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing'))`
      await sql`DELETE FROM principal_role_assignments WHERE role_id=(SELECT id FROM roles WHERE key='synthetic_billing')`
      const promoted = (await api('me', custom)).data
      assert.equal(promoted.capabilities.billingRead, true)
      assert.equal(promoted.capabilities.messengerChange, false)
    }
  )
}

async function cloudcanceled(ctx) {
  await ctx.check('Billing status shows the scheduled cancellation', async () => {
    const status = await ctx.cli(['billing', 'status'], opts)
    assert.ok(status.data.cancellationAt)
  })
}

export const operations = {
  ...resources,
  selfbilling,
  cloudfree,
  cloudpaid,
  cloudroles,
  cloudcanceled,
}
