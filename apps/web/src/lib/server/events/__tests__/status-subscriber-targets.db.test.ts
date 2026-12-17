/**
 * Execution-level tests for status incident emails: each recipient's email
 * lists only the affected components that recipient can see (a
 * segment-restricted component stays out of an outsider's email, exactly as
 * the public page hides it from them), and each component carries the status
 * the incident set on it rather than one label guessed from the impact. The
 * impact each recipient is told is worked out from the components they can
 * see, so a restricted component's outage doesn't show through it.
 *
 * Runs the real target resolver against the real database, inside the
 * test-DB fixture's always-rolled-back transaction: each test seeds its own
 * rows, and no other test file ever sees them. Peripheral services (status
 * settings, unsubscribe tokens, notification preferences) are mocked, as in
 * changelog-segment-targets.db. Skips when no database is reachable.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const statusSettings = vi.hoisted(() => ({ enabled: true }))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: vi.fn().mockImplementation(async () => ({
    enabled: statusSettings.enabled,
    portalTabEnabled: true,
    audience: 'public',
    allowedSegmentIds: [],
    emailsDisabled: false,
    pageDescription: null,
  })),
}))

// The workspace switches the status page and the portal gate read: the
// status page flag on and a public portal, unless a case changes them.
const workspace = vi.hoisted(() => ({
  statusPage: true,
  portal: { access: { visibility: 'public' } } as Record<string, unknown>,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  isFeatureEnabled: async (flag: string) => (flag === 'statusPage' ? workspace.statusPage : true),
  getPortalConfig: async () => workspace.portal,
}))
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  getSubscribersForEvent: vi.fn().mockResolvedValue([]),
  batchGetNotificationPreferences: vi.fn().mockResolvedValue(new Map()),
  batchGenerateUnsubscribeTokens: vi.fn().mockResolvedValue(new Map()),
  batchGenerateStatusUnsubscribeTokens: vi
    .fn()
    .mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, `tok-${id}`]))),
}))

// The components the plan lets the public page show: null (all of them)
// unless a case hides some, as the real helper answers past the plan's cap.
const planVisible = vi.hoisted(() => ({ ids: null as string[] | null }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/plan-limits/plan-limits.service')
  >()),
  visibleStatusComponentIds: async () => planVisible.ids,
}))

import {
  eq,
  inArray,
  principal,
  segments,
  statusComponents,
  statusIncidents,
  statusIncidentComponents,
  statusIncidentUpdates,
  statusIncidentSubscriptions,
  statusSubscriptions,
  user,
  userSegments,
} from '@/lib/server/db'
import {
  createId,
  type StatusUpdateId,
  type PrincipalId,
  type SegmentId,
  type StatusComponentId,
  type StatusIncidentId,
} from '@quackback/ids'
import { getStatusSubscriberTargets } from '../targets'
import {
  createSendingAddress,
  defaultTeamId,
} from '@/lib/server/domains/channel-accounts/channel-account.service'
import { setEmailSender } from '@/lib/server/domains/channel-accounts/email-senders'
import type { EventData } from '../types'
import type { HookContext } from '../hook-context'
import { allOnPrimary } from '@/lib/shared/section-links'

const runSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const SEGMENT = createId('segment') as SegmentId
const P_MEMBER = createId('principal') as PrincipalId
const P_OUTSIDER = createId('principal') as PrincipalId
const P_PICKER = createId('principal') as PrincipalId
const API = createId('status_component') as StatusComponentId
const BILLING = createId('status_component') as StatusComponentId
const INCIDENT = createId('status_incident') as StatusIncidentId
const MEMBER_EMAIL = `status-member-${runSuffix}@example.com`
const OUTSIDER_EMAIL = `status-outsider-${runSuffix}@example.com`
const PICKER_EMAIL = `status-picker-${runSuffix}@example.com`

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusSubscriptions.id }).from(statusSubscriptions).limit(0)
  },
})

const context: HookContext = {
  workspaceName: 'Status Target Test',
  portalBaseUrl: 'https://portal.example.com',
  logoUrl: null,
}

const incidentCreated: EventData = {
  type: 'status.incident_created',
  actor: { type: 'user', principalId: P_MEMBER, displayName: 'Admin' },
  data: {
    incident: {
      id: INCIDENT,
      kind: 'incident',
      title: `status-tgt-${runSuffix}`,
      status: 'investigating',
      // A critical impact once labelled every component "Major outage".
      impact: 'critical',
      scheduledStartAt: null,
      scheduledEndAt: null,
      startedAt: new Date().toISOString(),
      componentIds: [API, BILLING],
    },
  },
} as EventData

// Scheduled after the incident above: a window from 02:00 to 04:00 UTC.
const maintenanceScheduled: EventData = {
  type: 'status.maintenance_scheduled',
  actor: { type: 'user', principalId: P_MEMBER, displayName: 'Admin' },
  data: {
    incident: {
      id: createId('status_incident'),
      kind: 'maintenance',
      title: `status-maint-${runSuffix}`,
      status: 'scheduled',
      impact: 'maintenance',
      scheduledStartAt: '2026-07-12T02:00:00.000Z',
      scheduledEndAt: '2026-07-12T04:00:00.000Z',
      startedAt: '2026-07-12T02:00:00.000Z',
      componentIds: [API],
    },
  },
} as EventData

/** The affected-component list each recipient's email shows. */
function emailedComponents(targets: Awaited<ReturnType<typeof getStatusSubscriberTargets>>) {
  return Object.fromEntries(
    targets
      .filter((t) => t.type === 'email')
      .map((t) => [
        (t.target as { email: string }).email,
        (t.config as { affectedComponents: Array<{ name: string; status: string }> })
          .affectedComponents,
      ])
      .filter(([email]) => String(email).includes(runSuffix))
  )
}

