/**
 * Subscribing with just an email address, against real Postgres: the
 * double opt-in (nothing subscribed until the link is confirmed), the link's
 * expiry and single use, answers that never tell whether an address is
 * known, the per-address and per-visitor limits, what a confirmation
 * subscribes (page, services or one incident), and the subscriber cap.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  createId,
  type PrincipalId,
  type StatusComponentId,
  type StatusIncidentId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  isNull,
  principal,
  statusComponents,
  statusIncidents,
  statusIncidentSubscriptions,
  statusSubscriptionRequests,
  statusSubscriptions,
  user,
} from '@/lib/server/db'
import { RateLimitError, ValidationError } from '@/lib/shared/errors'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const limits = vi.hoisted(() => ({ cap: null as number | null }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxStatusSubscribers: limits.cap }),
}))

// Fixed-window counters, in memory: the real ones are rows in another table.
const buckets = vi.hoisted(() => new Map<string, number>())
// When the counters' store is unreachable, every count reads null.
const store = vi.hoisted(() => ({ down: false }))
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBuckets: async (specs: Array<{ key: string }>) =>
    specs.map((s) => {
      if (store.down) return null
      const next = (buckets.get(s.key) ?? 0) + 1
      buckets.set(s.key, next)
      return next
    }),
}))

const sent = vi.hoisted(() => [] as Array<{ to: string; confirmUrl: string; scope: unknown }>)
vi.mock('@quackback/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@quackback/email')>()),
  sendStatusSubscribeConfirmEmail: async (params: {
    to: string
    confirmUrl: string
    scope: unknown
  }) => {
    sent.push({ to: params.to, confirmUrl: params.confirmUrl, scope: params.scope })
    return { sent: true }
  },
}))
vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: async () => ({
    workspaceName: 'Acme',
    portalBaseUrl: 'https://acme.example.com',
    logoUrl: null,
  }),
}))
vi.mock('@/lib/server/email/email-locale', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/email/email-locale')>()),
  recipientEmailLocale: async () => undefined,
}))
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveSender: async () => null,
}))

import {
  confirmEmailSubscription,
  previewConfirmLink,
  requestEmailSubscription,
  REQUESTS_PER_EMAIL_PER_HOUR,
  MAX_PENDING_REQUESTS,
  REQUESTS_PER_IP_PER_HOUR,
  REQUESTS_PER_WORKSPACE_PER_DAY,
  REQUESTS_PER_WORKSPACE_PER_HOUR,
  listPendingSubscriptionRequests,
  countPendingSubscriptionRequests,
  deletePendingSubscriptionRequest,
} from '../status.email-subscription'
import {
  countStatusSubscriberSlots,
  subscribe,
  unsubscribe,
  getActiveSubscriptionsForComponents,
} from '../status.subscription'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusSubscriptionRequests.id }).from(statusSubscriptionRequests).limit(0)
  },
})

const IP = '203.0.113.7'

/** The token in the link the last email carried. */
function lastToken(): string {
  const url = new URL(sent.at(-1)!.confirmUrl)
  return url.searchParams.get('token')!
}

async function ask(
  email: string,
  target: Parameters<typeof requestEmailSubscription>[0]['target']
) {
  await requestEmailSubscription({ email, target, ip: IP })
  return lastToken()
}

async function account(email: string): Promise<PrincipalId> {
  const userId = createId('user')
  const principalId = createId('principal')
  await testDb.insert(user).values({ id: userId, name: email, email })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'user', type: 'user', createdAt: new Date() })
  return principalId
}

async function incident(status: 'investigating' | 'resolved' = 'investigating') {
  const id = createId('status_incident') as StatusIncidentId
  await testDb
    .insert(statusIncidents)
    .values({ id, kind: 'incident', title: 'Slow checkout', status, impact: 'minor' })
  return id
}

async function contactsFor(email: string) {
  return testDb
    .select({ id: principal.id, type: principal.type, userId: principal.userId })
    .from(principal)
    .where(eq(principal.contactEmail, email))
}

