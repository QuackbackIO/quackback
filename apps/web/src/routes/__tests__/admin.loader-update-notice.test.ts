/**
 * Cloud workspaces are upgraded for their owners, so the admin layout never
 * tells them a new release is out. A self-hosted install still hears about it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

vi.stubGlobal('__APP_VERSION__', '0.1.0')

vi.mock('@/lib/server/functions/notifications', () => ({
  getUnreadCountFn: vi.fn(async () => ({ count: 0 })),
  getNotificationsFn: vi.fn(async () => ({ notifications: [], total: 0, unreadCount: 0 })),
}))
vi.mock('@/lib/server/functions/portal', () => ({
  fetchUserAvatar: async () => ({ avatarUrl: null }),
}))
vi.mock('@/lib/server/functions/plan-notice', () => ({ getPlanNotice: async () => null }))

const RELEASE = { version: '9.9.9', releaseUrl: 'https://example.com/releases/v9.9.9' }
const getLatestVersion = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/version', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/version')>()),
  getLatestVersion,
}))

const { Route } = await import('../admin')

type Loader = (ctx: {
  context: Record<string, unknown>
  location: { pathname: string }
}) => Promise<{ latestVersion: unknown }>
const loader = (Route as unknown as { options: { loader: Loader } }).options.loader

afterEach(() => {
  getLatestVersion.mockReset()
})

function loadAdmin(context: Record<string, unknown>) {
  getLatestVersion.mockResolvedValue(RELEASE)
  return loader({
    context: {
      queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      user: { id: 'user_1', name: 'Ada', email: 'ada@example.com', image: null },
      principal: { id: 'principal_1', chatAvailability: 'online' },
      permissions: [],
      personLocale: 'en',
      ...context,
    },
    location: { pathname: '/admin' },
  })
}

describe('admin loader: update notice', () => {
  it('tells a self-hosted install about a newer release', async () => {
    const data = await loadAdmin({ sectionDomainsCloud: false })

    expect(getLatestVersion).toHaveBeenCalledTimes(1)
    expect(data.latestVersion).toEqual(RELEASE)
  })

  it('never checks for or shows a release on a cloud workspace', async () => {
    const data = await loadAdmin({ sectionDomainsCloud: true })

    expect(getLatestVersion).not.toHaveBeenCalled()
    expect(data.latestVersion).toBeNull()
  })
})
