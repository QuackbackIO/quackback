// @vitest-environment happy-dom
import { describe, expect, it, afterEach, vi } from 'vitest'
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from '@tanstack/react-router'
import { ENTITLEMENTS } from '@/lib/server/domains/settings'
import { PLAN_FEATURE_NAMES } from '../plan-refusal-copy'
import pl from '@/locales/pl.json'
import { loadPortalMessages, withoutPageScopedMessages } from '@/lib/shared/i18n'
import { DocumentLocaleContext } from '../document-locale-context'

import {
  DefaultErrorPage,
  NotFoundPage,
  isAuthorizationError,
  isEntitlementError,
} from '../error-page'

describe('isAuthorizationError', () => {
  it('flags the role-gate failures thrown by requireAuth', () => {
    expect(isAuthorizationError(new Error('Access denied: Requires [admin], got member'))).toBe(
      true
    )
    expect(isAuthorizationError(new Error('Access denied: Not a team member'))).toBe(true)
  })

  it('ignores unrelated runtime errors', () => {
    expect(isAuthorizationError(new Error('Network request failed'))).toBe(false)
    expect(isAuthorizationError(new Error('undefined is not a function'))).toBe(false)
  })

  it('preserves the message of object-shaped boundary errors', () => {
    // Serialized server payloads are not `instanceof Error` but still carry
    // the classification signal in `.message`.
    expect(isAuthorizationError({ message: 'Access denied: Requires [admin], got member' })).toBe(
      true
    )
    expect(isAuthorizationError({ message: 'boom' })).toBe(false)
    expect(isAuthorizationError(null)).toBe(false)
    expect(isAuthorizationError(undefined)).toBe(false)
  })
})

describe('isEntitlementError', () => {
  it('flags a named plan refusal', () => {
    expect(
      isEntitlementError(
        new Error(
          'The audit log is an Enterprise feature. Your workspace is on Business. Upgrade to Enterprise to enable it.'
        )
      )
    ).toBe(true)
    expect(
      isEntitlementError(
        new Error('Workflows are not included in your plan. Contact us to enable it.')
      )
    ).toBe(true)
  })

  it('ignores unrelated runtime errors', () => {
    expect(isEntitlementError(new Error('boom'))).toBe(false)
    expect(isEntitlementError(new Error('Access denied: Requires [admin], got member'))).toBe(false)
  })
})

