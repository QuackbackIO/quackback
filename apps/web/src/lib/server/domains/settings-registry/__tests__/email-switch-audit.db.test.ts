/**
 * A settings area change that turns an email on or off (the changelog area's
 * emailsDisabled, through the REST API, MCP or an undo) audits it as
 * `email.switch.changed`, as the Emails tab and the module cards do, and only
 * when the email really changes. Real Postgres, rolled back.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { auditLog, eq, principal, settings, user } from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/config-file/managed-guard', () => ({
  assertNotManaged: async () => undefined,
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  invalidateSettingsCache: async () => undefined,
}))

import { changeSettingsArea, readSettingsArea, undoSettingsReceipt } from '../index'

const fixture = await createDbTestFixture()
let actor: Actor
let userId: string

beforeEach(async () => {
  await fixture.begin()
  userId = createId('user')
  const principalId = createId('principal')
  await testDb
    .insert(user)
    .values({ id: userId as never, name: 'Acme', email: `${userId}@acme.test` })
  await testDb.insert(principal).values({
    id: principalId,
    userId: userId as never,
    role: 'admin',
    type: 'user',
    createdAt: new Date(),
  })
  actor = {
    principalId,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(ALL_PERMISSIONS),
  }
  await testDb.delete(settings)
  await testDb.insert(settings).values({
    name: 'Acme',
    slug: `acme-${createId('workspace')}`,
    createdAt: new Date(),
    brandingConfig: '{}',
    widgetConfig: '{}',
    metadata: '{}',
    featureFlags: '{}',
    portalConfig: '{}',
  })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

async function switchAudits() {
  return testDb
    .select({
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      before: auditLog.beforeValue,
      after: auditLog.afterValue,
      metadata: auditLog.metadata,
      actorUserId: auditLog.actorUserId,
    })
    .from(auditLog)
    .where(eq(auditLog.eventType, 'email.switch.changed'))
}

async function change(patch: Record<string, unknown>) {
  const { revision } = await readSettingsArea(actor, 'changelog')
  return changeSettingsArea({ actor }, 'changelog', { patch, expectedRevision: revision })
}

const changelogSwitch = (on: boolean) => ({
  targetType: 'email_purpose',
  targetId: 'changelog.new_entry',
  before: { on: !on },
  after: { on },
  metadata: { module: 'changelog' },
  actorUserId: userId,
})

describe.skipIf(!fixture.available)('settings areas audit the email switches they change', () => {
  it('audits turning the changelog email off, and nothing for an audience change', async () => {
    await change({ audience: 'authenticated' })
    expect(await switchAudits()).toEqual([])

    const result = await change({ emailsDisabled: true })
    expect(result.status).toBe('applied')
    expect(await switchAudits()).toEqual([changelogSwitch(false)])

    // The same value again changes nothing and audits nothing.
    expect((await change({ emailsDisabled: true })).status).toBe('noop')
    expect(await switchAudits()).toHaveLength(1)
  })

  it('audits an undo that turns the email back on', async () => {
    const result = await change({ emailsDisabled: true })
    if (result.status !== 'applied') throw new Error(`expected applied, got ${result.status}`)
    await undoSettingsReceipt({ actor }, result.receipt.id)
    const audits = await switchAudits()
    expect(audits).toHaveLength(2)
    expect(audits).toEqual(expect.arrayContaining([changelogSwitch(false), changelogSwitch(true)]))
  })

  it('audits nothing when an undo leaves the email as it was', async () => {
    const result = await change({ audience: 'authenticated' })
    if (result.status !== 'applied') throw new Error(`expected applied, got ${result.status}`)
    await undoSettingsReceipt({ actor }, result.receipt.id)
    expect(await switchAudits()).toEqual([])
  })
})
