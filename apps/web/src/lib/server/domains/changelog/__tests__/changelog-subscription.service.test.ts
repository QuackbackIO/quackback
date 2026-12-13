import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId } from '@quackback/ids'

const mockInsertValues = vi.fn()
const mockOnConflictDoNothing = vi.fn()
const mockOnConflictDoUpdate = vi.fn()
const mockUpdateSet = vi.fn()
const mockUpdateWhere = vi.fn()
const mockSubFindFirst = vi.fn()
const mockPrincipalFindFirst = vi.fn()
const mockGetChangelogSettings = vi.fn()

vi.mock('@/lib/server/domains/settings/settings.changelog', () => ({
  getChangelogSettings: () => mockGetChangelogSettings(),
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      changelogSubscriptions: { findFirst: (...args: unknown[]) => mockSubFindFirst(...args) },
      principal: { findFirst: (...args: unknown[]) => mockPrincipalFindFirst(...args) },
    },
    insert: () => ({
      values: (values: unknown) => {
        mockInsertValues(values)
        return {
          onConflictDoNothing: (...args: unknown[]) => mockOnConflictDoNothing(...args),
          onConflictDoUpdate: (...args: unknown[]) => mockOnConflictDoUpdate(...args),
        }
      },
    }),
    update: () => ({
      set: (values: unknown) => {
        mockUpdateSet(values)
        return { where: (...args: unknown[]) => mockUpdateWhere(...args) }
      },
    }),
  },
  eq: vi.fn(),
  sql: Object.assign(
    vi.fn((strings: TemplateStringsArray) => ({ kind: 'sql', strings: Array.from(strings) })),
    { raw: vi.fn() }
  ),
}))

const PRINCIPAL_ID = 'principal_01user' as PrincipalId

beforeEach(() => {
  vi.clearAllMocks()
  mockGetChangelogSettings.mockResolvedValue({ autoSubscribe: true, emailsDisabled: false })
})

describe('ensureAutoSubscribed', () => {
  it('is a no-op when autoSubscribe is off', async () => {
    mockGetChangelogSettings.mockResolvedValue({ autoSubscribe: false, emailsDisabled: false })
    const { ensureAutoSubscribed } = await import('../changelog-subscription.service')

    await ensureAutoSubscribed(PRINCIPAL_ID)

    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('inserts a source=auto row with onConflictDoNothing when autoSubscribe is on', async () => {
    const { ensureAutoSubscribed } = await import('../changelog-subscription.service')

    await ensureAutoSubscribed(PRINCIPAL_ID)

    expect(mockInsertValues).toHaveBeenCalledWith({ principalId: PRINCIPAL_ID, source: 'auto' })
    expect(mockOnConflictDoNothing).toHaveBeenCalledTimes(1)
  })
})

describe('subscribeSelfServe / subscribeAdmin', () => {
  it('upserts with onConflictDoUpdate clearing unsubscribedAt', async () => {
    const { subscribeSelfServe } = await import('../changelog-subscription.service')

    await subscribeSelfServe(PRINCIPAL_ID)

    expect(mockInsertValues).toHaveBeenCalledWith({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
    })
    expect(mockOnConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ set: { unsubscribedAt: null } })
    )
  })

  it('subscribeAdmin uses source=admin', async () => {
    const { subscribeAdmin } = await import('../changelog-subscription.service')

    await subscribeAdmin(PRINCIPAL_ID)

    expect(mockInsertValues).toHaveBeenCalledWith({ principalId: PRINCIPAL_ID, source: 'admin' })
  })
})

describe('unsubscribeChangelog', () => {
  // Behaviour against real rows (a principal with no row, and keeping an
  // existing row's source) is covered by changelog-unsubscribe-targets.db.test.ts.
  it('upserts an opted-out row, stamping only unsubscribedAt on conflict', async () => {
    const { unsubscribeChangelog } = await import('../changelog-subscription.service')

    await unsubscribeChangelog(PRINCIPAL_ID)

    expect(mockInsertValues).toHaveBeenCalledWith({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
      unsubscribedAt: expect.any(Date),
    })
    expect(mockOnConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ set: { unsubscribedAt: expect.any(Date) } })
    )
  })
})

