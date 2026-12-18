import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  user,
  principal,
  companies,
  userAttributeDefinitions,
  integrations,
  integrationSyncOperations as operations,
} from '@/lib/server/db'
import { fieldDefaults } from '@/lib/shared/customer-fields'
import { queueDueCustomers } from '../../customer-field-queue'
import { saveIntegration } from '../../save'
import { encryptSecrets } from '../../encryption'
import {
  configureCustomerFields,
  queueCustomerFields,
  customerFieldsDueAt,
} from '../customer-fields'
import { runIntegrationSync } from '../worker'
import { syncTestJob } from './job'
import { integrationFetch } from '../transport'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('../../install-registry', () => ({ registerInstall: vi.fn() }))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-test-key-32-characters-only',
}))
vi.mock('../transport', async (original) => ({
  ...(await original<typeof import('../transport')>()),
  integrationFetch: vi.fn(),
}))
const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: { logQuery: (query) => statements.push(query) },
})
const fetchPage = vi.mocked(integrationFetch)
const fields = [
  { external: 'id', target: 'user' as const, attributeKey: 'stripe_id', enabled: true },
  { external: 'metadata.plan', target: 'company' as const, attributeKey: 'plan', enabled: true },
]
async function seed(provider = 'stripe', config: Record<string, string> = {}) {
  const domain = randomUUID() + '.test'
  const email = 'person@' + domain
  const [company] = await testDb
    .insert(companies)
    .values({
      name: 'Demo',
      domain,
      externalId: randomUUID(),
      source: 'manual',
      customAttributes: { keep: 0 },
    })
    .returning()
  const [person] = await testDb
    .insert(user)
    .values({ name: 'Ada', email, metadata: '{"keep":true}' })
    .returning()
  const [actor] = await testDb
    .insert(principal)
    .values({
      userId: person.id,
      type: 'user',
      role: 'user',
      createdAt: new Date(),
      companyId: company.id,
    })
    .returning()
  const [integration] = await testDb
    .insert(integrations)
    .values({
      integrationType: provider,
      status: 'active',
      secrets: encryptSecrets({ accessToken: 'test' }),
      config: { workspaceName: 'Demo', ...config },
    })
    .returning()
  return { company, person, actor, integration, email }
}
async function next() {
  const op = await testDb.query.integrationSyncOperations.findFirst({
    where: eq(operations.kind, 'customer-fields'),
  })
  if (!op) throw Error('No operation')
  return op
}
async function execute(email: string, companyId?: string) {
  const op = await next()
  fetchPage.mockResolvedValueOnce(
    Response.json({
      data: [
        {
          id: 'cus_test',
          email,
          metadata: { plan: 'Business', company_id: companyId, unmapped: 'private' },
        },
      ],
      has_more: false,
    })
  )
  await runIntegrationSync(syncTestJob(op.id))
  return testDb.query.integrationSyncOperations.findFirst({ where: eq(operations.id, op.id) })
}
describe.skipIf(!fixture.available)('customer field sync', () => {
  beforeEach(fixture.begin)
  afterEach(async () => {
    fetchPage.mockReset()
    await fixture.rollback()
  })
  afterAll(fixture.close)
  it('creates definitions, saves just the chosen mappings and merges only enabled values once', async () => {
    const { integration, email, person, company } = await seed()
    const config = { matchBy: 'email' as const, fields }
    expect(await configureCustomerFields(integration.id, config)).toEqual({ ok: true })
    const attr = await testDb.query.userAttributeDefinitions.findFirst({
      where: eq(userAttributeDefinitions.key, 'stripe_id'),
    })
    expect(attr?.externalKey).toBe('stripe.id')
    const op = await execute(email.toUpperCase())
    expect(op).toMatchObject({ state: 'succeeded', result: { synced: 1, skipped: 0 } })
    await runIntegrationSync(syncTestJob(op!.id))
    expect(fetchPage).toHaveBeenCalledTimes(1)
    const [target, options] = fetchPage.mock.calls[0]
    expect(String(target)).toContain('https://api.stripe.com/v1/customers?')
    expect(String(target)).not.toContain(email)
    expect(options?.method ?? 'GET').toBe('GET')
    const stored = await testDb.query.user.findFirst({ where: eq(user.id, person.id) })
    expect(JSON.parse(stored!.metadata!)).toEqual({
      keep: true,
      stripe_id: 'cus_test',
      _fieldSources: { stripe_id: 'stripe' },
    })
    const updated = await testDb.query.companies.findFirst({ where: eq(companies.id, company.id) })
    expect(updated).toMatchObject({
      plan: 'Business',
      source: 'api',
      customAttributes: { keep: 0, _fieldSources: { plan: 'stripe' } },
    })
    const saved = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(saved?.config).toMatchObject({
      workspaceName: 'Demo',
      fieldSync: { ...config, lastSyncedAt: expect.any(String) },
    })
    expect(await queueCustomerFields(integration.id)).toEqual({ ok: false, reason: 'limited' })
  })
  it.each(['anonymous', 'ambiguous', 'conflict', 'wrong-id', 'correct-id'])(
    'respects identity matching for %s',
    async (mode) => {
      const { person, email, actor, company, integration } = await seed()
      if (mode === 'anonymous')
        await testDb.update(principal).set({ type: 'anonymous' }).where(eq(principal.id, actor.id))
      if (mode === 'ambiguous') {
        const [duplicate] = await testDb
          .insert(user)
          .values({ name: 'Other', email: email.toUpperCase() })
          .returning()
        await testDb
          .insert(principal)
          .values({ userId: duplicate.id, type: 'user', role: 'user', createdAt: new Date() })
      }
      if (mode === 'conflict') {
        const [other] = await testDb.insert(companies).values({ name: 'Other' }).returning()
        await testDb
          .update(principal)
          .set({ companyId: other.id })
          .where(eq(principal.id, actor.id))
      }
      await configureCustomerFields(integration.id, {
        matchBy: mode.endsWith('-id') ? 'company_id' : 'email',
        fields,
      })
      const op = await execute(email, mode === 'wrong-id' ? 'other' : company.externalId!)
      const success = mode === 'correct-id'
      expect(op?.result).toEqual({ synced: success ? 1 : 0, skipped: success ? 0 : 1 })
      const row = await testDb.query.user.findFirst({ where: eq(user.id, person.id) })
      expect(JSON.parse(row!.metadata!).stripe_id).toBe(success ? 'cus_test' : undefined)
      const account = await testDb.query.companies.findFirst({
        where: eq(companies.id, company.id),
      })
      expect(account?.plan).toBe(success ? 'Business' : null)
    }
  )
  it('resumes a HubSpot import by cursor and marks completion only after the last page', async () => {
    const { integration, email, person } = await seed('hubspot')
    const mapping = {
      external: 'jobtitle',
      target: 'user' as const,
      attributeKey: 'hubspot_job_title',
      enabled: true,
    }
    await configureCustomerFields(integration.id, { matchBy: 'email', fields: [mapping] })
    const op = await next()
    fetchPage.mockResolvedValueOnce(
      Response.json({
        results: [{ properties: { email: 'other@unrelated.test', jobtitle: 'Sales' } }],
        paging: { next: { after: '567', link: 'https://elsewhere.test/never-follow-this' } },
      })
    )
    await runIntegrationSync(syncTestJob(op.id))
    const saved = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    const state = saved!.config.fieldSync as { lastSyncedAt?: string; lastStartedAt: string }
    expect(state.lastSyncedAt).toBeUndefined()
    expect(customerFieldsDueAt(saved!)).toBe(Date.parse(state.lastStartedAt) + 86_400_000)
    expect(customerFieldsDueAt({ ...saved!, status: 'paused' })).toBeNull()
    const continuation = await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.state, 'queued'),
    })
    fetchPage.mockResolvedValueOnce(
      Response.json({
        results: [{ properties: { email, jobtitle: 'Director', lifecyclestage: 'private' } }],
      })
    )
    await runIntegrationSync(syncTestJob(continuation!.id))
    const [url, request] = fetchPage.mock.calls[1]
    expect(String(url)).toContain('https://api.hubapi.com/crm/v3/objects/contacts?')
    expect(String(url)).toContain('after=567')
    expect(request?.method).toBe('GET')
    expect(request?.redirect).toBe('error')
    const changed = await testDb.query.user.findFirst({ where: eq(user.id, person.id) })
    expect(JSON.parse(changed!.metadata!)).toEqual({
      keep: true,
      hubspot_job_title: 'Director',
      _fieldSources: { hubspot_job_title: 'hubspot' },
    })
    const finished = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(finished!.config.fieldSync).toMatchObject({ lastSyncedAt: expect.any(String) })
  })
  it('matches a billing account with no email by external id without guessing a person', async () => {
    const { integration, company, person } = await seed()
    await configureCustomerFields(integration.id, { matchBy: 'company_id', fields })
    const op = await next()
    fetchPage.mockResolvedValueOnce(
      Response.json({
        data: [{ id: 'cus_1', metadata: { company_id: company.externalId, plan: 'Plus' } }],
        has_more: false,
      })
    )
    await runIntegrationSync(syncTestJob(op.id))
    expect(await testDb.query.user.findFirst({ where: eq(user.id, person.id) })).toMatchObject({
      metadata: person.metadata,
    })
    expect(
      await testDb.query.companies.findFirst({ where: eq(companies.id, company.id) })
    ).toMatchObject({ plan: 'Plus' })
  })
  it('skips duplicate remote contacts and leaves no private customer details in history', async () => {
    const { integration, email, person } = await seed()
    await configureCustomerFields(integration.id, { matchBy: 'email', fields })
    const op = await next()
    fetchPage.mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'cus_1', email },
          { id: 'cus_2', email: email.toUpperCase() },
        ],
        has_more: false,
      })
    )
    await runIntegrationSync(syncTestJob(op.id))
    const history = await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.id, op.id),
    })
    expect(history?.result).toEqual({ synced: 0, skipped: 2 })
    expect(JSON.stringify(history)).not.toContain(email)
    expect(await testDb.query.user.findFirst({ where: eq(user.id, person.id) })).toMatchObject({
      metadata: person.metadata,
    })
  })
  it.each([
    {
      provider: 'salesforce',
      record: (email: string) => ({
        done: true,
        records: [{ Id: 'user_42', Email: email, Account: { Industry: 'Software' } }],
      }),
      userPatch: { salesforce_id: 'user_42' },
      companyPatch: { industry: 'Software' },
    },
    {
      provider: 'intercom',
      record: (email: string) => ({
        data: [{ id: 'user_42', email, custom_attributes: { plan: 'Business' } }],
      }),
      userPatch: { intercom_id: 'user_42' },
      companyPatch: { plan: 'Business' },
    },
    {
      provider: 'zendesk',
      record: (email: string) => ({
        users: [{ id: 42, role: 'end-user', email, organization_id: 11 }],
        meta: { has_more: false },
      }),
      userPatch: { zendesk_id: '42' },
      companyPatch: {
        customAttributes: {
          zendesk_organization_id: '11',
          _fieldSources: { zendesk_organization_id: 'zendesk' },
        },
      },
    },
    {
      provider: 'freshdesk',
      record: (email: string) => [{ id: 42, email, company_id: 11 }],
      userPatch: { freshdesk_id: '42' },
      companyPatch: {
        customAttributes: {
          freshdesk_company_id: '11',
          _fieldSources: { freshdesk_company_id: 'freshdesk' },
        },
      },
    },
  ])(
    'uses the shared save, worker and attribute definitions for $provider',
    async ({ provider, record, userPatch, companyPatch }) => {
      const { integration, person, company, email } = await seed(provider, {
        subdomain: 'demo',
        instanceUrl: 'https://demo.my.salesforce.com',
      })
      const input = fieldDefaults(provider)
      for (const field of input.fields) field.enabled = true
      expect(await configureCustomerFields(integration.id, input)).toEqual({ ok: true })
      fetchPage.mockResolvedValueOnce(Response.json(record(email)))
      const op = await next()
      await runIntegrationSync(syncTestJob(op.id))
      expect(fetchPage).toHaveBeenCalledTimes(1)
      expect(fetchPage.mock.calls[0][1]?.method).toBe('GET')
      const stored = await testDb.query.user.findFirst({ where: eq(user.id, person.id) })
      expect(JSON.parse(stored!.metadata!)).toMatchObject(userPatch)
      const account = await testDb.query.companies.findFirst({
        where: eq(companies.id, company.id),
      })
      expect(account).toMatchObject(companyPatch)
      const saved = await testDb.query.integrations.findFirst({
        where: eq(integrations.id, integration.id),
      })
      expect(saved!.config.fieldSync).toMatchObject({ ...input, lastSyncedAt: expect.any(String) })
    }
  )

  it('queues a due installation just once across repeated scheduler passes', async () => {
    const { integration } = await seed()
    const config = {
      workspaceName: 'Demo',
      fieldSync: { matchBy: 'email', fields, lastStartedAt: '2020-01-01T00:00:00.000Z' },
    }
    await testDb.update(integrations).set({ config }).where(eq(integrations.id, integration.id))
    await queueDueCustomers()
    await queueDueCustomers()
    const jobs = await testDb.query.integrationSyncOperations.findMany({
      where: eq(operations.integrationId, integration.id),
    })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ kind: 'customer-fields', state: 'queued' })
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('locks the configuration before a reconnect reads enabled mappings and queues a fresh import', async () => {
    const { integration, actor } = await seed()
    await configureCustomerFields(integration.id, { matchBy: 'email', fields })
    const first = await next()
    statements.length = 0
    await saveIntegration('stripe', {
      principalId: actor.id,
      accessToken: 'new-key',
      config: { workspaceName: 'Reconnected' },
    })
    // A plain read could see old mappings while another transaction disables
    // them, then replace the newly committed settings when the upsert resumes.
    const priorRead = statements.find((q) => /select .*from "integrations"/i.test(q))
    expect(priorRead).toMatch(/for update/i)
    const current = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(current!.config).toMatchObject({ workspaceName: 'Reconnected', fieldSync: { fields } })
    const jobs = await testDb.query.integrationSyncOperations.findMany({
      where: eq(operations.integrationId, integration.id),
    })
    expect(jobs).toHaveLength(2)
    expect(jobs.find((job) => job.id !== first.id)?.installation).not.toBe(first.installation)
    await runIntegrationSync(syncTestJob(first.id))
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('rejects invalid fields before creating definitions or queueing a job', async () => {
    const { integration } = await seed()
    const bad = { ...fields[1], external: 'metadata.private' }
    expect(
      await configureCustomerFields(integration.id, { matchBy: 'email', fields: [fields[0], bad] })
    ).toMatchObject({ ok: false })
    expect(
      await testDb.query.userAttributeDefinitions.findFirst({
        where: eq(userAttributeDefinitions.key, 'stripe_id'),
      })
    ).toBeUndefined()
    expect(fetchPage).not.toHaveBeenCalled()
  })
  it('commits a page with its continuation and fences a disabled mapping before the next fetch', async () => {
    const { integration, email } = await seed()
    await configureCustomerFields(integration.id, { matchBy: 'email', fields })
    const op = await next()
    fetchPage.mockResolvedValueOnce(
      Response.json({ data: [{ id: 'cus_first', email }], has_more: true })
    )
    await runIntegrationSync(syncTestJob(op.id))
    const continuation = await testDb.query.integrationSyncOperations.findFirst({
      where: eq(operations.state, 'queued'),
    })
    expect(continuation?.kind).toBe('customer-fields')
    await configureCustomerFields(integration.id, {
      matchBy: 'email',
      fields: fields.map((f) => ({ ...f, enabled: false })),
    })
    await runIntegrationSync(syncTestJob(continuation!.id))
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })
})
