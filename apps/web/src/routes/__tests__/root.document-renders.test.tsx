// @vitest-environment happy-dom
/**
 * The root document wraps every page in the theme provider. Every navigation
 * hands the tree a fresh root context, a search-only one included, and the
 * document shows none of it unless the theme, the language or the kind of
 * page (admin, portal, widget) changed, so it renders nothing again for a
 * navigation between admin pages; a change to the theme still reaches it.
 *
 * The document advertises the status feed to feed readers only where one is
 * served it: a reader has no session, so a private portal turns it away.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  RouterProvider,
  createMemoryHistory,
  createRoute,
  createRouter,
} from '@tanstack/react-router'

const doc = vi.hoisted(() => ({
  themeRenders: 0,
  defaultTheme: '' as string | undefined,
  bootstrap: null as null | Record<string, unknown>,
}))

vi.mock('@/lib/server/functions/bootstrap', () => ({
  getBootstrapData: async () => doc.bootstrap,
}))
vi.mock('@/components/theme-provider', () => ({
  ThemeProvider: ({ children, defaultTheme }: { children: ReactNode; defaultTheme?: string }) => {
    doc.themeRenders++
    doc.defaultTheme = defaultTheme
    return <>{children}</>
  },
}))
vi.mock('@/components/shared/document-head', () => ({
  DocumentHead: () => null,
  DocumentScripts: () => null,
}))
vi.mock('@/components/shared/ott-handler', () => ({ OttHandler: () => null }))
vi.mock('@/components/shared/visitor-beacon', () => ({ VisitorBeacon: () => null }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  HeadContent: () => null,
}))
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }))

const { Route: RootRoute } = await import('../__root')
const { MinimalDocument } = await import('@/components/shared/minimal-document')
const { NotFoundPage } = await import('@/components/shared/error-page')
const { expireRouteContext } = await import('@/lib/client/route-context-memo')

afterEach(() => {
  cleanup()
  expireRouteContext()
})

function bootstrap(themeCookie: 'light' | 'dark', settings: Record<string, unknown> = {}) {
  doc.bootstrap = {
    baseUrl: 'http://localhost',
    session: null,
    settings: { featureFlags: {}, ...settings },
    onboarding: { complete: true, needsSetupWizard: false },
    userRole: 'admin',
    themeCookie,
    prefersColorScheme: null,
    managedFieldPaths: [],
    registeredAuthProviders: [],
    personLocale: 'en',
    updateBannerDismissedVersion: null,
    billingEnabled: false,
    cloudEnabled: false,
  }
}

function buildRouter() {
  const inbox = createRoute({
    getParentRoute: () => RootRoute,
    path: '/admin/inbox',
    validateSearch: (search: Record<string, unknown>) => search as { i?: string },
    component: () => <p>inbox page</p>,
  })
  const roadmap = createRoute({
    getParentRoute: () => RootRoute,
    path: '/admin/roadmap',
    component: () => <p>roadmap page</p>,
  })
  return createRouter({
    routeTree: RootRoute.addChildren([inbox, roadmap]),
    history: createMemoryHistory({ initialEntries: ['/admin/inbox'] }),
    context: { queryClient: {} as never },
  })
}

async function mount() {
  doc.themeRenders = 0
  const router = buildRouter()
  // The document renders <html> itself, so it mounts on the document.
  render(<RouterProvider router={router} />, { container: document as never })
  await screen.findByText('inbox page')
  return router
}

describe('root document renders', () => {
  it('renders nothing again for navigations between admin pages', async () => {
    bootstrap('dark')
    const router = await mount()
    const settled = doc.themeRenders

    await act(() => router.navigate({ to: '/admin/inbox', search: { i: 'one' } } as never))
    await act(() => router.navigate({ to: '/admin/inbox', search: { i: 'two' } } as never))
    await act(() => router.navigate({ to: '/admin/roadmap' } as never))
    await screen.findByText('roadmap page')

    expect(doc.themeRenders).toBe(settled)
    expect(doc.defaultTheme).toBe('dark')
  })

  it('still follows a theme change', async () => {
    bootstrap('dark')
    const router = await mount()
    expect(doc.defaultTheme).toBe('dark')

    bootstrap('light')
    expireRouteContext()
    await act(() => router.invalidate())

    expect(doc.defaultTheme).toBe('light')
  })

  // Labs rows are ignored: a workspace that stored an old appearance and one
  // with no row at all render the same document, with no theme marker.
  it.each([
    ['no stored appearance', {}],
    ['a stored legacy appearance', { visualTheme: 'legacy' }],
    ['a stored refined appearance', { visualTheme: 'refined' }],
  ])('renders one theme for %s', async (_label, settings) => {
    bootstrap('dark', settings)
    await mount()
    expect(document.documentElement.hasAttribute('data-visual-theme')).toBe(false)
  })
})

describe("a portal section's own hostname", () => {
  it('marks the document with the page / shows there, for the browser router', async () => {
    bootstrap('dark')
    doc.bootstrap = { ...doc.bootstrap, sectionHome: '/hc' }
    await mount()
    expect(document.documentElement.getAttribute('data-section-home')).toBe('/hc')
  })

  it('leaves the mark off everywhere else', async () => {
    bootstrap('dark')
    doc.bootstrap = { ...doc.bootstrap, sectionHome: null }
    await mount()
    expect(document.documentElement.hasAttribute('data-section-home')).toBe(false)
  })
})

describe('the RSS feed the document advertises', () => {
  const statusPageMatches = (settings: Record<string, unknown>) => [
    { routeId: '__root__', context: { settings } },
    { routeId: '/_portal', context: { settings } },
    { routeId: '/_portal/status/', context: { settings } },
  ]
  const alternateHref = (settings: Record<string, unknown>) => {
    const head = (
      RootRoute.options.head as unknown as (ctx: { matches: unknown[] }) => {
        links: Array<{ rel: string; href: string }>
      }
    )({ matches: statusPageMatches(settings) })
    return head.links.find((link) => link.rel === 'alternate')?.href
  }
  const publicPage = {
    featureFlags: { statusPage: true },
    statusConfig: { enabled: true, audience: 'public' },
  }

  it('is the status feed on a public status page', () => {
    expect(alternateHref(publicPage)).toBe('/status/feed')
  })

  it('is not the status feed inside a private portal, which turns a feed reader away', () => {
    expect(
      alternateHref({ ...publicPage, portalConfig: { access: { visibility: 'private' } } })
    ).toBe('/changelog/feed')
  })
})

describe('crash fallback document', () => {
  it('renders without a theme marker, like the app document', () => {
    const html = renderToStaticMarkup(
      <MinimalDocument>
        <p>fallback</p>
      </MinimalDocument>
    )
    expect(html).toContain('<p>fallback</p>')
    expect(html).not.toContain('data-visual-theme')
  })
})

describe('branding removal', () => {
  const headOf = (context: Record<string, unknown>) =>
    JSON.stringify(
      (RootRoute.options.head as never as (args: unknown) => { meta: unknown })({
        matches: [{ routeId: '__root__', pathname: '/', context }],
      })
    )

  it("keeps Quackback's name and icon out of a page's head", () => {
    const settings = { name: 'Acme', featureFlags: {} }
    expect(headOf({ settings })).toContain('Quackback')
    const removed = headOf({ settings, brandingRemoved: true })
    expect(removed).toContain('Acme')
    expect(removed).not.toMatch(/quackback|logo\.png|feedback platform/i)
  })

  const acme = { settings: { featureFlags: {}, brandingData: { name: 'Acme', logoUrl: '/a.png' } } }
  it.each([
    ["customers see the workspace's logo on an error page", '/broken', acme, 'Acme'],
    ["the team sees Quackback's", '/admin/broken', acme, 'Quackback'],
    [
      "the team sees the workspace's once branding removal is bought",
      '/admin/broken',
      { ...acme, brandingRemoved: true },
      'Acme',
    ],
    ['no logo when the workspace could not be read', '/broken', { cloudEnabled: undefined }, null],
  ])('%s', async (_name, path, extra, logo) => {
    bootstrap('dark')
    Object.assign(doc.bootstrap as object, extra)
    const broken = createRoute({
      getParentRoute: () => RootRoute,
      path,
      component: () => <NotFoundPage />,
    })
    const router = createRouter({
      routeTree: RootRoute.addChildren([broken]),
      history: createMemoryHistory({ initialEntries: [path] }),
      context: { queryClient: {} as never },
    })
    render(<RouterProvider router={router} />, { container: document as never })
    await screen.findByText('Page not found')
    expect(document.querySelector('img')?.getAttribute('alt') ?? null).toBe(logo)
  })
})