describe('the paused-seat page', () => {
  afterEach(cleanup)

  it('shows the paused seat, with a way to sign out, for the paused-seat denial', async () => {
    render(<DefaultErrorPage error={{ message: 'Your admin access is paused.' }} />)
    // The page loads lazily, off the entry chunk.
    expect(await screen.findByRole('heading', { name: 'Your admin access is paused' })).toBeTruthy()
    expect(
      screen.getByText(
        "This workspace's plan includes fewer team members than it has. Someone who manages billing can give you access again or upgrade."
      )
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
  })

  it('keeps the plain access page for every other denial', () => {
    render(<DefaultErrorPage error={new Error('Access denied: Not a team member')} />)
    expect(screen.queryByText('Your admin access is paused')).toBeNull()
    expect(screen.getByText("You don't have access")).toBeTruthy()
  })
})

describe('DefaultErrorPage', () => {
  afterEach(() => cleanup())

  it.each([
    'Failed to fetch dynamically imported module: /assets/user-detail-abc.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/analytics.css',
  ])('offers explicit reload for a missing asset and keeps its path off screen (%s)', (message) => {
    const reset = vi.fn()
    render(<DefaultErrorPage error={new TypeError(message)} reset={reset} />)
    expect(screen.queryByText(/assets\//)).toBeNull()
    expect(screen.getByText('Reload to keep working.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled()
    expect(screen.getAllByRole('button')[0]).toHaveAccessibleName('Reload')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reset).toHaveBeenCalledOnce()
  })

  it('loads the failed route again before resetting its boundary', async () => {
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/home.js')
    // The router has already tried its one automatic page reload.
    const key = `tanstack_router_reload:${error.message}`
    window.sessionStorage.setItem(key, '1')
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    try {
      const root = createRootRoute()
      const load = vi.fn(async () => ({ default: () => <p>Recovered Home</p> }))
      load.mockRejectedValueOnce(error)
      const home = createRoute({
        getParentRoute: () => root,
        path: '/admin',
        component: lazyRouteComponent(load),
      })
      const router = createRouter({
        routeTree: root.addChildren([home]),
        history: createMemoryHistory({ initialEntries: ['/admin'] }),
        defaultErrorComponent: DefaultErrorPage,
      })
      render(<RouterProvider router={router} />)
      const retry = await screen.findByRole('button', { name: 'Try again' })
      expect(load).toHaveBeenCalledTimes(1)
      fireEvent.click(retry)
      expect(await screen.findByText('Recovered Home')).toBeInTheDocument()
      expect(load).toHaveBeenCalledTimes(2)
      expect(reload).not.toHaveBeenCalled()
    } finally {
      reload.mockRestore()
      window.sessionStorage.removeItem(key)
    }
  })

  it('runs the failed loader again and keeps fresh parent data', async () => {
    const parent = vi.fn(async () => 'workspace')
    const root = createRootRoute({ loader: parent, staleTime: Infinity })
    const load = vi.fn(async () => 'Updated overview')
    load.mockRejectedValueOnce(new Error('Temporarily unavailable'))
    const home = createRoute({
      getParentRoute: () => root,
      path: '/admin',
      loader: load,
      component: () => <p>Updated overview</p>,
    })
    const router = createRouter({
      routeTree: root.addChildren([home]),
      history: createMemoryHistory({ initialEntries: ['/admin'] }),
      defaultErrorComponent: DefaultErrorPage,
    })
    render(<RouterProvider router={router} />)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(load).toHaveBeenCalledTimes(1)
    fireEvent.click(retry)
    expect(await screen.findByText('Updated overview')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(2)
    expect(parent).toHaveBeenCalledTimes(1)
  })

  it('resets a render error without rerunning a successful loader', async () => {
    const root = createRootRoute()
    const load = vi.fn(async () => 'loaded')
    let failed = true
    const home = createRoute({
      getParentRoute: () => root,
      path: '/admin',
      loader: load,
      component: () => {
        if (failed) throw new Error('Could not render')
        return <p>Rendered overview</p>
      },
    })
    const router = createRouter({
      routeTree: root.addChildren([home]),
      history: createMemoryHistory({ initialEntries: ['/admin'] }),
      defaultErrorComponent: DefaultErrorPage,
    })
    render(<RouterProvider router={router} />)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    failed = false
    fireEvent.click(retry)
    expect(await screen.findByText('Rendered overview')).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reloads once without resetting the same stale route', () => {
    const reset = vi.fn()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    try {
      render(
        <DefaultErrorPage
          error={new TypeError('Importing a module script failed.')}
          reset={reset}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
      expect(reload).toHaveBeenCalledOnce()
      expect(reset).not.toHaveBeenCalled()
    } finally {
      reload.mockRestore()
    }
  })

  it('translates Reload with the portal catalog and the page-specific strings', async () => {
    const seed = await loadPortalMessages('pl')
    render(
      <DocumentLocaleContext.Provider value="pl">
        <IntlProvider locale="pl" defaultLocale="en" messages={seed} onError={() => {}}>
          <DefaultErrorPage error={new TypeError('Importing a module script failed.')} />
        </IntlProvider>
      </DocumentLocaleContext.Provider>
    )
    expect(
      await screen.findByRole('button', { name: pl['common.errorPage.reload'] }, { timeout: 5000 })
    ).toBeEnabled()
    expect(screen.getByText(pl['common.errorPage.reloadDescription'])).toBeInTheDocument()
  })

  it('retries an ordinary error in place without offering a reload', () => {
    const reset = vi.fn()
    render(<DefaultErrorPage error={new TypeError('Failed to fetch')} reset={reset} />)
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reset).toHaveBeenCalledOnce()
  })

  it('shows a friendly permission notice for authorization errors', () => {
    render(<DefaultErrorPage error={new Error('Access denied: Requires [admin], got member')} />)

    expect(screen.getByText(/don't have access/i)).toBeInTheDocument()
    // The raw role-gate jargon must never reach the user.
    expect(screen.queryByText(/Requires \[admin\]/)).toBeNull()
    expect(screen.queryByText(/Technical details/i)).toBeNull()
    expect(screen.queryByText(/Something went wrong/i)).toBeNull()
  })

  it('keeps the generic error treatment for everything else', () => {
    render(<DefaultErrorPage error={new Error('boom')} />)

    expect(screen.getByText(/Something went wrong/i)).toBeInTheDocument()
    expect(screen.getByText(/Technical details/i)).toBeInTheDocument()
  })

  it('shows a reference code in place of the detail when the server hid the failure', () => {
    render(
      <DefaultErrorPage
        error={{
          message: 'Something went wrong on our side. Try again in a moment. (Ref D264-C488)',
        }}
      />
    )

    expect(screen.getByText('D264-C488')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy reference' })).toBeInTheDocument()
    expect(screen.queryByText(/Technical details/i)).toBeNull()
  })

  it('never prints the raw message in a production build', () => {
    vi.stubEnv('PROD', true)
    try {
      render(<DefaultErrorPage error={new Error('connect ECONNREFUSED 10.0.4.17:5432')} />)

      expect(screen.getByText(/Something went wrong/i)).toBeInTheDocument()
      expect(screen.queryByText(/Technical details/i)).toBeNull()
      expect(screen.queryByText(/ECONNREFUSED/)).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('renders the message of an object-shaped boundary error', () => {
    render(<DefaultErrorPage error={{ message: 'custom exploded' }} />)

    expect(screen.getByText(/Something went wrong/i)).toBeInTheDocument()
    expect(screen.getByText(/custom exploded/)).toBeInTheDocument()
  })

  it('does not treat a plan refusal as an unexpected crash', async () => {
    render(
      <DefaultErrorPage
        error={
          new Error(
            'The audit log is an Enterprise feature. Your workspace is on Business. Upgrade to Enterprise to enable it.'
          )
        }
      />
    )

    expect(
      await screen.findByRole('heading', {
        name: 'The audit log is available from the Enterprise plan',
      })
    ).toBeInTheDocument()
    expect(screen.queryByText(/Something went wrong/i)).toBeNull()
    expect(screen.queryByText(/Technical details/i)).toBeNull()
    expect(screen.getByText('Upgrade to Enterprise to enable it.')).toBeInTheDocument()
  })

  it('keeps the generic plan headline when the refusal names no plan', async () => {
    render(
      <DefaultErrorPage
        error={new Error('Workflows are not included in your plan. Contact us to enable it.')}
      />
    )

    expect(
      await screen.findByRole('heading', { name: 'Workflows are not included in your plan' })
    ).toBeInTheDocument()
    expect(screen.getByText('Contact us to add them to your plan.')).toBeInTheDocument()
  })

  it('keeps the generic plan headline for a feature it cannot name', async () => {
    render(
      <DefaultErrorPage
        error={new Error('Custom CSS is not included in your plan. Contact us to enable it.')}
      />
    )

    expect(
      await screen.findByRole('heading', { name: 'This is a plan feature' })
    ).toBeInTheDocument()
  })
})

describe('error pages in the reader’s language', () => {
  afterEach(cleanup)

  it('words a plan refusal in the page language, not the server sentence', async () => {
    render(
      <IntlProvider locale="pl" defaultLocale="en" messages={pl}>
        <DefaultErrorPage
          error={
            new Error(
              'The audit log is an Enterprise feature. Your workspace is on Business. Upgrade to Enterprise to enable it.'
            )
          }
        />
      </IntlProvider>
    )
    expect(
      await screen.findByRole('heading', {
        name: 'Dziennik audytu wchodzi w zakres planu Enterprise',
      })
    ).toBeTruthy()
    expect(screen.getByText('Przejdź na Enterprise, aby włączyć tę funkcję.')).toBeTruthy()
    expect(screen.queryByText(/Enterprise feature/)).toBeNull()
  })

  it('words the not-found page in the page language', () => {
    render(
      <IntlProvider locale="pl" defaultLocale="en" messages={pl}>
        <NotFoundPage />
      </IntlProvider>
    )
    expect(screen.getByText(pl['common.errorPage.notFound.title'])).toBeTruthy()
    expect(screen.getByText(pl['common.errorPage.goHome'])).toBeTruthy()
  })

  it('words the generic error page in the page language', () => {
    render(
      <IntlProvider locale="pl" defaultLocale="en" messages={pl}>
        <DefaultErrorPage error={new Error('boom')} reset={() => {}} />
      </IntlProvider>
    )
    expect(screen.getByText(pl['common.errorPage.error.title'])).toBeTruthy()
    expect(screen.getByText(pl['common.errorPage.tryAgain'])).toBeTruthy()
    expect(screen.getByText(pl['common.errorPage.technicalDetails'])).toBeTruthy()
  })

  // Admin's IntlProvider follows the browser, but most admin pages stay English.
  it('stays English inside an English document whatever the IntlProvider says', () => {
    render(
      <DocumentLocaleContext.Provider value="en">
        <IntlProvider locale="pl" defaultLocale="en" messages={pl}>
          <NotFoundPage />
        </IntlProvider>
      </DocumentLocaleContext.Provider>
    )
    expect(screen.getByText('Page not found')).toBeTruthy()
  })

  // Pages seed their catalog without the error page strings, which load as it shows.
  it('loads its strings when the page catalog leaves them out', async () => {
    await act(async () => {
      render(
        <DocumentLocaleContext.Provider value="pl">
          <IntlProvider
            locale="pl"
            defaultLocale="en"
            messages={withoutPageScopedMessages(pl)}
            onError={() => {}}
          >
            <NotFoundPage />
          </IntlProvider>
        </DocumentLocaleContext.Provider>
      )
    })
    expect(
      await screen.findByText(pl['common.errorPage.notFound.title'], {}, { timeout: 5000 })
    ).toBeTruthy()
  })

  // The router's default not-found page can render above every IntlProvider.
  it('falls back to English when no IntlProvider is mounted', () => {
    render(<NotFoundPage />)
    expect(screen.getByText('Page not found')).toBeTruthy()
  })
})

describe('plan feature names on the refusal page', () => {
  it('names every plan feature the catalogue has, with its verb form', () => {
    const catalogue = Object.fromEntries(
      Object.values(ENTITLEMENTS).map((definition) => [definition.friendly, definition.plural])
    )
    const page = Object.fromEntries(
      Object.entries(PLAN_FEATURE_NAMES).map(([english, entry]) => [english, entry.plural])
    )
    expect(page).toEqual(catalogue)
    for (const [english, entry] of Object.entries(PLAN_FEATURE_NAMES)) {
      expect(entry.name.defaultMessage).toBe(english)
    }
  })
})
