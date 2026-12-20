/**
 * CHG-S-26: admin CSV import of changelog subscribers, against a real DB so
 * the upsert's conflict behaviour is what Postgres actually does.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogSubscriptions, principal, statusSubscriptions, user } from '@/lib/server/db'
import {
  getChangelogSubscriptionStatus,
  importChangelogSubscribersFromEmails,
  unsubscribeChangelog,
  subscribeSelfServe,
} from '../changelog-subscription.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: changelogSubscriptions.principalId, at: changelogSubscriptions.unsubscribedAt })
      .from(changelogSubscriptions)
      .limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

async function seedPerson(
  email = 'csv-' + suffix() + '@example.com',
  type: 'user' | 'service' = 'user'
): Promise<{ principalId: PrincipalId; email: string }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Reader', email })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type,
    displayName: 'Reader',
    createdAt: new Date(),
  })
  return { principalId, email }
}

describe.skipIf(!fixture.available)('changelog CSV subscriber import (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('CHG-S-26 subscribes matched accounts case-insensitively and skips unknown addresses', async () => {
    const person = await seedPerson()

    const result = await importChangelogSubscribersFromEmails([
      person.email.toUpperCase(),
      ` ${person.email} `,
      `nobody-${suffix()}@example.com`,
    ])

    expect(result).toEqual({ imported: 1, skipped: 1, optedOut: 0, total: 2 })
    expect(await getChangelogSubscriptionStatus(person.principalId)).toMatchObject({
      subscribed: true,
      source: 'csv_import',
    })
  })
  it('does not count an active contact as an opt-out or change its subscription', async () => {
    const account = await seedPerson()
    const contact = createId('principal')
    await testDb.insert(principal).values({
      id: contact,
      type: 'anonymous',
      role: 'user',
      contactEmail: account.email.toUpperCase(),
      createdAt: new Date(),
    })
    await subscribeSelfServe(contact)
    expect(await importChangelogSubscribersFromEmails([account.email])).toEqual({
      total: 1,
      imported: 1,
      skipped: 0,
      optedOut: 0,
    })
    expect(await getChangelogSubscriptionStatus(account.principalId)).toMatchObject({
      subscribed: true,
      source: 'csv_import',
    })
    expect(await getChangelogSubscriptionStatus(contact)).toMatchObject({
      subscribed: true,
      source: 'self_serve',
    })
  })

  it('keeps a contact opt-out when the same address later gets an account', async () => {
    const email = 'prior-' + suffix() + '@example.com'
    const contact = createId('principal')
    await testDb.insert(principal).values({
      id: contact,
      contactEmail: email.toUpperCase(),
      role: 'user',
      type: 'anonymous',
      createdAt: new Date(),
    })
    await unsubscribeChangelog(contact)
    const account = await seedPerson(email)
    const other = await seedPerson()
    expect(await importChangelogSubscribersFromEmails([email, other.email])).toEqual({
      imported: 1,
      skipped: 0,
      optedOut: 1,
      total: 2,
    })
    expect(await getChangelogSubscriptionStatus(account.principalId)).toMatchObject({
      subscribed: false,
      source: null,
    })
    expect(await getChangelogSubscriptionStatus(other.principalId)).toMatchObject({
      subscribed: true,
      source: 'csv_import',
    })
  })
  it('does not treat a status-page opt-out as a changelog opt-out', async () => {
    const account = await seedPerson()
    const contact = createId('principal')
    await testDb.insert(principal).values({
      id: contact,
      contactEmail: account.email,
      role: 'user',
      type: 'anonymous',
      createdAt: new Date(),
    })
    await testDb.insert(statusSubscriptions).values({
      principalId: contact,
      scope: 'page',
      componentIds: [],
      source: 'self_serve',
      unsubscribedAt: new Date(),
    })

    expect(await importChangelogSubscribersFromEmails([account.email])).toEqual({
      imported: 1,
      skipped: 0,
      optedOut: 0,
      total: 1,
    })
    expect(await getChangelogSubscriptionStatus(account.principalId)).toMatchObject({
      subscribed: true,
      source: 'csv_import',
    })
  })
  it('skips a service principal even if an account supplies a matching email', async () => {
    const service = await seedPerson(undefined, 'service')
    expect(await importChangelogSubscribersFromEmails([service.email])).toEqual({
      imported: 0,
      skipped: 1,
      optedOut: 0,
      total: 1,
    })
    expect(await getChangelogSubscriptionStatus(service.principalId)).toMatchObject({
      subscribed: false,
      source: null,
    })
  })
  it('CHG-S-26 importing someone who unsubscribed leaves them unsubscribed', async () => {
    const person = await seedPerson()
    await unsubscribeChangelog(person.principalId)

    const result = await importChangelogSubscribersFromEmails([person.email])

    expect(result).toEqual({ imported: 0, skipped: 0, optedOut: 1, total: 1 })
    expect(await getChangelogSubscriptionStatus(person.principalId)).toMatchObject({
      subscribed: false,
    })
  })
})
