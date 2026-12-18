/**
 * The module settings cards that hold an email switch (changelog, status,
 * auto-acknowledgement, moderation) audit a change to that email as
 * `email.switch.changed`, as the Emails tab does, and only when the email
 * field really changes. Real server-function handlers against the real
 * settings row (rolled back); only the session is stubbed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { auditLog, eq, settings, sql, user } from '@/lib/server/db'

const session = vi.hoisted(() => ({ userId: '' }))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// A server function is its handler here, called with `{ data }`.
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      middleware: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: async () => ({
    scope: 'dashboard',
    permissions: [
      'settings.manage',
      'settings.moderation',
      'changelog.manage',
      'status_page.manage',
      'channel_account.manage',
    ],
    user: { id: session.userId, email: 'admin@acme.test', name: 'Admin' },
    principal: { id: 'principal_01h455vb4pex5vsknk084sn02q', role: 'admin', type: 'user' },
    settings: { id: 'workspace_01', slug: 'acme', name: 'Acme', logoKey: null },
  }),
}))

type Fn = (args: { data: unknown }) => Promise<unknown>
const settingsFns = (await import('../settings')) as unknown as Record<string, Fn>
const statusFns = (await import('../status')) as unknown as Record<string, Fn>

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT metadata, portal_config FROM settings LIMIT 0`)
  },
})

async function freshSettingsRow() {
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set({ metadata: null, portalConfig: null })
  else
    await testDb.insert(settings).values({
      name: 'Acme',
      slug: `acme-${createId('user')}`,
      createdAt: new Date(),
      metadata: null,
      portalConfig: null,
    })
}

async function switchAudits() {
  return testDb
    .select({
      targetId: auditLog.targetId,
      before: auditLog.beforeValue,
      after: auditLog.afterValue,
    })
    .from(auditLog)
    .where(eq(auditLog.eventType, 'email.switch.changed'))
}

describe.skipIf(!fixture.available)('module cards audit their email switch', () => {
  beforeEach(async () => {
    await fixture.begin()
    await freshSettingsRow()
    // The audit row names the signed-in person, so they exist.
    session.userId = createId('user')
    await testDb.insert(user).values({
      id: session.userId as never,
      name: 'Admin',
      email: `admin-${session.userId}@acme.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('changelog: audits emailsDisabled turning on, not an audience change', async () => {
    await settingsFns.updateChangelogSettingsFn({ data: { audience: 'authenticated' } })
    expect(await switchAudits()).toEqual([])
    await settingsFns.updateChangelogSettingsFn({ data: { emailsDisabled: true } })
    await settingsFns.updateChangelogSettingsFn({ data: { emailsDisabled: true } })
    expect(await switchAudits()).toEqual([
      { targetId: 'changelog.new_entry', before: { on: true }, after: { on: false } },
    ])
  })

  it('status: audits emailsDisabled, not a description change', async () => {
    await statusFns.updateStatusSettingsFn({ data: { pageDescription: 'All systems' } })
    expect(await switchAudits()).toEqual([])
    await statusFns.updateStatusSettingsFn({ data: { emailsDisabled: true } })
    expect(await switchAudits()).toEqual([
      { targetId: 'status.incident_or_maintenance', before: { on: true }, after: { on: false } },
    ])
  })

  it('auto-acknowledgement: audits turning it on, and nothing for the same value', async () => {
    await settingsFns.updateEmailAutoAckFn({ data: { enabled: false } })
    expect(await switchAudits()).toEqual([])
    await settingsFns.updateEmailAutoAckFn({ data: { enabled: true } })
    expect(await switchAudits()).toEqual([
      { targetId: 'support.automatic_reply', before: { on: false }, after: { on: true } },
    ])
  })

  it('moderation: audits emailDecisions beside its own event, only when it changes', async () => {
    await settingsFns.updateModerationDefaultFn({ data: { requireApproval: 'all' } })
    expect(await switchAudits()).toEqual([])
    await settingsFns.updateModerationDefaultFn({
      data: { requireApproval: 'all', emailDecisions: false },
    })
    expect(await switchAudits()).toEqual([
      { targetId: 'feedback.moderation_decision', before: { on: true }, after: { on: false } },
    ])
    const own = await testDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.eventType, 'moderation.default.changed'))
    expect(own).toHaveLength(2)
  })
})
