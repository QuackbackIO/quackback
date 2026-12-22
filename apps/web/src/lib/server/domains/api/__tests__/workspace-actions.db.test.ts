import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import type { ApiAuthContext } from '../auth'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { importRuns, principal, settings, sql } from '@/lib/server/db'
import { requestAs } from './route-fixture'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'
import { Route as diff } from '@/routes/api/v1/imports/plans/$planId.diff'
import { personalContext } from './personal-context'
import { Route as runs } from '@/routes/api/v1/imports/runs/index'
import { Route as workspace } from '@/routes/api/v1/workspace/index'
import { Route as owned } from '@/routes/api/v1/workspace/owned'
import { Route as snippet } from '@/routes/api/v1/widget/snippet'
import { Route as instructions } from '@/routes/api/v1/widget/instructions'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const state = vi.hoisted(() => ({
  list: vi.fn(),
  profile: vi.fn(),
  send: vi.fn(),
  pooled: false,
}))
vi.mock('../account', () => ({ profileRow: state.profile }))
vi.mock('../../settings/cloud/owner-access', () => ({ ownedWorkspaces: state.list }))
vi.mock('../../settings/cloud/cloud.service', () => ({
  getCloudConfig: async () => ({ enabled: state.pooled }),
}))
vi.mock('../../onboarding/install-instructions', () => ({ sendInstructions: state.send }))
vi.mock('../../onboarding/messenger-install', () => ({
  getMessengerInstallStatus: async () => ({ enabled: true }),
}))
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://workspace.example.org',
  config: {
    get isPooledTenancy() {
      return state.pooled
    },
    baseUrl: 'https://workspace.example.org',
  },
}))

const fixture = await createDbTestFixture()
const manager = P.SETTINGS_MANAGE,
  audit = P.AUDIT_VIEW
const settingsReader = personalContext(['read:settings'], manager)
const other = personalContext(['read:access', 'read:settings'], manager, audit)
const profile = {
  userId: createId('user'),
  principalId: createId('principal'),
  name: 'Teammate',
  email: 'team@example.org',
  emailVerified: true,
}
const requestHistory = (caller: ApiAuthContext, query = '') =>
  requestAs(runs, caller, { path: 'imports/runs/' + query })

