import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { invitation, eq, user } from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import type { TeamGranter } from '../team-invitation'

const mail = vi.hoisted(() => ({
  send: vi.fn(),
  mint: vi.fn(),
  append: vi.fn(),
  remove: vi.fn(),
  revoke: vi.fn(),
  revokeAll: vi.fn(),
}))
vi.mock('@/lib/server/db', async (load) => ({
  ...(await load<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@quackback/email', () => ({ sendInvitationEmail: mail.send }))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  revokeMagicLinkToken: mail.revoke,
  revokeMagicLinkTokens: mail.revokeAll,
}))
vi.mock('@/lib/server/functions/invitation-magic-link', () => ({
  INVITATION_EXPIRY_MS: 86_400_000,
  generateInvitationMagicLink: mail.mint,
  appendInviteMagicLinkToken: mail.append,
  removeInviteMagicLinkToken: mail.remove,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.cache', () => ({
  invalidatePlanLimits: vi.fn(),
}))
vi.mock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.mock('@/lib/server/domains/onboarding/onboarding-email-copy', () => ({
  invitationCopyInMainLanguage: async () => ({}),
}))
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'http://localhost',
}))

import { cancelTeamInvitation, resendTeamInvitation } from '../team-invitation-lifecycle'
const fixture = await createDbTestFixture()
const granter: TeamGranter = {
  principalId: createId('principal'),
  userId: createId('user'),
  name: 'Pat',
  role: 'admin',
  permissions: ALL_PERMISSIONS,
}

describe.skipIf(!fixture.available)('pending team invitations', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.resetAllMocks()
    await testDb
      .insert(user)
      .values({ id: granter.userId, email: 'pat@example.test', name: granter.name })
    mail.mint.mockResolvedValue({ url: 'http://localhost/accept', token: 'new-link' })
    mail.append.mockResolvedValue(true)
    mail.send.mockResolvedValue({ sent: true })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  async function seed(kind: 'team' | 'portal' = 'team', expired = false) {
    const id = createId('invite')
    const expiresAt = new Date(expired ? 0 : Date.now() + 60000)
    await testDb.insert(invitation).values({
      id,
      kind,
      email: 'new@example.test',
      status: 'pending',
      role: 'member',
      expiresAt,
      inviterId: granter.userId,
      createdAt: new Date(),
      magicLinkTokens: ['earlier-link', 'copied-link'],
    })
    const read = () => testDb.query.invitation.findFirst({ where: eq(invitation.id, id) })
    return { id, expiresAt, read }
  }
  it('checks the grant before changing the expiry or preparing an email', async () => {
    const { id, expiresAt, read } = await seed()
    const limited = { ...granter, permissions: [PERMISSIONS.MEMBER_MANAGE] }
    await expect(resendTeamInvitation(id, limited, 'Workshop')).rejects.toMatchObject({
      code: 'GRANT_CEILING',
    })
    expect((await read())?.expiresAt).toEqual(expiresAt)
    expect(mail.mint).not.toHaveBeenCalled()
    expect(mail.send).not.toHaveBeenCalled()
  })
  it('leaves portal invitations to the portal handlers', async () => {
    const { id, read } = await seed('portal')
    await expect(resendTeamInvitation(id, granter, 'Workshop')).rejects.toMatchObject({
      code: 'INVITATION_NOT_FOUND',
    })
    await expect(cancelTeamInvitation(id)).rejects.toMatchObject({ code: 'INVITATION_NOT_FOUND' })
    expect((await read())?.status).toBe('pending')
    expect(mail.mint).not.toHaveBeenCalled()
    expect(mail.revokeAll).not.toHaveBeenCalled()
  })
  it('cannot extend an expired invitation', async () => {
    const { id, read, expiresAt } = await seed('team', true)
    await expect(resendTeamInvitation(id, granter, 'Workshop')).rejects.toMatchObject({
      code: 'INVITATION_NOT_PENDING',
    })
    expect((await read())?.expiresAt).toEqual(expiresAt)
    expect(mail.mint).not.toHaveBeenCalled()
  })
  it('cancels once and releases every recorded link', async () => {
    const { id, read } = await seed()
    await cancelTeamInvitation(id)
    expect((await read())?.status).toBe('canceled')
    expect(mail.revokeAll).toHaveBeenCalledWith(['earlier-link', 'copied-link'])
    await expect(cancelTeamInvitation(id)).rejects.toMatchObject({ code: 'INVITATION_NOT_FOUND' })
    expect(mail.revokeAll).toHaveBeenCalledOnce()
  })
  it('only returns a link when delivery is unavailable', async () => {
    const { id } = await seed()
    expect(await resendTeamInvitation(id, granter, 'Workshop')).toEqual({
      invitationId: id,
      emailSent: true,
    })
    mail.send.mockResolvedValueOnce({ sent: false })
    expect(await resendTeamInvitation(id, granter, 'Workshop')).toMatchObject({
      emailSent: false,
      inviteLink: 'http://localhost/accept',
    })
  })
  it('does not send when the invitation changed while preparing the email', async () => {
    const { id } = await seed()
    mail.append.mockResolvedValueOnce(false)
    await expect(resendTeamInvitation(id, granter, 'Workshop')).rejects.toMatchObject({
      code: 'INVITATION_NOT_PENDING',
    })
    expect(mail.revoke).toHaveBeenCalledWith('new-link')
    expect(mail.send).not.toHaveBeenCalled()
  })
  it('cleans up a new link after a delivery error', async () => {
    const { id } = await seed()
    mail.send.mockRejectedValueOnce(new Error('Mail unavailable'))
    await expect(resendTeamInvitation(id, granter, 'Workshop')).rejects.toThrow('Mail unavailable')
    expect(mail.remove).toHaveBeenCalledWith(id, 'new-link')
  })
})