describe('email-only status subscriptions (Postgres)', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    limits.cap = null
    buckets.clear()
    sent.length = 0
    await fixture.begin()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('subscribes nobody and creates no one until the link is confirmed', async () => {
    await ask('you@example.com', { scope: 'page' })

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: 'you@example.com', scope: { kind: 'page' } })
    expect(sent[0].confirmUrl).toMatch(/^https:\/\/acme\.example\.com\/status\/confirm\?token=/)
    expect(await contactsFor('you@example.com')).toEqual([])
    expect(await testDb.select().from(statusSubscriptions)).toEqual([])
    expect(await countPendingSubscriptionRequests()).toBe(1)
  })

  it('stores only a hash of the token', async () => {
    const token = await ask('you@example.com', { scope: 'page' })
    const [row] = await testDb.select().from(statusSubscriptionRequests)
    expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(JSON.stringify(row)).not.toContain(token)
  })

  it('confirming makes a contact with a page subscription, once', async () => {
    const token = await ask('  You@Example.com ', { scope: 'page' })

    const preview = await previewConfirmLink(token)
    expect(preview).toMatchObject({ state: 'confirm', email: 'you@example.com', scope: 'page' })
    // Opening the link changed nothing.
    expect(await contactsFor('you@example.com')).toEqual([])

    const result = await confirmEmailSubscription(token)
    expect(result.state).toBe('confirmed')
    const [contact] = await contactsFor('you@example.com')
    expect(contact).toMatchObject({ type: 'anonymous', userId: null })
    const [sub] = await testDb
      .select()
      .from(statusSubscriptions)
      .where(eq(statusSubscriptions.principalId, contact.id))
    expect(sub).toMatchObject({ scope: 'page', source: 'email', unsubscribedAt: null })

    expect(await confirmEmailSubscription(token)).toEqual({ state: 'used' })
    expect(await previewConfirmLink(token)).toEqual({ state: 'used' })
    expect(await countPendingSubscriptionRequests()).toBe(0)
  })

  it('an expired link subscribes nobody', async () => {
    const token = await ask('late@example.com', { scope: 'page' })
    await testDb.update(statusSubscriptionRequests).set({ expiresAt: new Date(Date.now() - 1000) })
    expect(await previewConfirmLink(token)).toEqual({ state: 'expired' })
    expect(await confirmEmailSubscription(token)).toEqual({ state: 'expired' })
    expect(await contactsFor('late@example.com')).toEqual([])
  })

  it('an unknown link is invalid', async () => {
    expect(await previewConfirmLink('not-a-real-token-at-all')).toEqual({ state: 'invalid' })
    expect(await confirmEmailSubscription('not-a-real-token-at-all')).toEqual({ state: 'invalid' })
  })

  it('answers an account holder and a stranger the same way, and confirms onto the account', async () => {
    const holder = await account('member@example.com')
    await expect(
      requestEmailSubscription({ email: 'member@example.com', target: { scope: 'page' }, ip: IP })
    ).resolves.toBeUndefined()
    const memberToken = lastToken()
    await expect(
      requestEmailSubscription({ email: 'stranger@example.com', target: { scope: 'page' }, ip: IP })
    ).resolves.toBeUndefined()
    expect(sent.map((s) => s.to)).toEqual(['member@example.com', 'stranger@example.com'])

    const result = await confirmEmailSubscription(memberToken)
    expect(result).toMatchObject({ state: 'confirmed', principalId: holder })
    expect(await contactsFor('member@example.com')).toEqual([])
  })

  it('reuses a contact who already has the address', async () => {
    const first = await ask('again@example.com', { scope: 'page' })
    await confirmEmailSubscription(first)
    await unsubscribe((await contactsFor('again@example.com'))[0].id)
    const second = await ask('again@example.com', { scope: 'page' })
    await confirmEmailSubscription(second)

    const contacts = await contactsFor('again@example.com')
    expect(contacts).toHaveLength(1)
    const [sub] = await testDb
      .select()
      .from(statusSubscriptions)
      .where(eq(statusSubscriptions.principalId, contacts[0].id))
    expect(sub.unsubscribedAt).toBeNull()
  })

  it('refuses a placeholder address', async () => {
    await expect(
      requestEmailSubscription({
        email: 'temp-abc@anon.quackback.io',
        target: { scope: 'page' },
        ip: IP,
      })
    ).rejects.toBeInstanceOf(ValidationError)
    expect(sent).toEqual([])
  })

  it('skips an address asked for too often without saying so', async () => {
    for (let i = 0; i < REQUESTS_PER_EMAIL_PER_HOUR + 2; i++) {
      await expect(
        requestEmailSubscription({
          email: 'flood@example.com',
          target: { scope: 'page' },
          ip: `198.51.100.${i}`,
        })
      ).resolves.toBeUndefined()
    }
    expect(sent).toHaveLength(REQUESTS_PER_EMAIL_PER_HOUR)
  })

  it('refuses a visitor who asks too often', async () => {
    for (let i = 0; i < REQUESTS_PER_IP_PER_HOUR; i++) {
      await requestEmailSubscription({
        email: `person${i}@example.com`,
        target: { scope: 'page' },
        ip: IP,
      })
    }
    await expect(
      requestEmailSubscription({ email: 'one-more@example.com', target: { scope: 'page' }, ip: IP })
    ).rejects.toBeInstanceOf(RateLimitError)
    expect(sent).toHaveLength(REQUESTS_PER_IP_PER_HOUR)
  })

  describe('the whole page', () => {
    const fromEveryone = (i: number) =>
      requestEmailSubscription({
        email: `visitor${i}@example.com`,
        target: { scope: 'page' },
        ip: `198.51.${Math.floor(i / 256)}.${i % 256}`,
      })

    it('caps confirmation emails per hour from every visitor together', async () => {
      for (let i = 0; i < REQUESTS_PER_WORKSPACE_PER_HOUR; i++) await fromEveryone(i)
      await expect(fromEveryone(REQUESTS_PER_WORKSPACE_PER_HOUR)).rejects.toBeInstanceOf(
        RateLimitError
      )
      expect(sent).toHaveLength(REQUESTS_PER_WORKSPACE_PER_HOUR)
    })

    it("one visitor's refused or skipped requests never use up the page's caps", async () => {
      for (let i = 0; i <= REQUESTS_PER_WORKSPACE_PER_DAY; i++) {
        await requestEmailSubscription({
          email: `flood${i % 2}@example.com`,
          target: { scope: 'page' },
          ip: IP,
        }).catch(() => undefined)
      }
      await expect(fromEveryone(1)).resolves.toBeUndefined()
      expect(sent.at(-1)?.to).toBe('visitor1@example.com')
    })

    it('caps them per day too', async () => {
      // A day's worth already asked for, spread over earlier hours.
      buckets.set('status-subscribe:page:day', REQUESTS_PER_WORKSPACE_PER_DAY)
      await expect(fromEveryone(0)).rejects.toBeInstanceOf(RateLimitError)
      expect(sent).toHaveLength(0)
    })

    it('refuses while too many requests wait to be confirmed', async () => {
      const expiresAt = new Date(Date.now() + 60 * 60_000)
      await testDb.insert(statusSubscriptionRequests).values(
        Array.from({ length: MAX_PENDING_REQUESTS }, (_, i) => ({
          email: `waiting${i}@example.com`,
          tokenHash: `hash-${i}`,
          scope: 'page' as const,
          componentIds: [],
          expiresAt,
        }))
      )
      await expect(fromEveryone(0)).rejects.toBeInstanceOf(RateLimitError)
      expect(sent).toHaveLength(0)
    })

    it('refuses when the counters cannot be read, rather than sending unlimited email', async () => {
      store.down = true
      try {
        await expect(fromEveryone(0)).rejects.toBeInstanceOf(RateLimitError)
      } finally {
        store.down = false
      }
      expect(sent).toHaveLength(0)
    })

    it('forgets an address whose link expired unconfirmed', async () => {
      await ask('late@example.com', { scope: 'page' })
      await testDb
        .update(statusSubscriptionRequests)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
      await ask('next@example.com', { scope: 'page' })
      const rows = await testDb
        .select({ email: statusSubscriptionRequests.email })
        .from(statusSubscriptionRequests)
      expect(rows.map((r) => r.email)).toEqual(['next@example.com'])
    })
  })

  it('confirms a subscription to the services chosen', async () => {
    const api = createId('status_component') as StatusComponentId
    await testDb.insert(statusComponents).values({ id: api, name: 'API' })
    const token = await ask('picker@example.com', { scope: 'components', componentIds: [api] })
    expect(sent[0].scope).toEqual({ kind: 'components', names: ['API'] })
    expect(await previewConfirmLink(token)).toMatchObject({ componentNames: ['API'] })

    await confirmEmailSubscription(token)
    const [contact] = await contactsFor('picker@example.com')
    const [sub] = await testDb
      .select()
      .from(statusSubscriptions)
      .where(eq(statusSubscriptions.principalId, contact.id))
    expect(sub).toMatchObject({ scope: 'components', componentIds: [api] })
  })

  it('confirms a follow of one incident and nothing page-wide', async () => {
    const open = await incident()
    const token = await ask('follower@example.com', { scope: 'incident', incidentId: open })
    expect(sent[0].scope).toEqual({ kind: 'incident', title: 'Slow checkout' })
    expect(await previewConfirmLink(token)).toMatchObject({
      scope: 'incident',
      incidentTitle: 'Slow checkout',
    })

    await confirmEmailSubscription(token)
    const [contact] = await contactsFor('follower@example.com')
    expect(
      await testDb
        .select()
        .from(statusSubscriptions)
        .where(eq(statusSubscriptions.principalId, contact.id))
    ).toEqual([])
    const follows = await getActiveSubscriptionsForComponents([], open)
    expect(follows).toEqual([{ principalId: contact.id, scope: 'incident', componentIds: [] }])
    expect(await getActiveSubscriptionsForComponents([], await incident())).toEqual([])
  })

  it('does not confirm a follow once the incident has ended', async () => {
    const open = await incident()
    const token = await ask('late-follower@example.com', { scope: 'incident', incidentId: open })
    await testDb
      .update(statusIncidents)
      .set({ status: 'resolved' })
      .where(eq(statusIncidents.id, open))
    expect(await confirmEmailSubscription(token)).toEqual({ state: 'incident_ended' })
    expect(await contactsFor('late-follower@example.com')).toEqual([])
    // The link still works if the incident reopens within its day.
    expect(await previewConfirmLink(token)).toMatchObject({ state: 'confirm' })
  })

  it('unsubscribing ends every follow too', async () => {
    const open = await incident()
    await confirmEmailSubscription(
      await ask('leaver@example.com', { scope: 'incident', incidentId: open })
    )
    const [contact] = await contactsFor('leaver@example.com')
    await unsubscribe(contact.id)
    const [follow] = await testDb
      .select()
      .from(statusIncidentSubscriptions)
      .where(eq(statusIncidentSubscriptions.principalId, contact.id))
    expect(follow.unsubscribedAt).not.toBeNull()
    expect(await getActiveSubscriptionsForComponents([], open)).toEqual([])
  })

  it('unsubscribing a contact also stops the account that later signed up with its address', async () => {
    await confirmEmailSubscription(await ask('twin@example.com', { scope: 'page' }))
    const [contact] = await contactsFor('twin@example.com')
    const holder = await account('Twin@example.com')
    await subscribe(holder, 'page', [], 'self_serve')

    await unsubscribe(contact.id)
    const active = await testDb
      .select({ principalId: statusSubscriptions.principalId })
      .from(statusSubscriptions)
      .where(isNull(statusSubscriptions.unsubscribedAt))
    expect(active.map((r) => r.principalId)).not.toContain(holder)
    expect(active.map((r) => r.principalId)).not.toContain(contact.id)
  })

  it('counts each person once, and a follow only while its incident is open', async () => {
    const holder = await account('both@example.com')
    const open = await incident()
    await subscribe(holder, 'page', [], 'self_serve')
    await testDb
      .insert(statusIncidentSubscriptions)
      .values({ principalId: holder, incidentId: open, source: 'self_serve' })
    expect(await countStatusSubscriberSlots()).toBe(1)

    const ended = await incident('resolved')
    const follower = await account('ended@example.com')
    await testDb
      .insert(statusIncidentSubscriptions)
      .values({ principalId: follower, incidentId: ended, source: 'email' })
    expect(await countStatusSubscriberSlots()).toBe(1)
  })

  it("says the page is full when the plan's subscriber cap is reached, and subscribes nobody", async () => {
    limits.cap = 1
    await subscribe(await account('first@example.com'), 'page', [], 'self_serve')
    const token = await ask('second@example.com', { scope: 'page' })
    expect(await confirmEmailSubscription(token)).toEqual({ state: 'full' })
    expect(await contactsFor('second@example.com')).toEqual([])
    // Still usable once there is room.
    expect(await previewConfirmLink(token)).toMatchObject({ state: 'confirm' })
  })

  it('lists and withdraws requests waiting to be confirmed', async () => {
    const open = await incident()
    const token = await ask('waiting@example.com', { scope: 'incident', incidentId: open })
    const [pending] = await listPendingSubscriptionRequests()
    expect(pending).toMatchObject({
      email: 'waiting@example.com',
      scope: 'incident',
      incidentTitle: 'Slow checkout',
    })
    expect(await deletePendingSubscriptionRequest(pending.id)).toEqual({ removed: true })
    expect(await previewConfirmLink(token)).toEqual({ state: 'invalid' })
    expect(await listPendingSubscriptionRequests()).toEqual([])
  })
})
