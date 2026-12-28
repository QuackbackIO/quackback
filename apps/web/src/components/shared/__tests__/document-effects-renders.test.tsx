// @vitest-environment happy-dom
/**
 * The root document mounts two watchers on every page: one forwards a
 * leftover `?ott=` on a portal page to the widget handoff, the other sends a
 * pageview beacon on the public surfaces. Each renders only when what it acts
 * on changes, so an admin navigation (no `?ott=`, not a public surface)
 * renders neither, while both still act where they should.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Profiler } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { OttHandler } from '../ott-handler'
import { VisitorBeacon } from '../visitor-beacon'

const sendBeacon = vi.fn(() => true)
const replace = vi.fn()

beforeEach(() => {
  vi.stubGlobal('navigator', { ...navigator, sendBeacon, doNotTrack: null })
  vi.spyOn(window, 'location', 'get').mockReturnValue({
    ...window.location,
    href: 'http://localhost/',
    replace,
  } as Location)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sendBeacon.mockClear()
  replace.mockClear()
})

const commits = { ott: 0, beacon: 0 }

function buildRouter(initial: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Profiler id="ott" onRender={() => commits.ott++}>
          <OttHandler />
        </Profiler>
        <Profiler id="beacon" onRender={() => commits.beacon++}>
          <VisitorBeacon />
        </Profiler>
        <Outlet />
      </>
    ),
  })
  const inbox = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/inbox',
    validateSearch: (search: Record<string, unknown>) => search as { i?: string },
    component: () => <p>inbox page</p>,
  })
  const roadmap = createRoute({
    getParentRoute: () => rootRoute,
    path: '/admin/roadmap',
    component: () => <p>roadmap page</p>,
  })
  const portal = createRoute({
    getParentRoute: () => rootRoute,
    id: '/_portal',
    component: () => <Outlet />,
  })
  const portalHome = createRoute({
    getParentRoute: () => portal,
    path: '/',
    validateSearch: (search: Record<string, unknown>) => search as { ott?: string; page?: string },
    component: () => <p>portal page</p>,
  })
  return createRouter({
    routeTree: rootRoute.addChildren([inbox, roadmap, portal.addChildren([portalHome])]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  })
}

async function mount(initial: string, text: string) {
  commits.ott = 0
  commits.beacon = 0
  const router = buildRouter(initial)
  render(<RouterProvider router={router} />)
  await screen.findByText(text)
  return router
}

describe('document watchers', () => {
  it('render nothing for admin navigations', async () => {
    const router = await mount('/admin/inbox', 'inbox page')
    const settled = { ...commits }

    await act(() => router.navigate({ to: '/admin/inbox', search: { i: 'one' } } as never))
    await act(() => router.navigate({ to: '/admin/roadmap' } as never))
    await screen.findByText('roadmap page')

    expect(commits).toEqual(settled)
    expect(sendBeacon).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it('still send a pageview for each public page and forward a leftover ott', async () => {
    const router = await mount('/', 'portal page')
    expect(sendBeacon).toHaveBeenCalledTimes(1)

    await act(() => router.navigate({ to: '/', search: { page: '2' } } as never))
    expect(sendBeacon).toHaveBeenCalledTimes(2)

    await act(() => router.navigate({ to: '/', search: { ott: 'tok_1' } } as never))
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0]![0]).toContain('tok_1')
  })

  it('keep no visitor id: none is stored or sent, and one from an older version is dropped', async () => {
    document.cookie = 'qb_device=old-id; Path=/'
    document.cookie = 'theme=dark; Path=/'
    await mount('/', 'portal page')

    // happy-dom still lists a cookie in the millisecond it expires.
    await vi.waitFor(() => expect(document.cookie).toBe('theme=dark'))
    const [path, body] = sendBeacon.mock.calls[0] as unknown as [string, string]
    expect(path).toBe('/api/track')
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(['referrer', 'surface', 'url'])
  })

  it('drop the old visitor id for a visitor who has opted out of tracking', async () => {
    vi.stubGlobal('navigator', { ...navigator, sendBeacon, doNotTrack: '1' })
    document.cookie = 'qb_device=old-id; Path=/'
    await mount('/', 'portal page')

    await vi.waitFor(() => expect(document.cookie).not.toContain('qb_device'))
    expect(sendBeacon).not.toHaveBeenCalled()
  })

  // The admin settings pages frame the live portal as a preview (`?preview=true`);
  // an admin looking at their own settings is not a visitor.
  it('send no pageview from the portal preview', async () => {
    const router = await mount('/?preview=true', 'portal page')

    await act(() => router.navigate({ to: '/', search: { preview: true, page: '2' } } as never))

    expect(sendBeacon).not.toHaveBeenCalled()
  })
})