describe.skipIf(!fixture.available)('status incident emails (execution-level)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb
      .insert(segments)
      .values({ id: SEGMENT, name: `status-tgt-${runSuffix}`, slug: `status-tgt-${runSuffix}` })

    const memberUser = createId('user')
    const outsiderUser = createId('user')
    const pickerUser = createId('user')
    await testDb.insert(user).values([
      { id: memberUser, name: 'Member', email: MEMBER_EMAIL, emailVerified: true },
      { id: outsiderUser, name: 'Outsider', email: OUTSIDER_EMAIL },
      { id: pickerUser, name: 'Picker', email: PICKER_EMAIL },
    ])
    // Portal users: the default 'member' role is a teammate, who sees every
    // component regardless of segments.
    await testDb.insert(principal).values([
      { id: P_MEMBER, userId: memberUser, role: 'user', createdAt: new Date() },
      { id: P_OUTSIDER, userId: outsiderUser, role: 'user', createdAt: new Date() },
      { id: P_PICKER, userId: pickerUser, role: 'user', createdAt: new Date() },
    ])
    await testDb
      .insert(userSegments)
      .values({ principalId: P_MEMBER, segmentId: SEGMENT, addedBy: 'manual' })

    await testDb.insert(statusComponents).values([
      { id: API, name: `API ${runSuffix}` },
      // Only members of SEGMENT can see this one on the public page.
      { id: BILLING, name: `Billing ${runSuffix}`, segmentIds: [SEGMENT] },
    ])
    await testDb.insert(statusIncidents).values({
      id: INCIDENT,
      kind: 'incident',
      title: `status-tgt-${runSuffix}`,
      status: 'investigating',
      impact: 'critical',
    })
    await testDb.insert(statusIncidentComponents).values([
      { incidentId: INCIDENT, componentId: API, componentStatus: 'degraded_performance' },
      { incidentId: INCIDENT, componentId: BILLING, componentStatus: 'major_outage' },
    ])
    await testDb.insert(statusSubscriptions).values([
      { principalId: P_MEMBER, scope: 'page', source: 'admin' },
      { principalId: P_OUTSIDER, scope: 'page', source: 'admin' },
      // Chose only Billing, which was later restricted to a segment they
      // aren't in: the API outage is nothing they asked to hear about.
      { principalId: P_PICKER, scope: 'components', componentIds: [BILLING], source: 'self_serve' },
    ])
  })
  afterEach(async () => {
    planVisible.ids = null
    statusSettings.enabled = true
    workspace.statusPage = true
    workspace.portal = { access: { visibility: 'public' } }
    await fixture.rollback()
  })
  afterAll(fixture.close)

  it('leaves a component the plan hides out of every email, and tells no one who followed only it', async () => {
    planVisible.ids = [API]
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    expect(emailedComponents(targets)).toEqual({
      [MEMBER_EMAIL]: [
        {
          name: `API ${runSuffix}`,
          status: 'Degraded performance',
          statusKey: 'degraded_performance',
        },
      ],
      [OUTSIDER_EMAIL]: [
        {
          name: `API ${runSuffix}`,
          status: 'Degraded performance',
          statusKey: 'degraded_performance',
        },
      ],
    })
    const notified = targets
      .filter((t) => t.type === 'notification')
      .flatMap((t) => (t.target as { principalIds: string[] }).principalIds)
    expect(notified).not.toContain(P_PICKER)
  })

  it('uses the opening message for publication mail when two updates have the same timestamp', async () => {
    const ids = [createId('status_update'), createId('status_update')].sort()
    const first = ids[0]!
    const next = ids[1]!
    const createdAt = new Date()
    // Insert in reverse order so a timestamp tie cannot rely on physical row order.
    await testDb.insert(statusIncidentUpdates).values([
      { id: next, incidentId: INCIDENT, status: 'identified', body: 'Later message', createdAt },
      { id: first, incidentId: INCIDENT, status: 'investigating', body: 'Opening message', createdAt },
    ])
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    const emails = targets.filter((target) => target.type === 'email')
    expect(emails.length).toBeGreaterThan(0)
    for (const email of emails) expect(email.config).toMatchObject({ body: 'Opening message' })
  })

  it('tells no one while the status page is unpublished', async () => {
    statusSettings.enabled = false
    expect(await getStatusSubscriberTargets(incidentCreated, context)).toEqual([])
  })

  it('tells no one while the status page product is off', async () => {
    workspace.statusPage = false
    expect(await getStatusSubscriberTargets(incidentCreated, context)).toEqual([])
  })

  it('on a private portal, tells only the subscribers the portal lets in', async () => {
    // Members of SEGMENT may open the portal; the outsider may not.
    workspace.portal = {
      access: { visibility: 'private', allowedDomains: [], allowedSegmentIds: [SEGMENT] },
    }
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    expect(Object.keys(emailedComponents(targets))).toEqual([MEMBER_EMAIL])
    const notified = targets
      .filter((t) => t.type === 'notification')
      .flatMap((t) => (t.target as { principalIds: string[] }).principalIds)
    expect(notified).toContain(P_MEMBER)
    expect(notified).not.toContain(P_OUTSIDER)
  })

  it('tells no one about an incident on hidden components alone', async () => {
    planVisible.ids = []
    expect(await getStatusSubscriberTargets(incidentCreated, context)).toEqual([])
  })

  it('sends no subscriber email or bell for a publication made without emailing subscribers', async () => {
    const created = incidentCreated as unknown as { data: { incident: object } }
    const quiet = {
      ...created,
      data: { incident: { ...created.data.incident, notifySubscribers: false } },
    } as unknown as EventData
    expect(await getStatusSubscriberTargets(quiet, context)).toEqual([])
  })

  it('lists each component with the status the incident set on it, as far as the recipient can see', async () => {
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    expect(emailedComponents(targets)).toEqual({
      [MEMBER_EMAIL]: [
        {
          name: `API ${runSuffix}`,
          status: 'Degraded performance',
          statusKey: 'degraded_performance',
        },
        { name: `Billing ${runSuffix}`, status: 'Major outage', statusKey: 'major_outage' },
      ],
      // The outsider still hears about the incident (they can see API) but
      // never learns the segment-restricted Billing component exists.
      [OUTSIDER_EMAIL]: [
        {
          name: `API ${runSuffix}`,
          status: 'Degraded performance',
          statusKey: 'degraded_performance',
        },
      ],
    })

    const notified = targets
      .filter((t) => t.type === 'notification')
      .flatMap((t) => (t.target as { principalIds: string[] }).principalIds)
      .filter((id) => id === P_MEMBER || id === P_OUTSIDER || id === P_PICKER)
      .sort()
    expect(notified).toEqual([P_MEMBER, P_OUTSIDER].sort())
  })

  it("sends from the status page's address under its sender name", async () => {
    // One workspace, so the send guard permits these addresses unverified; the
    // guard's own rules are pinned in sender-resolver.db.test.ts.
    const team = await defaultTeamId()
    expect(team).toBeTruthy()
    await createSendingAddress({ owningTeamId: team!, address: 'hello@acme.example' })
    const alerts = await createSendingAddress({
      owningTeamId: team!,
      address: 'alerts@acme.example',
      senderName: 'Acme Status',
    })
    await setEmailSender('status', { mode: 'address', channelAccountId: alerts.id })

    const emails = (await getStatusSubscriberTargets(incidentCreated, context)).filter(
      (t) => t.type === 'email'
    )
    expect(emails.length).toBeGreaterThan(0)
    for (const t of emails) {
      expect(t.config).toMatchObject({
        from: 'alerts@acme.example',
        fromDisplayName: 'Acme Status',
      })
    }
  })

  it("links the incident at the status page's own host when it has one", async () => {
    const onStatusHost: HookContext = {
      ...context,
      sectionOrigins: {
        ...allOnPrimary(context.portalBaseUrl),
        status: 'https://status.acme.com',
      },
    }
    const targets = await getStatusSubscriberTargets(incidentCreated, onStatusHost)
    const emails = targets.filter((t) => t.type === 'email')
    expect(emails.length).toBeGreaterThan(0)
    for (const t of emails) {
      expect((t.config as { incidentUrl: string }).incidentUrl).toBe(
        `https://status.acme.com/status/${INCIDENT}`
      )
    }
  })

  it('sends from the platform before any address is chosen', async () => {
    const emails = (await getStatusSubscriberTargets(incidentCreated, context)).filter(
      (t) => t.type === 'email'
    )
    expect(emails.length).toBeGreaterThan(0)
    for (const t of emails) expect((t.config as Record<string, unknown>).from).toBeUndefined()
  })

  it('tells each recipient the impact of the components they can see', async () => {
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    const emailedImpacts = Object.fromEntries(
      targets
        .filter((t) => t.type === 'email')
        .map((t) => [
          (t.target as { email: string }).email,
          (t.config as { impact: string }).impact,
        ])
        .filter(([email]) => String(email).includes(runSuffix))
    )
    // Billing's major outage made the incident critical; the outsider can
    // only see API, which is degraded.
    expect(emailedImpacts).toEqual({ [MEMBER_EMAIL]: 'critical', [OUTSIDER_EMAIL]: 'minor' })

    const notifiedImpact = (id: PrincipalId) =>
      targets.find(
        (t) =>
          t.type === 'notification' &&
          (t.target as { principalIds: string[] }).principalIds.includes(id)
      )?.config.impact
    expect(notifiedImpact(P_MEMBER)).toBe('critical')
    expect(notifiedImpact(P_OUTSIDER)).toBe('minor')
  })

  it('tells a subscriber who chose components only about those they can see', async () => {
    const targets = await getStatusSubscriberTargets(incidentCreated, context)
    expect(Object.keys(emailedComponents(targets))).not.toContain(PICKER_EMAIL)
  })

  it('gives maintenance windows on the 24-hour clock, as the status page does', async () => {
    const targets = await getStatusSubscriberTargets(maintenanceScheduled, context)
    const email = targets.find(
      (t) => t.type === 'email' && (t.target as { email: string }).email === OUTSIDER_EMAIL
    )
    const config = email?.config as { scheduledStartLabel: string; scheduledEndLabel: string }
    expect(config.scheduledStartLabel).toMatch(/July 12, 2026.* 02:00 UTC$/)
    expect(config.scheduledEndLabel).toMatch(/July 12, 2026.* 04:00 UTC$/)
    expect(`${config.scheduledStartLabel} ${config.scheduledEndLabel}`).not.toMatch(/AM|PM/)
  })

  describe('an update posted with "Notify subscribers"', () => {
    const UPDATE = createId('status_update') as StatusUpdateId
    const updated = (notifySubscribers: boolean): EventData =>
      ({
        type: 'status.incident_updated',
        actor: { type: 'user', principalId: P_MEMBER, displayName: 'Admin' },
        data: {
          incidentId: INCIDENT,
          updateId: UPDATE,
          kind: 'incident',
          status: 'resolved',
          body: 'All fixed.',
          notifySubscribers,
        },
      }) as EventData
    const stampUpdate = (notifiedAt: Date | null) =>
      testDb.insert(statusIncidentUpdates).values({
        id: UPDATE,
        incidentId: INCIDENT,
        status: 'resolved',
        body: 'All fixed.',
        notifiedAt,
      })

    it('emails the subscribers a publish would, with the update and no bell', async () => {
      await stampUpdate(new Date())
      const targets = await getStatusSubscriberTargets(updated(true), context)
      expect(targets.filter((t) => t.type !== 'email')).toEqual([])
      const member = targets.find((t) => (t.target as { email: string }).email === MEMBER_EMAIL)
      expect(member?.config).toMatchObject({
        eventType: 'status.incident_updated',
        incidentTitle: `status-tgt-${runSuffix}`,
        incidentStatus: 'resolved',
        statusLabel: 'Resolved',
        body: 'All fixed.',
      })
      // Each service as it stands now, not as the incident set it.
      expect(emailedComponents(targets)).toEqual({
        [MEMBER_EMAIL]: [
          { name: `API ${runSuffix}`, status: 'Operational', statusKey: 'operational' },
          { name: `Billing ${runSuffix}`, status: 'Operational', statusKey: 'operational' },
        ],
        [OUTSIDER_EMAIL]: [
          { name: `API ${runSuffix}`, status: 'Operational', statusKey: 'operational' },
        ],
      })
    })

    it('tells a maintenance update as maintenance, not as an incident impact', async () => {
      await testDb
        .update(statusIncidents)
        .set({ kind: 'maintenance', impact: 'maintenance', status: 'completed' })
        .where(eq(statusIncidents.id, INCIDENT))
      await stampUpdate(new Date())
      const maintenance = updated(true) as unknown as { data: Record<string, unknown> }
      const event = {
        ...maintenance,
        data: { ...maintenance.data, kind: 'maintenance', status: 'completed' },
      } as unknown as EventData
      const targets = await getStatusSubscriberTargets(event, context)
      const member = targets.find((t) => (t.target as { email: string }).email === MEMBER_EMAIL)
      expect(member?.config).toMatchObject({ impact: 'maintenance', incidentStatus: 'resolved' })
    })

    it('emails no one for an update posted without it', async () => {
      await stampUpdate(null)
      expect(await getStatusSubscriberTargets(updated(false), context)).toEqual([])
    })

    it('emails no one when the update row was never stamped as emailed', async () => {
      await stampUpdate(null)
      expect(await getStatusSubscriberTargets(updated(true), context)).toEqual([])
    })

    it('emails no one about an incident deleted before the email went out', async () => {
      await stampUpdate(new Date())
      await testDb
        .update(statusIncidents)
        .set({ deletedAt: new Date() })
        .where(eq(statusIncidents.id, INCIDENT))
      expect(await getStatusSubscriberTargets(updated(true), context)).toEqual([])
    })
  })

  describe('subscribers who confirmed just an email address', () => {
    const CONTACT = createId('principal') as PrincipalId
    const FOLLOWER = createId('principal') as PrincipalId
    const CONTACT_EMAIL = `status-contact-${runSuffix}@example.com`
    const FOLLOWER_EMAIL = `status-follower-${runSuffix}@example.com`
    const UPDATE = createId('status_update') as StatusUpdateId
    const updated: EventData = {
      type: 'status.incident_updated',
      actor: { type: 'user', principalId: P_MEMBER, displayName: 'Admin' },
      data: {
        incidentId: INCIDENT,
        updateId: UPDATE,
        kind: 'incident',
        status: 'monitoring',
        body: 'A fix is rolling out.',
        notifySubscribers: true,
      },
    } as EventData

    beforeEach(async () => {
      // Contacts: no account, reached at the address they confirmed.
      await testDb.insert(principal).values([
        {
          id: CONTACT,
          role: 'user',
          type: 'anonymous',
          contactEmail: CONTACT_EMAIL,
          createdAt: new Date(),
        },
        {
          id: FOLLOWER,
          role: 'user',
          type: 'anonymous',
          contactEmail: FOLLOWER_EMAIL,
          createdAt: new Date(),
        },
      ])
      await testDb
        .insert(statusSubscriptions)
        .values({ principalId: CONTACT, scope: 'page', source: 'email' })
      await testDb
        .insert(statusIncidentSubscriptions)
        .values({ principalId: FOLLOWER, incidentId: INCIDENT, source: 'email' })
      await testDb.insert(statusIncidentUpdates).values({
        id: UPDATE,
        incidentId: INCIDENT,
        status: 'monitoring',
        body: 'A fix is rolling out.',
        notifiedAt: new Date(),
      })
    })

    const emailTo = (targets: Awaited<ReturnType<typeof getStatusSubscriberTargets>>, to: string) =>
      targets.filter((t) => t.type === 'email' && (t.target as { email: string }).email === to)
    const bellIds = (targets: Awaited<ReturnType<typeof getStatusSubscriberTargets>>) =>
      targets
        .filter((t) => t.type === 'notification')
        .flatMap((t) => (t.target as { principalIds: string[] }).principalIds)

    it('emails a contact at its confirmed address, with an unsubscribe link and no account links or bell', async () => {
      const targets = await getStatusSubscriberTargets(incidentCreated, context)
      const [email] = emailTo(targets, CONTACT_EMAIL)
      expect(email).toBeDefined()
      expect(email.config.preferencesUrl).toBeUndefined()
      expect(emailTo(targets, MEMBER_EMAIL)[0]?.config.preferencesUrl).toBe(
        'https://portal.example.com/settings/preferences'
      )
      expect(JSON.stringify(email)).toContain(`tok-${CONTACT}`)
      // Only the public component: a contact is gated as an anonymous visitor.
      expect(emailedComponents(targets)[CONTACT_EMAIL]).toEqual([
        {
          name: `API ${runSuffix}`,
          status: 'Degraded performance',
          statusKey: 'degraded_performance',
        },
      ])
      expect(bellIds(targets)).not.toContain(CONTACT)
    })

    const incidentPage = `${context.portalBaseUrl}/status/${INCIDENT}`
    const emailedUrls = (targets: Awaited<ReturnType<typeof getStatusSubscriberTargets>>) =>
      targets
        .filter((t) => t.type === 'email')
        .map((t) => (t.config as { incidentUrl: string | null }).incidentUrl)

    const urlFor = (
      targets: Awaited<ReturnType<typeof getStatusSubscriberTargets>>,
      to: string
    ) => {
      const [email] = emailTo(targets, to)
      expect(email).toBeDefined()
      return (email.config as { incidentUrl: string | null }).incidentUrl
    }

    const setVisibility = (ids: StatusComponentId[], visibility: 'hidden' | 'everyone') =>
      testDb.update(statusComponents).set({ visibility }).where(inArray(statusComponents.id, ids))

    it('announces an incident whose services are all hidden to no one, followers included', async () => {
      // Hidden from the status page: the incident is not on the page either.
      await setVisibility([API, BILLING], 'hidden')
      expect(await getStatusSubscriberTargets(incidentCreated, context)).toEqual([])
    })

    it('tells only its followers how an incident goes once its services are all hidden', async () => {
      await testDb
        .insert(statusIncidentSubscriptions)
        .values({ principalId: CONTACT, incidentId: INCIDENT, source: 'email' })
      await setVisibility([API, BILLING], 'hidden')
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toHaveLength(1)
      // A page subscriber who also follows it hears through the follow, once.
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
      // No page-wide fallback: subscribers who do not follow it hear nothing.
      expect(emailTo(targets, MEMBER_EMAIL)).toEqual([])
      expect(emailTo(targets, OUTSIDER_EMAIL)).toEqual([])
      // Each email lists no hidden service.
      expect(emailedComponents(targets)[FOLLOWER_EMAIL]).toEqual([])
      // Nor links its page, which is not found now that the incident is off it.
      expect(urlFor(targets, FOLLOWER_EMAIL)).toBeNull()
      expect(urlFor(targets, CONTACT_EMAIL)).toBeNull()
      // The email's unsubscribe link still ends the follow.
      const { unsubscribe } = await import('@/lib/server/domains/status/status.subscription')
      await unsubscribe(FOLLOWER)
      expect(emailTo(await getStatusSubscriberTargets(updated, context), FOLLOWER_EMAIL)).toEqual(
        []
      )
    })

    const softDelete = (ids: StatusComponentId[]) =>
      testDb
        .update(statusComponents)
        .set({ deletedAt: new Date() })
        .where(inArray(statusComponents.id, ids))

    it('tells only those the page shows it to about an incident left on a deleted service', async () => {
      await setVisibility([API], 'hidden')
      // Still on the page, shown only to Billing's segment.
      await softDelete([BILLING])
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(urlFor(targets, MEMBER_EMAIL)).toBe(incidentPage)
      // Its page is not found for everyone else, followers included, so
      // they are not told its title and update either.
      expect(emailTo(targets, OUTSIDER_EMAIL)).toEqual([])
      expect(emailTo(targets, CONTACT_EMAIL)).toEqual([])
      expect(emailTo(targets, FOLLOWER_EMAIL)).toEqual([])
      // A publish is announced the same way.
      const published = await getStatusSubscriberTargets(incidentCreated, context)
      expect(urlFor(published, MEMBER_EMAIL)).toBe(incidentPage)
      expect(emailTo(published, OUTSIDER_EMAIL)).toEqual([])
      expect(emailTo(published, CONTACT_EMAIL)).toEqual([])
    })

    it('tells every reader the page shows it to about an incident left on a deleted service, with its link', async () => {
      await setVisibility([BILLING], 'hidden')
      // API is shown to everyone, so the page shows the incident to all.
      await softDelete([API])
      const targets = await getStatusSubscriberTargets(updated, context)
      for (const to of [MEMBER_EMAIL, OUTSIDER_EMAIL, CONTACT_EMAIL, FOLLOWER_EMAIL]) {
        expect(urlFor(targets, to)).toBe(incidentPage)
      }
    })

    it('tells no one, followers included, when the plan hides the deleted service left on the page', async () => {
      await setVisibility([API], 'hidden')
      await softDelete([BILLING])
      planVisible.ids = [API]
      expect(await getStatusSubscriberTargets(updated, context)).toEqual([])
    })

    it('tells only those the plan still shows it to once its services are deleted', async () => {
      await softDelete([API, BILLING])
      // API, shown to everyone, is past the plan's cap: the page shows the
      // incident through Billing alone, to Billing's segment.
      planVisible.ids = [BILLING]
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(urlFor(targets, MEMBER_EMAIL)).toBe(incidentPage)
      expect(emailTo(targets, OUTSIDER_EMAIL)).toEqual([])
      expect(emailTo(targets, FOLLOWER_EMAIL)).toEqual([])
    })

    it('tells no one, followers included, when the plan hides the services left on the page', async () => {
      await setVisibility([API], 'hidden')
      // Billing is on the page but past the plan's cap.
      planVisible.ids = [API]
      expect(await getStatusSubscriberTargets(updated, context)).toEqual([])
    })

    it('tells everyone again once a hidden service is back on the page', async () => {
      await setVisibility([API, BILLING], 'hidden')
      await setVisibility([API], 'everyone')
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toHaveLength(1)
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
    })

    it('still tells everyone about an incident with one service on the page', async () => {
      await testDb
        .update(statusComponents)
        .set({ visibility: 'hidden' })
        .where(eq(statusComponents.id, BILLING))
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toHaveLength(1)
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
      // The page still shows the incident, so every email links it.
      expect(emailedUrls(targets).length).toBeGreaterThan(0)
      expect(new Set(emailedUrls(targets))).toEqual(new Set([incidentPage]))
    })

    it("emails an incident's follower its updates", async () => {
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toHaveLength(1)
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
    })

    it('tells a follower nothing about another incident', async () => {
      const other = createId('status_incident') as StatusIncidentId
      await testDb.insert(statusIncidents).values({
        id: other,
        kind: 'incident',
        title: `status-other-${runSuffix}`,
        status: 'investigating',
        impact: 'minor',
      })
      await testDb
        .insert(statusIncidentComponents)
        .values({ incidentId: other, componentId: API, componentStatus: 'degraded_performance' })
      const created = incidentCreated as unknown as { data: { incident: object } }
      const event = {
        ...created,
        data: { incident: { ...created.data.incident, id: other, componentIds: [API] } },
      } as unknown as EventData
      const targets = await getStatusSubscriberTargets(event, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toEqual([])
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
    })

    it('emails a page subscriber who also follows the incident once', async () => {
      await testDb
        .insert(statusIncidentSubscriptions)
        .values({ principalId: CONTACT, incidentId: INCIDENT, source: 'email' })
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, CONTACT_EMAIL)).toHaveLength(1)
    })

    it('tells a follower who chose services of every affected service they can see', async () => {
      // A components subscription plus a follow: the follow covers the incident.
      await testDb
        .insert(statusIncidentSubscriptions)
        .values({ principalId: P_PICKER, incidentId: INCIDENT, source: 'self_serve' })
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, PICKER_EMAIL)).toHaveLength(1)
    })

    it('emails no follower who unsubscribed', async () => {
      await testDb
        .update(statusIncidentSubscriptions)
        .set({ unsubscribedAt: new Date() })
        .where(eq(statusIncidentSubscriptions.principalId, FOLLOWER))
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toEqual([])
    })

    it('emails an address held by both an account and a contact once, as the account', async () => {
      // The outsider's account address, also confirmed earlier as a contact.
      const twin = createId('principal') as PrincipalId
      await testDb.insert(principal).values({
        id: twin,
        role: 'user',
        type: 'anonymous',
        contactEmail: OUTSIDER_EMAIL.toUpperCase(),
        createdAt: new Date(),
      })
      await testDb
        .insert(statusSubscriptions)
        .values({ principalId: twin, scope: 'page', source: 'email' })
      const targets = await getStatusSubscriberTargets(incidentCreated, context)
      const sent = targets.filter(
        (t) =>
          t.type === 'email' &&
          (t.target as { email: string }).email.toLowerCase() === OUTSIDER_EMAIL.toLowerCase()
      )
      expect(sent).toHaveLength(1)
      expect((sent[0].target as { principalId: string }).principalId).toBe(P_OUTSIDER)
    })

    it('emails no blocked subscriber, so the count of emails sent leaves them out, and keeps their bell', async () => {
      await testDb
        .update(principal)
        .set({ blockedAt: new Date() })
        .where(inArray(principal.id, [P_OUTSIDER, CONTACT]))
      const targets = await getStatusSubscriberTargets(incidentCreated, context)
      expect(emailTo(targets, OUTSIDER_EMAIL)).toEqual([])
      expect(emailTo(targets, CONTACT_EMAIL)).toEqual([])
      expect(emailTo(targets, MEMBER_EMAIL)).toHaveLength(1)
      expect(bellIds(targets)).toContain(P_OUTSIDER)
    })

    it('emails no one at an address whose account is blocked, not even its contact', async () => {
      const twin = createId('principal') as PrincipalId
      await testDb.insert(principal).values({
        id: twin,
        role: 'user',
        type: 'anonymous',
        contactEmail: OUTSIDER_EMAIL,
        createdAt: new Date(),
      })
      await testDb
        .insert(statusSubscriptions)
        .values({ principalId: twin, scope: 'page', source: 'email' })
      await testDb
        .update(principal)
        .set({ blockedAt: new Date() })
        .where(eq(principal.id, P_OUTSIDER))
      const targets = await getStatusSubscriberTargets(incidentCreated, context)
      expect(emailTo(targets, OUTSIDER_EMAIL)).toEqual([])
    })

    it('emails no contact on a private portal', async () => {
      workspace.portal = {
        access: { visibility: 'private', allowedDomains: [], allowedSegmentIds: [SEGMENT] },
      }
      const targets = await getStatusSubscriberTargets(updated, context)
      expect(emailTo(targets, FOLLOWER_EMAIL)).toEqual([])
      expect(emailTo(targets, CONTACT_EMAIL)).toEqual([])
    })
  })
})
