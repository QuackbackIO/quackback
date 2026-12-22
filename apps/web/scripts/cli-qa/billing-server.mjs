// Test-only loopback adapter. Bind one synthetic workspace to the same
// request context, handlers and control-plane client used by the web app.
import { Route as owned } from '../../src/routes/api/v1/workspace/owned'
import { readFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createDb } from '@quackback/db/client'
import {
  createWorkspaceScope,
  runWithWorkspaceScope,
} from '../../src/lib/server/workspaces/workspace-context'
import { Route as me } from '../../src/routes/api/v1/me'
import { Route as current } from '../../src/routes/api/v1/billing/index'
import { Route as plans } from '../../src/routes/api/v1/billing/plans'
import { Route as usage } from '../../src/routes/api/v1/billing/usage'
import { Route as invoices } from '../../src/routes/api/v1/billing/invoices'
import { Route as create } from '../../src/routes/api/v1/billing/reviews/index'
import { Route as get } from '../../src/routes/api/v1/billing/reviews/$reviewId'
import { Route as changes } from '../../src/routes/api/v1/billing/changes'
const name = process.env.QB_CLI_BILLING_FIXTURE
const dir = process.env.QB_CLI_BILLING_DIR
const origin = process.env.BASE_URL
const test = new URL(process.env.DATABASE_URL)
if (
  !dir ||
  !/^cloud[a-z]+$/.test(name) ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(test.hostname) ||
  !/^\/qb_cli_test_[a-f0-9]{12}_cloud[a-z]+$/.test(test.pathname) ||
  !test.pathname.endsWith('_' + name) ||
  test.search ||
  origin !== 'http://127.0.0.1:' + process.env.PORT ||
  process.env.QUACKBACK_CONTROL_PLANE_URL !== 'https://billing.example.test'
)
  throw Error('Run through the isolated CLI lab.')
const db = createDb(test.href, { max: 5 })
const settings = await db.query.settings.findFirst()
if (!settings?.cloud?.enabled || settings.slug !== 'cli-' + name)
  throw Error('Missing disposable billing workspace.')
const scope = createWorkspaceScope({
  workspace: {
    workspaceKey: name,
    workspaceId: settings.id,
    baseUrl: origin,
    primaryHostname: '127.0.0.1',
  },
  db,
  sql: db.$client,
  secrets: { secretKey: process.env.SECRET_KEY },
  origin: 'request',
})
const fetchLocal = globalThis.fetch
globalThis.fetch = Object.assign(async (resource, init) => {
  const url = new URL(resource instanceof Request ? resource.url : resource)
  if (url.origin !== 'https://billing.example.test') return fetchLocal(resource, init)
  if (!new Headers(init?.headers).has('authorization'))
    throw Error('Missing synthetic authorization')
  const mode = (await readFile(join(dir, 'mode'), 'utf8').catch(() => '')).trim()
  if (name === 'cloudowner' && url.pathname === '/api/v1/internal/ownership')
    return Response.json({
      ownerEmail: mode === 'not-owner' ? 'second@example.test' : 'CloudOwner@example.test',
    })
  if (name === 'cloudowner' && url.pathname === '/api/v1/internal/workspaces')
    return Response.json({
      workspaces: [
        {
          instanceId: 'ws-2',
          displayName: 'South',
          url: 'https://south.example.test/private?token=fixture-private',
        },
        { instanceId: 'ws-3', displayName: 'North', url: null },
      ],
    })
  if (url.pathname === '/api/v1/internal/billing/catalogue') {
    const plans = ['free', 'pro', 'business', 'enterprise'].map((id, rank) => {
      const price = rank * 2800 + (rank === 1 && mode === 'increase' ? 100 : 0)
      return {
        id,
        name: id,
        rank,
        priceMonthlyCents: price,
        priceYearlyCents: 10 * price,
        billedPer: mode === 'seat' ? 'seat' : 'workspace',
        bestFor: 'synthetic',
        highlights: ['Synthetic plan'],
        recommended: id === 'business',
      }
    })
    return Response.json({
      plans,
      version: 1,
      currency: 'usd',
      annualDiscountMonths: 2,
      trialDays: 14,
      trialedPlanIds: [],
      recommendedPlanId: 'business',
      currentBillingPeriod: name === 'cloudfree' ? null : 'monthly',
      ...(name === 'cloudpaid' ? { paidDowngradeAt: '2031-06-01T00:00:00.000Z' } : {}),
      ...(mode === 'separate-addon' ? { paidDowngradeSamePeriodOnly: true } : {}),
      ...(mode === 'pending' || mode === 'replaced'
        ? {
            scheduledDowngrade: {
              planId: 'pro',
              billingPeriod: 'monthly',
              effectiveAt: '2031-06-01T00:00:00.000Z',
              brandingRemoval: false,
              revision:
                mode === 'pending'
                  ? 'eb9da067-0259-4929-8872-96a35d5c3cde'
                  : '882732bc-dc81-41e7-8395-d279aa12ed38',
            },
          }
        : {}),
      brandingRemoval: { monthlyCents: 1000, annualCents: 10000 },
    })
  }
  if (url.pathname === '/api/v1/internal/billing/invoices')
    return Response.json({
      invoices: [
        {
          id: 'invoice_1',
          number: 'QA-1',
          createdAt: '2026-09-01T00:00:00.000Z',
          amountCents: 5600,
          currency: 'usd',
          status: 'paid',
          hostedInvoiceUrl: 'https://pay.example.test/private-invoice',
          pdfUrl: 'https://pay.example.test/private-invoice-pdf',
        },
      ],
    })
  if (
    init?.method !== 'POST' ||
    !['/api/v1/internal/billing/session', '/api/v1/internal/billing/start-trial'].includes(
      url.pathname
    )
  )
    throw Error('Unexpected control-plane request.')
  const action = JSON.parse(init.body)
  await appendFile(join(dir, 'simulated-actions'), JSON.stringify(action) + '\n', { mode: 0o600 })
  if (mode === 'delay') await Bun.sleep(175)
  if (mode === 'disconnect') throw Error('Simulated lost response after accept')
  if (mode === 'declined')
    return Response.json({ error: 'private-provider-error' }, { status: 409 })
  if (url.pathname.endsWith('start-trial')) return Response.json({ status: 'started' })
  if (mode === 'checkout' || action.action === 'portal')
    return Response.json({ url: 'https://pay.example.test/private-checkout' })
  if (action.action === 'downgrade' || action.downgrade)
    return Response.json({ status: 'scheduled' })
  return Response.json({ status: 'updated' })
}, fetchLocal)
const endpoints = {
  '/api/v1/workspace/owned': owned,
  '/api/v1/me': me,
  '/api/v1/billing': current,
  '/api/v1/billing/plans': plans,
  '/api/v1/billing/usage': usage,
  '/api/v1/billing/invoices': invoices,
  '/api/v1/billing/reviews': create,
  '/api/v1/billing/changes': changes,
}
Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PORT),
  fetch(request) {
    const { pathname } = new URL(request.url)
    const reviewId = /^\/api\/v1\/billing\/reviews\/([a-f0-9-]+)$/.exec(pathname)?.[1]
    const route = reviewId ? get : endpoints[pathname]
    const handler = route?.options.server.handlers[request.method]
    if (!handler) return new Response(null, { status: 404 })
    return runWithWorkspaceScope(scope, () => handler({ request, params: { reviewId } }))
  },
})