describe.skipIf(!fixture.available)('workspace and migration API', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.resetAllMocks()
    state.pooled = false
    state.profile.mockResolvedValue(profile)
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function seedHistory() {
    await testDb.insert(principal).values(
      [settingsReader, other].map(({ principalId }) => ({
        id: principalId,
        type: 'service' as const,
        createdAt: new Date(),
      }))
    )
    const mine = [createId('import_run'), createId('import_run'), createId('import_run')]
      .sort()
      .reverse()
    const foreign = createId('import_run')
    for (const [i, id] of [...mine, foreign].entries()) {
      await testDb.insert(importRuns).values({
        id,
        source: 'csv',
        fileName: 'private.csv',
        initiatedByPrincipalId: id === foreign ? other.principalId : settingsReader.principalId,
        errorReport: [{ row: 1, message: 'private row' }],
        // The newest two tie. The third is only one microsecond older.
        createdAt:
          i < 2
            ? sql`'2026-01-02T12:00:00.000002Z'::timestamptz`
            : sql`'2026-01-02T12:00:00.000001Z'::timestamptz`,
      })
    }
    return { mine, foreign }
  }

  it('pages the calling key’s own runs without losing ties or returning filenames and errors', async () => {
    const { mine, foreign } = await seedHistory()
    let cursor: string | null = null
    for (const [i, id] of mine.entries()) {
      const response = await requestHistory(
        settingsReader,
        '?limit=1' + (cursor ? '&cursor=' + cursor : '')
      )
      expect(response.status).toBe(200)
      const page = await response.json()
      expect(page.data).toEqual([
        {
          id,
          source: 'csv',
          status: 'pending',
          reviewed: false,
          mine: true,
          createdAt: expect.any(String),
          finishedAt: null,
          totals: null,
        },
      ])
      const hasMore = i < mine.length - 1
      expect(page.meta.pagination).toEqual({ hasMore, cursor: hasMore ? id : null })
      cursor = page.meta.pagination.cursor
    }
    const denied = await requestHistory(settingsReader, '?cursor=' + foreign)
    expect(denied.status).toBe(400)
    expect((await denied.json()).error.code).toBe('INVALID_CURSOR')
    expect((await requestHistory(settingsReader, '?limit=101')).status).toBe(400)
  })

  it('requires the admin tier, audit permission and both read scopes for workspace history', async () => {
    const { foreign } = await seedHistory()
    const query = '?view=workspace'
    const denied: ApiAuthContext[] = [
      personalContext(['read:settings'], manager, audit),
      personalContext(['read:access'], manager, audit),
      personalContext(['read:access', 'read:settings'], manager),
      personalContext(['read:access', 'read:settings'], audit),
      { ...other, role: 'member' },
    ]
    for (const key of denied) expect((await requestHistory(key, query)).status).toBe(403)
    const response = await requestHistory(other, query)
    expect(response.status).toBe(200)
    const page = await response.json()
    expect(page.data).toHaveLength(4)
    expect(page.data.filter((row: { mine: boolean }) => row.mine)).toEqual([
      expect.objectContaining({ id: foreign }),
    ])
    expect(JSON.stringify(page)).not.toContain('private')
  })

  it('returns only HTTPS origins for other owned workspaces, dropping handoff details', async () => {
    const scopes: ApiKeyScope[] = ['read:account', 'read:access', 'read:settings']
    const req = { path: 'workspace/owned' }
    for (const absent of scopes) {
      expect(
        (
          await requestAs(
            owned,
            personalContext(
              scopes.filter((s) => s !== absent),
              manager
            ),
            req
          )
        ).status
      ).toBe(403)
    }
    expect((await requestAs(owned, personalContext(scopes, P.BOARD_MANAGE), req)).status).toBe(403)
    expect(state.list).not.toHaveBeenCalled()
    const rows = [
      'https://other.example.org/portal?t=temporary#setup',
      'http://example.org',
      'https://name@example.org',
      'pending',
      null,
    ].map((url, i) => ({ instanceId: String(i), displayName: 'Other', url, extra: 'private' }))
    state.list.mockResolvedValue(rows)
    const response = await requestAs(owned, personalContext(scopes, manager), req)
    expect(state.list).toHaveBeenCalledWith({
      user: { id: profile.userId, email: profile.email },
      principal: { id: profile.principalId },
    })
    expect(await response.json()).toEqual({
      data: rows.map(({ instanceId, displayName }, i) => ({
        instanceId,
        displayName,
        origin: i === 0 ? 'https://other.example.org' : null,
      })),
    })
  })

  it('limits install checks to a dedicated install and keeps widget snippets on the selected origin', async () => {
    for (const [route, path] of [
      [workspace, 'workspace/'],
      [snippet, 'widget/snippet'],
    ] as const) {
      expect(
        (await requestAs(route, personalContext(['read:chat'], manager), { path })).status
      ).toBe(403)
      expect(
        (await requestAs(route, personalContext(['read:settings'], P.BOARD_MANAGE), { path }))
          .status
      ).toBe(403)
    }
    const req = { path: 'workspace/' }
    const local = await requestAs(workspace, settingsReader, req)
    expect(await local.json()).toMatchObject({
      data: {
        name: 'Example',
        cloud: false,
        install: { email: expect.any(Boolean), storage: expect.any(Boolean) },
      },
    })
    state.pooled = true
    const hosted = await requestAs(workspace, settingsReader, req)
    expect(await hosted.json()).toMatchObject({
      data: { name: 'Example', cloud: true, install: null },
    })
    const widget = await requestAs(snippet, settingsReader, { path: 'widget/snippet' })
    expect(await widget.json()).toMatchObject({
      data: { enabled: true, snippet: expect.stringContaining('https://workspace.example.org') },
    })
  })

  it('requires a verified account before sending widget instructions', async () => {
    const req = {
      method: 'POST',
      path: 'widget/instructions',
      body: { email: 'developer@example.org' },
    } as const
    for (const missing of [
      personalContext(['write:settings'], manager),
      personalContext(['write:account'], manager),
    ]) {
      expect((await requestAs(instructions, missing, req)).status).toBe(403)
    }
    const writer = personalContext(['write:account', 'write:settings'], manager)
    state.profile.mockResolvedValueOnce({ ...profile, email: null })
    expect((await requestAs(instructions, writer, req)).status).toBe(403)
    state.profile.mockResolvedValueOnce({ ...profile, emailVerified: false })
    const denied = await requestAs(instructions, writer, req)
    expect(denied.status).toBe(403)
    expect((await denied.json()).error.code).toBe('VERIFIED_SENDER_REQUIRED')
    expect(state.send).not.toHaveBeenCalled()
    state.send.mockResolvedValue({ ok: true })
    expect((await requestAs(instructions, writer, req)).status).toBe(200)
    expect(state.send).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: { id: profile.principalId, role: writer.role },
        user: { id: profile.userId, name: profile.name, email: profile.email },
      }),
      req.body
    )
  })
  it('keeps the reviewed import error for an expired difference', async () => {
    const planId = createId('import_run')
    const key = personalContext(
      ['write:settings', 'write:article'],
      P.SETTINGS_MANAGE,
      P.HELP_CENTER_MANAGE
    )
    const response = await requestAs(diff, key, {
      params: { planId },
      path: 'imports/plans/' + planId + '/diff?record=1',
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: 'IMPORT_NOT_FOUND' } })
  })
  it('reports an outage separately from an empty list of owned workspaces', async () => {
    const key = personalContext(['read:settings', 'read:account', 'read:access'], manager)
    state.list.mockRejectedValueOnce(new ControlPlaneUnavailableError('private upstream detail'))
    const response = await requestAs(owned, key, { path: 'workspace/owned' })
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.error.code).toBe('CLOUD_UNAVAILABLE')
    expect(JSON.stringify(body)).not.toContain('private upstream detail')
  })
  it('keeps the reason for an admin-only import history refusal', async () => {
    const response = await requestHistory({ ...other, role: 'member' }, '?view=workspace')
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: 'ADMIN_REQUIRED' } })
  })
  it('preserves the workspace error when the workspace is not set up', async () => {
    await testDb.delete(settings)
    const response = await requestAs(workspace, settingsReader, { path: 'workspace/' })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({
      error: { code: 'WORKSPACE_NOT_FOUND', message: 'Workspace unavailable.' },
    })
  })
  it('returns the instruction email retry window when the teammate hits the hourly limit', async () => {
    const { assertInstallInstructionsAllowed, INSTALL_INSTRUCTIONS_PER_HOUR } =
      await vi.importActual<typeof import('../../onboarding/messenger-install')>(
        '../../onboarding/messenger-install'
      )
    const sender = createId('principal')
    for (let n = 0; n < INSTALL_INSTRUCTIONS_PER_HOUR; n++)
      await assertInstallInstructionsAllowed(sender, 'admin')
    state.send.mockImplementationOnce(() => assertInstallInstructionsAllowed(sender, 'admin'))
    const writer = personalContext(['write:account', 'write:settings'], manager)
    const res = await requestAs(instructions, writer, {
      path: 'widget/instructions',
      method: 'POST',
      body: { email: 'teammate@example.org' },
    })
    expect(res.status).toBe(429)
    expect(await res.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })
    const seconds = Number(res.headers.get('retry-after'))
    expect(seconds).toBeGreaterThan(0)
    expect(seconds).toBeLessThanOrEqual(3600)
  })
})