describe('getChangelogSubscriptionStatus', () => {
  it('reports unsubscribed=false shape when no row exists', async () => {
    mockSubFindFirst.mockResolvedValueOnce(undefined)
    const { getChangelogSubscriptionStatus } = await import('../changelog-subscription.service')

    const status = await getChangelogSubscriptionStatus(PRINCIPAL_ID)

    expect(status).toEqual({
      principalId: PRINCIPAL_ID,
      subscribed: false,
      source: null,
      unsubscribedAt: null,
    })
  })

  it('subscribed=true when unsubscribedAt is null on an existing row', async () => {
    mockSubFindFirst.mockResolvedValueOnce({
      principalId: PRINCIPAL_ID,
      source: 'auto',
      unsubscribedAt: null,
    })
    const { getChangelogSubscriptionStatus } = await import('../changelog-subscription.service')

    const status = await getChangelogSubscriptionStatus(PRINCIPAL_ID)

    expect(status.subscribed).toBe(true)
  })

  it('subscribed=false when unsubscribedAt is set', async () => {
    const unsubscribedAt = new Date('2026-01-01')
    mockSubFindFirst.mockResolvedValueOnce({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
      unsubscribedAt,
    })
    const { getChangelogSubscriptionStatus } = await import('../changelog-subscription.service')

    const status = await getChangelogSubscriptionStatus(PRINCIPAL_ID)

    expect(status.subscribed).toBe(false)
    expect(status.unsubscribedAt).toBe(unsubscribedAt)
  })
})

describe('portal-user API helpers', () => {
  it('get returns null for a principal that is not a portal user', async () => {
    mockPrincipalFindFirst.mockResolvedValueOnce({ type: 'service' })
    const { getPortalUserChangelogSubscription } = await import(
      '../changelog-subscription.service'
    )

    expect(await getPortalUserChangelogSubscription(PRINCIPAL_ID)).toBeNull()
    expect(mockSubFindFirst).not.toHaveBeenCalled()
  })

  it('get returns the status for a portal user', async () => {
    mockPrincipalFindFirst.mockResolvedValueOnce({ type: 'user' })
    mockSubFindFirst.mockResolvedValueOnce(undefined)
    const { getPortalUserChangelogSubscription } = await import(
      '../changelog-subscription.service'
    )

    expect(await getPortalUserChangelogSubscription(PRINCIPAL_ID)).toEqual({
      principalId: PRINCIPAL_ID,
      subscribed: false,
      source: null,
      unsubscribedAt: null,
    })
  })

  it('set subscribes with the given source, clearing an earlier opt-out', async () => {
    mockPrincipalFindFirst.mockResolvedValueOnce({ type: 'user' })
    mockSubFindFirst.mockResolvedValueOnce({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
      unsubscribedAt: null,
    })
    const { setPortalUserChangelogSubscription } = await import(
      '../changelog-subscription.service'
    )

    const status = await setPortalUserChangelogSubscription(PRINCIPAL_ID, true, 'self_serve')

    expect(mockInsertValues).toHaveBeenCalledWith({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
    })
    expect(mockOnConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ set: { unsubscribedAt: null } })
    )
    expect(status?.subscribed).toBe(true)
  })

  it('set false is the same soft opt-out as the email link', async () => {
    mockPrincipalFindFirst.mockResolvedValueOnce({ type: 'user' })
    mockSubFindFirst.mockResolvedValueOnce({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
      unsubscribedAt: new Date(),
    })
    const { setPortalUserChangelogSubscription } = await import(
      '../changelog-subscription.service'
    )

    const status = await setPortalUserChangelogSubscription(PRINCIPAL_ID, false, 'self_serve')

    expect(mockInsertValues).toHaveBeenCalledWith({
      principalId: PRINCIPAL_ID,
      source: 'self_serve',
      unsubscribedAt: expect.any(Date),
    })
    expect(status?.subscribed).toBe(false)
  })

  it('set writes nothing for a principal that is not a portal user', async () => {
    mockPrincipalFindFirst.mockResolvedValueOnce(undefined)
    const { setPortalUserChangelogSubscription } = await import(
      '../changelog-subscription.service'
    )

    expect(await setPortalUserChangelogSubscription(PRINCIPAL_ID, true, 'admin')).toBeNull()
    expect(mockInsertValues).not.toHaveBeenCalled()
  })
})

describe('importChangelogSubscribersFromEmails', () => {
  it('returns all-zero result for an empty input', async () => {
    const { importChangelogSubscribersFromEmails } =
      await import('../changelog-subscription.service')

    const result = await importChangelogSubscribersFromEmails([])

    expect(result).toEqual({ imported: 0, skipped: 0, optedOut: 0, total: 0 })
    expect(mockInsertValues).not.toHaveBeenCalled()
  })
})
