import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, user, eq } from '@/lib/server/db'
import { ownedWorkspaces, ownerHandoff, requireVerifiedOwner } from '../owner-access'
import {
  listOwnerWorkspacesFn,
  openOwnerWorkspaceFn,
} from '@/lib/server/functions/owner-workspaces'
import {
  transferWorkspaceOwnershipFn,
  leaveCloudWorkspaceFn,
} from '@/lib/server/functions/ownership'
import {
  previewWorkspaceDeletionFn,
  wipeCloudWorkspaceFn,
} from '@/lib/server/functions/workspace-wipe'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'

const service = vi.hoisted(() => ({
  owner: vi.fn(),
  handoff: vi.fn(),
  list: vi.fn(),
  wipe: vi.fn(),
  transfer: vi.fn(),
  sync: vi.fn(),
  cloud: vi.fn(),
  auth: vi.fn(),
  paused: vi.fn(),
  leave: vi.fn(),
  removeSelf: vi.fn(),
  fetch: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The deletion preview and the error class stay real, over a stubbed fetch.
vi.mock('@/lib/server/workspaces/workspace-context', async (original) => ({
  ...(await original<typeof import('@/lib/server/workspaces/workspace-context')>()),
  getCurrentWorkspace: () => ({ id: 'workspace-1' }),
  getWorkspaceSecretKey: () => 'workspace-a-secret-key-000000000000000000',
}))
vi.mock('@/lib/server/control-plane/client', async (original) => ({
  ...(await original<typeof import('@/lib/server/control-plane/client')>()),
  fetchWorkspaceOwnerEmail: service.owner,
  fetchOwnerWorkspaces: service.list,
  openOwnerWorkspace: service.handoff,
  transferWorkspaceOwnership: service.transfer,
  wipeCloudWorkspace: service.wipe,
  leaveCloudWorkspace: service.leave,
}))
vi.mock('@/lib/server/domains/principals/principal.service', () => ({
  leaveTeamSelf: service.removeSelf,
}))
vi.mock('@/lib/server/audit/log', () => ({ actorFromAuth: () => null }))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('../cloud.service', () => ({ getCloudConfig: service.cloud }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  readSeatPause: service.paused,
}))
vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: service.sync,
}))
vi.mock('@/lib/server/functions/auth-helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: service.auth,
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const f = { validator: () => f, handler: (fn: unknown) => fn }
    return f
  },
}))

const PREVIEW = {
  host: 'portal.example.test',
  paid: true,
  planName: 'Pro',
  endsAt: '2099-03-12T00:00:00.000Z',
  purgeAt: '2099-03-22T00:00:00.000Z',
  openInvoice: false,
}

const fixture = await createDbTestFixture()
async function teammate(verified = true) {
  const id = createId('user'),
    principalId = createId('principal')
  const email = id + '@example.test'
  await testDb
    .insert(user)
    .values({ id, name: 'Synthetic manager', email, emailVerified: verified })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId: id, role: 'admin', type: 'user', createdAt: new Date() })
  const actor = { scope: 'dashboard', user: { id, email }, principal: { id: principalId } }
  service.auth.mockResolvedValue(actor)
  service.owner.mockResolvedValue(email)
  return actor
}

