import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { integrations } from '@/lib/server/db'
import { activeTracker, searchTracker, trackerIdentity } from '../manual-links'
import { installationIdentity } from '../sync/identity'
import { getIntegrationAuth } from '../token-refresh'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('../token-refresh', () => ({ getIntegrationAuth: vi.fn() }))

const fixture = await createDbTestFixture()
const auth = vi.mocked(getIntegrationAuth)
const config = { channelId: 'qb/web' }

async function install(channelId?: string, integrationType = 'github') {
  const [row] = await testDb
    .insert(integrations)
    .values({
      integrationType,
      status: 'active',
      connectedAt: new Date('2026-01-01T00:00:00Z'),
      config: channelId ? { channelId } : {},
    })
    .returning()
  return row
}

describe.skipIf(!fixture.available)('manual issue search', () => {
  beforeEach(async () => {
    await fixture.begin()
    auth.mockReset()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        items: [{ number: 1, html_url: 'https://github.com/qb/web/issues/1', title: 'Blue' }],
      })
    )
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fixture.rollback()
  })
  afterAll(fixture.close)
  it('requires a selected destination before loading the connection', async () => {
    await install()
    await expect(searchTracker('github', 'Blue')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(auth).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('rejects an active integration that does not support issue tracking', async () => {
    await install('C12345', 'slack')
    await expect(activeTracker('slack')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' })
    expect(auth).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('checks that the selected repository is still current before loading authorization', async () => {
    const row = await install(config.channelId)
    const previous = trackerIdentity({
      ...row,
      config: { ...row.config, channelId: 'qb/previous' },
    })
    await expect(searchTracker('github', 'Blue', previous.scope)).rejects.toMatchObject({
      code: 'CONNECTION_CHANGED',
    })
    expect(auth).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('stops when the installation changes during authorization even if the repository is unchanged', async () => {
    const row = await install(config.channelId)
    auth.mockResolvedValue({
      installation: installationIdentity({ ...row, connectedAt: new Date('2026-01-02T00:00:00Z') }),
      accessToken: 'test',
      config,
      secrets: {},
    })
    await expect(searchTracker('github', 'Blue', trackerIdentity(row).scope)).rejects.toMatchObject(
      {
        code: 'CONNECTION_CHANGED',
      }
    )
    expect(auth).toHaveBeenCalledWith(row.id)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('searches the reviewed repository while the connection is current', async () => {
    const row = await install(config.channelId)
    auth.mockResolvedValue({
      installation: installationIdentity(row),
      accessToken: 'test',
      config,
      secrets: {},
    })
    const rows = await searchTracker('github', 'Blue', trackerIdentity(row).scope)
    expect(rows.map((item) => item.externalId)).toEqual(['1'])
    expect(auth).toHaveBeenCalledWith(row.id)
    expect(fetch).toHaveBeenCalledOnce()
  })
})
