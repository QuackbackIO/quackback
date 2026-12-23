import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { user, invitation, settings } from '@/lib/server/db'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import {
  invite,
  cancelInvite,
  resendInvite,
  portalInvites,
  appearance,
  publish,
  getPortalAccess,
  setPortalAccess,
} from '../portal'
import { accessPolicy } from '../portal-contract'

const calls = vi.hoisted(() => ({
  publishPortalCustomisation: vi.fn(),
  portalAppearance: vi.fn(),
  profileRow: vi.fn(),
  inviteCustomers: vi.fn(),
  cancelPortalInvitation: vi.fn(),
  resendPortalInvitation: vi.fn(),
  updatePortalConfig: vi.fn(),
  getPortalConfig: vi.fn(),
  writeLockedSettings: vi.fn(),
  auditPortalAccess: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/portal-customise.service', () => calls)
vi.mock('@/lib/server/domains/settings/portal-audit', () => calls)
vi.mock('@/lib/server/domains/settings/settings.service', () => calls)
vi.mock('@/lib/server/domains/settings/settings.helpers', () => ({
  ...calls,
  parsePortalConfig: (raw: unknown) => raw,
  readSettingsRow: async () => ({}),
}))
vi.mock('@/lib/server/domains/principals/portal-invitations', () => calls)
vi.mock('../account', () => calls)
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://workspace.example.test',
}))
beforeEach(() => vi.resetAllMocks())
const fixture = await createDbTestFixture()
const url = (query: string) =>
  new URL('https://workspace.example.test/api/v1/portal/invitations?' + query)
describe.skipIf(!fixture.available)('portal invitation pages', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('uses the key owner and workspace for portal invites and omits private delivery details', async () => {
    const auth = personalContext(['write:settings', 'write:access'], P.SETTINGS_MANAGE)
    const userId = createId('user'),
      id = createId('invite')
    const headers = new Headers()
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
    })
    calls.profileRow.mockResolvedValue({ userId })
    const emails = [
      'sent@example.test',
      'pending@example.test',
      'unknown@example.test',
      'held@example.test',
    ]
    const sent = { email: emails[0], ok: true, inviteId: id, emailSent: true }
    // Over the daily invitation limit: recorded, not emailed.
    const held = { email: emails[3], ok: true, inviteId: id, emailSent: false, held: true }
    calls.inviteCustomers.mockResolvedValue({
      results: [
        held,
        sent,
        { email: emails[1], ok: false, code: 'INVITE_PENDING', error: 'internal detail' },
        { email: emails[2], ok: false, error: 'diagnostic' },
      ],
    })
    const data = { emails, message: 'Join our portal' }
    expect(await invite(auth, data, headers)).toEqual({
      results: [
        held,
        sent,
        { email: emails[1], ok: false, code: 'INVITE_PENDING' },
        { email: emails[2], ok: false, code: 'DELIVERY_UNKNOWN' },
      ],
    })
    const ctx = {
      auth: { user: { id: userId }, settings: { name: 'Example' } },
      headers,
      actor: expect.objectContaining({ authMethod: 'api_key' }),
    }
    expect(calls.inviteCustomers).toHaveBeenCalledExactlyOnceWith(data, ctx)
    calls.resendPortalInvitation.mockResolvedValue({
      inviteId: id,
      emailSent: false,
      inviteLink: 'https://portal.example.test/accept',
    })
    expect(await resendInvite(auth, id, headers)).toEqual({ inviteId: id, emailSent: false })
    expect(calls.resendPortalInvitation).toHaveBeenCalledExactlyOnceWith(id, ctx)
    calls.cancelPortalInvitation.mockResolvedValue({ inviteId: id, status: 'canceled' })
    expect(await cancelInvite(auth, id, headers)).toEqual({ inviteId: id, status: 'canceled' })
    expect(calls.cancelPortalInvitation).toHaveBeenCalledExactlyOnceWith(id, ctx)
    expect(calls.profileRow).toHaveBeenCalledTimes(3)
    expect(calls.profileRow).toHaveBeenCalledWith(auth)
  })
  it('refuses an ID from another resource before handing it to portal invitation delivery', async () => {
    const auth = personalContext(['write:settings', 'write:access'], P.SETTINGS_MANAGE)
    for (const action of [cancelInvite, resendInvite])
      await expect(action(auth, createId('user'), new Headers())).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      })
    expect(calls.cancelPortalInvitation).not.toHaveBeenCalled()
    expect(calls.resendPortalInvitation).not.toHaveBeenCalled()
    expect(calls.profileRow).not.toHaveBeenCalled()
  })
  it('refuses a portal policy naming a segment missing at the locked read', async () => {
    const config = { access: { visibility: 'private' }, features: { allowAnonymous: false } }
    calls.getPortalConfig.mockResolvedValueOnce(config)
    const { revision } = await getPortalAccess()
    calls.writeLockedSettings.mockImplementation((_, apply) =>
      apply(testDb, { portalConfig: config })
    )
    await expect(
      setPortalAccess(
        personalContext(['write:settings']),
        {
          revision,
          allowedSegmentIds: [createId('segment')],
        },
        new Headers()
      )
    ).rejects.toMatchObject({ code: 'INVALID_SEGMENTS' })
    expect(calls.updatePortalConfig).not.toHaveBeenCalled()
    expect(calls.auditPortalAccess).not.toHaveBeenCalled()
  })
  it('filters by stored status before and after expiry processing and omits held messages', async () => {
    const inviterId = createId('user')
    await testDb
      .insert(user)
      .values({ id: inviterId, email: inviterId + '@example.test', name: 'Operator' })
    const heldId = createId('invite')
    const pendingId = createId('invite')
    const overdueId = createId('invite')
    const expiredId = createId('invite')
    await testDb.insert(invitation).values(
      [heldId, pendingId, overdueId, expiredId].map((id) => ({
        id,
        inviterId,
        email: id + '@example.test',
        role: null,
        kind: 'portal' as const,
        // The daily job has not yet updated the overdue pending and held invitations.
        expiresAt: new Date(Date.now() + (id === pendingId ? 60000 : -60000)),
        status: id === heldId ? 'held' : id === expiredId ? 'expired' : 'pending',
        lastSentAt: id === heldId ? null : new Date(),
        heldMessage: id === heldId ? 'Join our portal' : null,
      }))
    )
    const page = await portalInvites(url('status=held'))
    expect(page.data).toMatchObject([{ id: heldId, status: 'held', lastSentAt: null }])
    expect(JSON.stringify(page)).not.toContain('Join our portal')
    const pending = await portalInvites(url('status=pending'))
    expect(pending.data.map((item) => item.id).sort()).toEqual([pendingId, overdueId].sort())
    expect((await portalInvites(url('status=expired'))).data).toMatchObject([
      { id: expiredId, status: 'expired' },
    ])
    await expect(portalInvites(url('status=waiting'))).rejects.toBeDefined()
  })
  it('keeps team invitations, roles and link material out of every page, even with a team cursor', async () => {
    const inviterId = createId('user')
    await testDb
      .insert(user)
      .values({ id: inviterId, email: inviterId + '@example.test', name: 'Operator' })
    const ids = Array.from({ length: 4 }, () => createId('invite')).sort()
    const rows = ids.map((id, i) => ({
      id,
      inviterId,
      email: id + '@example.test',
      role: 'admin',
      expiresAt: new Date(Date.now() + 60000),
      magicLinkTokens: ['synthetic-test-link'],
      kind: i === 1 ? ('team' as const) : ('portal' as const),
      status: i === 3 ? 'accepted' : 'pending',
    }))
    await testDb.insert(invitation).values(rows)
    const first = await portalInvites(url('limit=1&status=pending'))
    expect(first.data.map((item) => item.id)).toEqual([ids[2]])
    expect(first.pagination).toEqual({ hasMore: true, cursor: ids[2] })
    const last = await portalInvites(
      url('limit=1&status=pending&cursor=' + first.pagination.cursor)
    )
    expect(last.data.map((item) => item.id)).toEqual([ids[0]])
    expect(last.pagination).toEqual({ hasMore: false, cursor: null })
    const all = await portalInvites(url(''))
    expect(all.data.map((item) => item.id)).toEqual([ids[3], ids[2], ids[0]])
    expect((await portalInvites(url('cursor=' + ids[1]))).data.map((item) => item.id)).toEqual([
      ids[0],
    ])
    for (const row of all.data)
      expect(Object.keys(row).sort()).toEqual([
        'createdAt',
        'email',
        'expiresAt',
        'id',
        'lastSentAt',
        'status',
      ])
  })
})