describe.skipIf(!fixture.available)(
  'Cloud owner actions require the active verified person',
  () => {
    beforeEach(async () => {
      await fixture.begin()
      vi.resetAllMocks()
      service.paused.mockResolvedValue(false)
      service.cloud.mockResolvedValue({ enabled: true, canManageBilling: true })
      service.list.mockResolvedValue([{ instanceId: 'other', displayName: 'Synthetic', url: null }])
      service.handoff.mockResolvedValue('https://example.test/session')
      vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://control.example.test')
      vi.stubGlobal('fetch', service.fetch)
      service.fetch.mockImplementation(async () => Response.json(PREVIEW))
    })
    afterEach(async () => {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      await fixture.rollback()
    })
    afterAll(fixture.close)

    it('a settings administrator who is not the owner cannot list, switch, transfer or delete', async () => {
      await teammate()
      service.owner.mockResolvedValue('other@example.test')
      expect(await listOwnerWorkspacesFn()).toEqual([])
      await expect(openOwnerWorkspaceFn({ data: { instanceId: 'other' } })).rejects.toMatchObject({
        code: 'OWNER_REQUIRED',
      })
      await expect(
        transferWorkspaceOwnershipFn({ data: { toEmail: 'member@example.test' } })
      ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      await expect(wipeCloudWorkspaceFn({ data: { confirm: 'wipe' } })).rejects.toMatchObject({
        code: 'OWNER_REQUIRED',
      })
      for (const call of [service.handoff, service.list, service.transfer, service.wipe])
        expect(call).not.toHaveBeenCalled()
    })
    it('a matching verified owner may list and open a sibling using the signed-in dashboard', async () => {
      const actor = await teammate()
      service.owner.mockResolvedValue(' ' + actor.user.email.toUpperCase() + ' ')
      expect(await listOwnerWorkspacesFn()).toHaveLength(1)
      await expect(openOwnerWorkspaceFn({ data: { instanceId: 'other' } })).resolves.toEqual({
        url: 'https://example.test/session',
      })
      expect(service.handoff).toHaveBeenCalledTimes(1)
      expect(service.auth).toHaveBeenCalledWith({ permission: 'settings.manage' })
    })
    it('unverified, expired or stale identity does not authorize the owner even with a matching session email', async () => {
      const actor = await teammate(false)
      await expect(requireVerifiedOwner(actor)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      await testDb
        .update(user)
        .set({ emailVerified: true, email: null })
        .where(eq(user.id, actor.user.id))
      await expect(requireVerifiedOwner(actor)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      await expect(
        requireVerifiedOwner({ ...actor, user: { ...actor.user, email: null } })
      ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      await testDb
        .update(user)
        .set({ emailVerified: true, email: 'changed@example.test' })
        .where(eq(user.id, actor.user.id))
      await expect(requireVerifiedOwner(actor)).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      expect(service.owner).not.toHaveBeenCalled()
    })
    it('a changed Cloud owner or role during the provider request suppresses even a successful response', async () => {
      const actor = await teammate()
      service.owner
        .mockResolvedValueOnce(actor.user.email)
        .mockResolvedValueOnce('other@example.test')
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      service.list.mockImplementationOnce(async () => {
        await testDb
          .update(principal)
          .set({ role: 'user' })
          .where(eq(principal.id, actor.principal.id))
        return [{ instanceId: 'other' }]
      })
      await expect(ownedWorkspaces(actor)).resolves.toEqual([])
    })
    it('rechecks the seat after opening another workspace and propagates seat lookup failures', async () => {
      const actor = await teammate()
      service.paused.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      service.paused.mockRejectedValueOnce(new Error('No seat data'))
      await expect(ownerHandoff(actor, 'other')).rejects.toThrow('No seat data')
      expect(service.handoff).toHaveBeenCalledTimes(1)
    })
    it.each(['seat paused', 'seat status unavailable'])(
      'lets a verified non-owner leave when %s',
      async (scenario) => {
        const actor = await teammate()
        service.owner.mockResolvedValue('owner@example.test')
        if (scenario === 'seat paused') service.paused.mockResolvedValue(true)
        else service.paused.mockRejectedValue(new Error('No seat data'))
        await expect(leaveCloudWorkspaceFn({ data: {} })).resolves.toEqual({ left: true })
        expect(service.paused).not.toHaveBeenCalled()
        expect(service.removeSelf).toHaveBeenCalledWith(
          actor.principal.id,
          null,
          expect.any(Headers)
        )
        expect(service.leave).toHaveBeenCalledWith(actor.user.email)
        expect(service.removeSelf.mock.invocationCallOrder[0]!).toBeLessThan(
          service.leave.mock.invocationCallOrder[0]!
        )
      }
    )
    it('keeps an owner on the team when their seat is paused', async () => {
      await teammate()
      service.paused.mockResolvedValue(true)
      await expect(leaveCloudWorkspaceFn({ data: {} })).rejects.toMatchObject({
        code: 'OWNER_CANNOT_LEAVE',
      })
      expect(service.removeSelf).not.toHaveBeenCalled()
      expect(service.leave).not.toHaveBeenCalled()
    })
    it.each([
      'unverified',
      'different session user',
      'blocked',
      'missing session email',
      'stale session email',
    ])('refuses to remove membership for a %s identity', async (reason) => {
      const actor = await teammate(reason !== 'unverified')
      if (reason === 'blocked')
        await testDb
          .update(principal)
          .set({ blockedAt: new Date() })
          .where(eq(principal.id, actor.principal.id))
      if (reason === 'different session user') actor.user.id = createId('user')
      if (reason === 'missing session email') actor.user.email = ''
      if (reason === 'stale session email') actor.user.email = 'other@example.test'
      service.owner.mockResolvedValue('owner@example.test')
      await expect(leaveCloudWorkspaceFn({ data: {} })).rejects.toMatchObject({
        code: 'EMAIL_REQUIRED',
      })
      expect(service.owner).not.toHaveBeenCalled()
      expect(service.removeSelf).not.toHaveBeenCalled()
      expect(service.leave).not.toHaveBeenCalled()
    })
    it('requires an identified successor before an owner can leave', async () => {
      await teammate()
      await expect(leaveCloudWorkspaceFn({ data: {} })).rejects.toMatchObject({
        code: 'OWNER_CANNOT_LEAVE',
      })
      service.owner.mockResolvedValueOnce(null)
      await expect(leaveCloudWorkspaceFn({ data: {} })).rejects.toMatchObject({
        code: 'OWNER_UNAVAILABLE',
      })
    })
    it('keeps the verified owner’s existing transfer and deletion actions available', async () => {
      await teammate()
      await expect(
        transferWorkspaceOwnershipFn({ data: { toEmail: 'New@example.test' } })
      ).resolves.toEqual({ ownerEmail: 'new@example.test' })
      expect(service.transfer).toHaveBeenCalledWith('new@example.test')
      expect(service.sync).toHaveBeenCalledOnce()
      await expect(wipeCloudWorkspaceFn({ data: { confirm: 'wipe' } })).resolves.toMatchObject({
        wiped: true,
      })
      expect(service.wipe).toHaveBeenCalledOnce()
    })
    it('reads the deletion preview for the verified owner', async () => {
      await teammate()
      await expect(previewWorkspaceDeletionFn()).resolves.toEqual(PREVIEW)
      expect(service.fetch).toHaveBeenCalledOnce()
    })
    it('refuses the deletion preview to a non-owner without asking Cloud for it', async () => {
      await teammate()
      service.owner.mockResolvedValue('other@example.test')
      await expect(previewWorkspaceDeletionFn()).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      expect(service.fetch).not.toHaveBeenCalled()
    })
    it.each([
      ['Cloud is off', { enabled: false, canUpgrade: true, canManageBilling: true }],
      ['billing is not offered', { enabled: true, canUpgrade: false, canManageBilling: false }],
    ])('refuses the deletion preview when %s', async (_case, cloud) => {
      await teammate()
      service.cloud.mockResolvedValue(cloud)
      await expect(previewWorkspaceDeletionFn()).rejects.toMatchObject({
        code: 'CLOUD_ACTIONS_UNAVAILABLE',
      })
      expect(service.owner).not.toHaveBeenCalled()
      expect(service.fetch).not.toHaveBeenCalled()
    })
    it.each(['widget', 'portal'])(
      'refuses the deletion preview to a %s session, even the owner’s',
      async (scope) => {
        service.auth.mockResolvedValue({ ...(await teammate()), scope })
        await expect(previewWorkspaceDeletionFn()).rejects.toThrow('Requires a dashboard session')
        expect(service.owner).not.toHaveBeenCalled()
        expect(service.fetch).not.toHaveBeenCalled()
      }
    )
    it('gives no preview when Cloud answers with a malformed one or refuses', async () => {
      await teammate()
      service.fetch.mockResolvedValueOnce(Response.json({ ...PREVIEW, paid: 'yes' }))
      await expect(previewWorkspaceDeletionFn()).resolves.toBeNull()
      service.fetch.mockResolvedValueOnce(new Response(null, { status: 405 }))
      await expect(previewWorkspaceDeletionFn()).resolves.toBeNull()
      expect(service.fetch).toHaveBeenCalledTimes(2)
    })
    it('reports a deletion that billing refused, and throws every other refusal', async () => {
      await teammate()
      const wipe = () => wipeCloudWorkspaceFn({ data: { confirm: 'wipe' } })
      service.wipe.mockRejectedValueOnce(
        new ControlPlaneUnavailableError('billing_stop_failed', 409)
      )
      await expect(wipe()).resolves.toEqual({ wiped: false, reason: 'billing_stop_failed' })
      for (const refusal of [
        new ControlPlaneUnavailableError('workspace_busy', 409),
        new ControlPlaneUnavailableError('billing_stop_failed', 500),
        new ControlPlaneUnavailableError(),
      ]) {
        service.wipe.mockRejectedValueOnce(refusal)
        await expect(wipe()).rejects.toBe(refusal)
      }
    })
    it('a blocked or paused seat, disabled Cloud and unknown owner all fail closed', async () => {
      const actor = await teammate()
      service.paused.mockResolvedValueOnce(true)
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      service.cloud.mockResolvedValueOnce({ enabled: false, canUpgrade: true })
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      service.owner.mockResolvedValueOnce(null)
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      await testDb
        .update(principal)
        .set({ blockedAt: new Date() })
        .where(eq(principal.id, actor.principal.id))
      await expect(ownerHandoff(actor, 'other')).rejects.toMatchObject({ code: 'OWNER_REQUIRED' })
      expect(service.handoff).not.toHaveBeenCalled()
    })
  }
)
