// @vitest-environment happy-dom
/**
 * The admin layout (rail, banners, the entity modals' slot) wraps every admin
 * page. Every navigation hands the tree a fresh route context and location, a
 * search-only one included (opening a conversation), and the layout shows
 * none of what changed, so it renders nothing again for one; its loader's
 * answer and the viewer's permissions still reach it when they change.
 *
 * The first time a post opens, its content loads inside the modal's own
 * dialog: one dialog mounts, not a placeholder dialog and then the real one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { DEFAULT_FEATURE_FLAGS } from '@/lib/shared/types/settings'

vi.stubGlobal('__APP_VERSION__', '0.0.0-test')

const shell = vi.hoisted(() => ({
  sidebarRenders: 0,
  widgetRenders: 0,
  launcherHidden: null as boolean | null,
  avatarUrl: 'https://cdn.example.com/a.png',
  sidebarAvatar: null as string | null,
  guardCalls: [] as unknown[],
  guard: null as null | {
    user: { id: string; name: string; email: string; image: null }
    principal: { id: string; role: string; chatAvailability: 'online' }
    permissions: string[]
  },
}))

vi.mock('@/components/admin/admin-sidebar', () => ({
  AdminSidebar: ({ initialUserData }: { initialUserData?: { avatarUrl: string | null } }) => {
    shell.sidebarRenders++
    shell.sidebarAvatar = initialUserData?.avatarUrl ?? null
    return null
  },
}))
vi.mock('@/components/shared/cloud-quackback-widget', () => ({
  CloudQuackbackWidget: ({ launcherHidden }: { launcherHidden?: boolean }) => {
    shell.widgetRenders++
    shell.launcherHidden = launcherHidden ?? false
    return null
  },
}))
vi.mock('@/lib/client/hooks/use-admin-presence', () => ({ useAdminPresence: () => {} }))
vi.mock('@/lib/server/functions/workspace-utils', () => ({
  requireWorkspaceRole: async (args: unknown) => {
    shell.guardCalls.push(args)
    return shell.guard
  },
}))
vi.mock('@/lib/server/functions/portal', () => ({
  fetchUserAvatar: async () => ({ avatarUrl: shell.avatarUrl }),
}))
vi.mock('@/lib/server/functions/version', () => ({
  getLatestVersion: async () => null,
  isNewerVersion: () => false,
}))
vi.mock('@/lib/server/functions/plan-notice', () => ({ getPlanNotice: async () => null }))

const dialogs = vi.hoisted(() => ({ mounts: 0 }))
vi.mock('@/components/ui/dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/dialog')>()
  const { useEffect } = await import('react')
  function Dialog(props: Parameters<typeof actual.Dialog>[0]) {
    useEffect(() => {
      dialogs.mounts++
    }, [])
    return <actual.Dialog {...props} />
  }
  return { ...actual, Dialog }
})
vi.mock('@/components/admin/feedback/post-modal', async () => {
  const { useIntl } = await import('react-intl')
  return {
    PostModalContent: ({ postId }: { postId: string }) => {
      const seeded = useIntl().messages['admin.feedback.seededProbe']
      return (
        <p>
          content of {postId}
          {seeded ? `, with ${String(seeded)}` : ''}
        </p>
      )
    },
  }
})
vi.mock('@/lib/server/functions/notifications', () => ({
  getUnreadCountFn: async () => ({ count: 0 }),
  getNotificationsFn: async () => ({ notifications: [], total: 0, unreadCount: 0 }),
}))

const { Route: AdminRouteImport } = await import('../admin')
const { expireRouteContext } = await import('@/lib/client/route-context-memo')

afterEach(() => {
  cleanup()
  expireRouteContext()
})

const POST = 'post_01h455vb4pex5vsknk084sn02q'

const rootAnswer = {
  settings: { featureFlags: { ...DEFAULT_FEATURE_FLAGS, supportInbox: true } },
  personLocale: 'en',
}

function grant(permissions: PermissionKey[]) {
  shell.guard = {
    user: { id: 'user_1', name: 'Ada', email: 'ada@example.com', image: null },
    principal: { id: 'principal_1', role: 'member', chatAvailability: 'online' },
    permissions,
  }
}

function buildRouter(queryClient: QueryClient, initialEntry = '/admin/inbox') {
  const rootRoute = createRootRouteWithContext<object>()({
    beforeLoad: () => rootAnswer,
    component: () => <Outlet />,
  })
  // The real admin route, mounted under a stand-in root as the route tree does.
  const adminRoute = AdminRouteImport.update({
    id: '/admin',
    path: '/admin',
    getParentRoute: () => rootRoute,
  } as never) as unknown as AnyRoute
  const home = createRoute({
    getParentRoute: () => adminRoute,
    path: '/',
    component: () => <p>home page</p>,
  })
  const inbox = createRoute({
    getParentRoute: () => adminRoute,
    path: '/inbox',
    validateSearch: (search: Record<string, unknown>) => search as { i?: string },
    component: () => <p>inbox page</p>,
  })
  const roadmap = createRoute({
    getParentRoute: () => adminRoute,
    path: '/roadmap',
    component: () => <p>roadmap page</p>,
  })
  // A page that seeds its area's strings, as the translated admin pages do.
  const seeded = createRoute({
    getParentRoute: () => adminRoute,
    path: '/feedback',
    loader: () => ({ areaMessages: { 'admin.feedback.seededProbe': 'the seeded strings' } }),
    component: () => <p>feedback page</p>,
  })
  return createRouter({
    routeTree: rootRoute.addChildren([adminRoute.addChildren([home, inbox, roadmap, seeded])]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    context: { queryClient },
  })
}

async function mount(initialEntry?: string, page = 'inbox page') {
  shell.sidebarRenders = 0
  shell.widgetRenders = 0
  const queryClient = new QueryClient()
  const router = buildRouter(queryClient, initialEntry)
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
  await screen.findByText(page)
  return router
}

describe('admin layout renders', () => {
  it('renders nothing again for a search-only navigation or a navigation between pages', async () => {
    grant([PERMISSIONS.CHANGELOG_VIEW_DRAFT])
    const router = await mount()
    const settled = { sidebar: shell.sidebarRenders, widget: shell.widgetRenders }

    await act(() => router.navigate({ to: '/admin/inbox', search: { i: 'one' } } as never))
    await act(() => router.navigate({ to: '/admin/inbox', search: { i: 'two' } } as never))
    await act(() => router.navigate({ to: '/admin/roadmap' } as never))
    await screen.findByText('roadmap page')

    expect({ sidebar: shell.sidebarRenders, widget: shell.widgetRenders }).toEqual(settled)
  })

  it('shows the help launcher on Home only, and only the launcher renders again', async () => {
    grant([])
    const router = await mount('/admin/', 'home page')
    expect(shell.launcherHidden).toBe(false)
    const settled = { sidebar: shell.sidebarRenders, widget: shell.widgetRenders }

    await act(() => router.navigate({ to: '/admin/inbox' } as never))
    await screen.findByText('inbox page')
    expect(shell.launcherHidden).toBe(true)

    await act(() => router.navigate({ to: '/admin/feedback' } as never))
    await screen.findByText('feedback page')
    expect(shell.launcherHidden).toBe(true)

    // Leaving Home hides the launcher: it renders once more, the rail never.
    expect({ sidebar: shell.sidebarRenders, widget: shell.widgetRenders }).toEqual({
      ...settled,
      widget: settled.widget + 1,
    })
  })

  it('opens a post in one dialog, its content arriving inside it', async () => {
    grant([])
    const router = await mount()
    const mounted = dialogs.mounts

    await act(() => router.navigate({ to: '/admin/inbox', search: { post: POST } } as never))

    expect(await screen.findByText(`content of ${POST}`)).toBeTruthy()
    expect(dialogs.mounts - mounted).toBe(1)
  })

  it('opens a post with the strings the page seeded for its area', async () => {
    grant([])
    const router = await mount()
    await act(() => router.navigate({ to: '/admin/feedback' } as never))
    await screen.findByText('feedback page')

    await act(() => router.navigate({ to: '/admin/feedback', search: { post: POST } } as never))

    expect(await screen.findByText(`content of ${POST}, with the seeded strings`)).toBeTruthy()
  })

  it('still hands the rail what its loader answers after a refresh', async () => {
    grant([PERMISSIONS.CHANGELOG_VIEW_DRAFT])
    shell.avatarUrl = 'https://cdn.example.com/a.png'
    const router = await mount()
    expect(shell.sidebarAvatar).toBe('https://cdn.example.com/a.png')

    shell.avatarUrl = 'https://cdn.example.com/b.png'
    await act(() => router.invalidate())

    expect(shell.sidebarAvatar).toBe('https://cdn.example.com/b.png')
  })

  it('hands the role guard the full page being opened, so sign-in can return to it', async () => {
    grant([])
    expireRouteContext()
    shell.guardCalls = []
    await mount('/admin/inbox?i=conv_1#m2')

    expect(shell.guardCalls[0]).toEqual({
      data: { allowedRoles: ['admin', 'member'], callbackUrl: '/admin/inbox?i=conv_1#m2' },
    })
  })
})