describe('portal approval boundaries', () => {
  const headers = new Headers()
  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])('filters help center settings for reading (%s) and publishing (%s)', async (read, write) => {
    const auth = personalContext(
      write
        ? ['write:settings', 'write:article']
        : read
          ? ['write:settings', 'read:article']
          : ['write:settings'],
      P.HELP_CENTER_MANAGE
    )
    calls.portalAppearance.mockImplementation((_, allowed: Set<string>) => ({
      visible: allowed.has(P.HELP_CENTER_MANAGE),
    }))
    calls.publishPortalCustomisation.mockResolvedValue({ ok: true, parts: [] })
    const { revision, value } = await appearance(auth)
    expect(value).toEqual({ visible: read })
    await publish(auth, { revision }, headers)
    const options = calls.publishPortalCustomisation.mock.calls[0]![1]
    expect(options.permissions.includes(P.HELP_CENTER_MANAGE)).toBe(write)
  })
  it('uses a fresh policy and refuses a review if the live configuration changed under the lock', async () => {
    const config = { access: { visibility: 'private' }, features: { allowAnonymous: false } }
    calls.getPortalConfig.mockResolvedValueOnce(config)
    const { revision } = await getPortalAccess()
    expect(calls.getPortalConfig).toHaveBeenCalledWith('fresh')
    calls.writeLockedSettings.mockImplementation((_, apply) =>
      apply(testDb, { portalConfig: { ...config, openSignup: true } })
    )
    await expect(
      setPortalAccess(
        personalContext(['write:settings']),
        { revision, visibility: 'public' },
        headers
      )
    ).rejects.toMatchObject({ code: 'STALE_REVIEW' })
    expect(calls.updatePortalConfig).not.toHaveBeenCalled()
    expect(calls.auditPortalAccess).not.toHaveBeenCalled()
  })
  it('requires a new appearance review after another editor makes a change', async () => {
    const auth = personalContext(['write:settings'])
    calls.portalAppearance
      .mockReturnValueOnce({ title: 'Before' })
      .mockReturnValueOnce({ title: 'Updated' })
    const { revision } = await appearance(auth)
    await expect(publish(auth, { revision }, headers)).rejects.toMatchObject({
      code: 'STALE_REVIEW',
    })
    expect(calls.publishPortalCustomisation).not.toHaveBeenCalled()
  })
  it('requires a real policy edit and rejects unknown options', () => {
    const revision = '1'.repeat(64)
    expect(accessPolicy.safeParse({ revision }).success).toBe(false)
    expect(accessPolicy.safeParse({ revision, support: false }).success).toBe(true)
    expect(accessPolicy.safeParse({ revision, unknown: true }).success).toBe(false)
  })
})
