// @vitest-environment happy-dom
/**
 * A sign-in or portal access switch shows what the admin chose, and stays
 * disabled, while its save is on its way, whatever the admin does meanwhile:
 * look at another tab, or leave the page and come back. Once the save lands
 * the switch shows the stored value; if it fails, the switch shows the value
 * it had before.
 *
 * Rendered as the Authentication page renders it: the page reads the auth and
 * portal configs from the query cache and hands them to <AuthSettings>.
 */
import { renderInEnglish } from '@/test/english-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Suspense } from 'react'
import { settingsQueries } from '@/lib/client/queries/settings'
import {
  fetchAuthConfigFn,
  fetchPortalConfig,
  updateAuthConfigFn,
  updatePortalConfigFn,
} from '@/lib/server/functions/settings'
import { updatePortalAccessFn } from '@/lib/server/functions/portal-access'
import {
  DEFAULT_PORTAL_CONFIG,
  type AuthConfig,
  type PortalConfig,
} from '@/lib/shared/types/settings'
import type { AuthTab } from '@/lib/shared/authentication-tabs'
import { AuthSettings } from '../auth-settings'

/** What the server holds; the config reads answer from it. */
const server = vi.hoisted(() => ({
  auth: null as unknown as AuthConfig,
  portal: null as unknown as PortalConfig,
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn(async () => {}) }),
  useRouteContext: () => ({ managedFieldPaths: [] }),
}))
vi.mock('@/lib/server/functions/settings', () => ({
  updateAuthConfigFn: vi.fn(),
  updatePortalConfigFn: vi.fn(),
  fetchAuthConfigFn: vi.fn(async () => server.auth),
  fetchPortalConfig: vi.fn(async () => server.portal),
}))
vi.mock('@/lib/server/functions/portal-access', () => ({ updatePortalAccessFn: vi.fn() }))
vi.mock('@/lib/server/functions/admin', () => ({ listSegmentsFn: vi.fn(async () => []) }))
vi.mock('@/components/admin/users/use-portal-invites', () => ({
  usePortalInvites: () => ({
    invites: [],
    isLoading: false,
    pendingCount: 0,
    acceptedCount: 0,
    lastSentSummary: null,
    dialogOpen: false,
    openDialog: vi.fn(),
    onOpenChange: vi.fn(),
  }),
}))
vi.mock('@/components/admin/users/invite-people-dialog', () => ({
  InvitePeopleDialog: () => null,
  InviteSentNotice: () => null,
}))
vi.mock('@/components/admin/settings/portal-privacy-dialog', () => ({
  PortalPrivacyDialog: () => null,
}))
vi.mock('../audit-log-page', () => ({ AuditLogPage: () => <div>audit-feed</div> }))
vi.mock('@/components/admin/settings/security/identity-providers/provider-list', () => ({
  IdentityProvidersSection: () => <div />,
}))
vi.mock('@/components/admin/settings/auth-shared/oauth-provider-grid', () => ({
  OAuthProviderGrid: () => <div />,
}))

/** A save that answers when the test says so. */
function heldSave<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** The Authentication page: both configs from the query cache. */
function Page({ tab }: { tab: AuthTab }) {
  const authConfig = useSuspenseQuery(settingsQueries.authConfig()).data
  const portalConfig = useQuery(settingsQueries.portalConfig()).data
  return (
    <AuthSettings
      tab={tab}
      teamAuthConfig={authConfig}
      portalConfig={portalConfig}
      credentialStatus={{ _emailConfigured: true }}
      customOidcProviderTier={false}
      auditEntitled={false}
    />
  )
}

let qc: QueryClient

function renderPage(tab: AuthTab) {
  const ui = (t: AuthTab) => (
    <QueryClientProvider client={qc}>
      <Suspense fallback={null}>
        <Page tab={t} />
      </Suspense>
    </QueryClientProvider>
  )
  const view = renderInEnglish(ui(tab))
  return { ...view, showTab: (t: AuthTab) => view.rerender(ui(t)) }
}

const magicLink = () => screen.getByRole('switch', { name: /magic link/i })
const anonymous = () => screen.getByRole('switch', { name: 'Allow anonymous interaction' })

beforeEach(() => {
  vi.clearAllMocks()
  server.auth = { oauth: { password: true, magicLink: false }, openSignup: false }
  server.portal = {
    ...DEFAULT_PORTAL_CONFIG,
    features: { ...DEFAULT_PORTAL_CONFIG.features, allowAnonymous: false },
  }
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(settingsQueries.authConfig().queryKey, server.auth)
  qc.setQueryData(settingsQueries.portalConfig().queryKey, server.portal)
  qc.setQueryData(['settings', 'identityProviders'], [])
})
afterEach(cleanup)

describe('Sign-in switch while its save is on its way', () => {
  function holdAuthSave() {
    const save = heldSave<AuthConfig>()
    vi.mocked(updateAuthConfigFn).mockReturnValue(save.promise)
    return {
      ...save,
      land: () => {
        server.auth = { ...server.auth, oauth: { ...server.auth.oauth, magicLink: true } }
        save.resolve(server.auth)
      },
    }
  }

  it('shows the choice, disabled, after a round trip to another tab', async () => {
    holdAuthSave()
    const { showTab } = renderPage('sign-in')
    expect(magicLink().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(magicLink())

    showTab('portal-access')
    await vi.waitFor(() => expect(screen.queryByRole('switch', { name: /magic link/i })).toBeNull())
    showTab('sign-in')

    await vi.waitFor(() => expect(magicLink().getAttribute('aria-checked')).toBe('true'))
    expect(magicLink()).toHaveProperty('disabled', true)
  })

  it('shows the choice after leaving the page and coming back, and the stored value once the save lands', async () => {
    const save = holdAuthSave()
    renderPage('sign-in')
    fireEvent.click(magicLink())
    await vi.waitFor(() => expect(updateAuthConfigFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage('sign-in')
    await vi.waitFor(() => expect(magicLink().getAttribute('aria-checked')).toBe('true'))
    expect(magicLink()).toHaveProperty('disabled', true)

    save.land()
    await vi.waitFor(() => expect(magicLink()).toHaveProperty('disabled', false))
    expect(magicLink().getAttribute('aria-checked')).toBe('true')
  })

  it('shows the value from before on a copy mounted mid-save when the save fails', async () => {
    const save = holdAuthSave()
    renderPage('sign-in')
    fireEvent.click(magicLink())
    await vi.waitFor(() => expect(updateAuthConfigFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage('sign-in')
    await vi.waitFor(() => expect(magicLink().getAttribute('aria-checked')).toBe('true'))
    save.reject(new Error('Keep at least one sign-in method enabled.'))

    await vi.waitFor(() => expect(magicLink()).toHaveProperty('disabled', false))
    expect(magicLink().getAttribute('aria-checked')).toBe('false')
  })
})

describe('Portal access switch while its save is on its way', () => {
  function holdPortalSave() {
    const save = heldSave<PortalConfig>()
    vi.mocked(updatePortalConfigFn).mockReturnValue(save.promise as never)
    return {
      ...save,
      land: () => {
        server.portal = {
          ...server.portal,
          features: { ...server.portal.features, allowAnonymous: true },
        }
        save.resolve(server.portal)
      },
    }
  }

  it('shows the choice, disabled, after a round trip to another tab', async () => {
    holdPortalSave()
    const { showTab } = renderPage('portal-access')
    expect(anonymous().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(anonymous())

    showTab('sign-in')
    await vi.waitFor(() =>
      expect(screen.queryByRole('switch', { name: 'Allow anonymous interaction' })).toBeNull()
    )
    showTab('portal-access')

    await vi.waitFor(() => expect(anonymous().getAttribute('aria-checked')).toBe('true'))
    expect(anonymous()).toHaveProperty('disabled', true)
  })

  it('shows the choice after leaving the page and coming back, and the stored value once the save lands', async () => {
    const save = holdPortalSave()
    renderPage('portal-access')
    fireEvent.click(anonymous())
    await vi.waitFor(() => expect(updatePortalConfigFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage('portal-access')
    await vi.waitFor(() => expect(anonymous().getAttribute('aria-checked')).toBe('true'))
    expect(anonymous()).toHaveProperty('disabled', true)

    save.land()
    await vi.waitFor(() => expect(anonymous()).toHaveProperty('disabled', false))
    expect(anonymous().getAttribute('aria-checked')).toBe('true')
  })

  it('shows the value from before on a copy mounted mid-save when the save fails', async () => {
    const save = holdPortalSave()
    renderPage('portal-access')
    fireEvent.click(anonymous())
    await vi.waitFor(() => expect(updatePortalConfigFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage('portal-access')
    await vi.waitFor(() => expect(anonymous().getAttribute('aria-checked')).toBe('true'))
    save.reject(new Error('boom'))

    await vi.waitFor(() => expect(anonymous()).toHaveProperty('disabled', false))
    expect(anonymous().getAttribute('aria-checked')).toBe('false')
  })
})

describe('Portal access widget sign-in while its save is on its way', () => {
  const widgetSignIn = () => screen.getByRole('switch', { name: 'Widget sign-in' })

  it('shows the value from before on a copy mounted mid-save when the save fails', async () => {
    server.portal = {
      ...server.portal,
      access: {
        visibility: 'private',
        widgetSignIn: false,
        allowedDomains: [],
        allowedSegmentIds: [],
      },
    }
    qc.setQueryData(settingsQueries.portalConfig().queryKey, server.portal)
    let fail!: (error: Error) => void
    vi.mocked(updatePortalAccessFn).mockReturnValue(
      new Promise((_resolve, reject) => (fail = reject)) as never
    )
    renderPage('portal-access')
    expect(widgetSignIn().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(widgetSignIn())
    await vi.waitFor(() => expect(updatePortalAccessFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage('portal-access')
    await vi.waitFor(() => expect(widgetSignIn().getAttribute('aria-checked')).toBe('true'))
    expect(widgetSignIn()).toHaveProperty('disabled', true)
    fail(new Error('boom'))

    await vi.waitFor(() => expect(widgetSignIn()).toHaveProperty('disabled', false))
    expect(widgetSignIn().getAttribute('aria-checked')).toBe('false')
  })
})

describe('Require two-factor while its save is on its way', () => {
  const twoFactor = () => screen.getByRole('switch', { name: /require two-factor authentication/i })

  it('shows the choice, disabled, before the save lands', async () => {
    const save = heldSave<AuthConfig>()
    vi.mocked(updateAuthConfigFn).mockReturnValue(save.promise)
    renderPage('sign-in')
    expect(twoFactor().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(twoFactor())

    await vi.waitFor(() => expect(twoFactor().getAttribute('aria-checked')).toBe('true'))
    expect(twoFactor()).toHaveProperty('disabled', true)
    expect(fetchAuthConfigFn).not.toHaveBeenCalled()

    server.auth = { ...server.auth, twoFactor: { required: true } }
    save.resolve(server.auth)
    await vi.waitFor(() => expect(twoFactor()).toHaveProperty('disabled', false))
    expect(twoFactor().getAttribute('aria-checked')).toBe('true')
  })
})

describe('A failed save puts the old value back before the config is read again', () => {
  it('on the Sign-in tab', async () => {
    const save = heldSave<AuthConfig>()
    vi.mocked(updateAuthConfigFn).mockReturnValue(save.promise)
    const read = heldSave<AuthConfig>()
    vi.mocked(fetchAuthConfigFn).mockReturnValueOnce(read.promise)
    renderPage('sign-in')
    fireEvent.click(magicLink())
    await vi.waitFor(() => expect(magicLink().getAttribute('aria-checked')).toBe('true'))

    save.reject(new Error('Keep at least one sign-in method enabled.'))
    await vi.waitFor(() => expect(fetchAuthConfigFn).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(magicLink().getAttribute('aria-checked')).toBe('false'))

    read.resolve(server.auth)
    await vi.waitFor(() => expect(magicLink()).toHaveProperty('disabled', false))
    expect(magicLink().getAttribute('aria-checked')).toBe('false')
  })

  it('on the Portal access tab', async () => {
    const save = heldSave<PortalConfig>()
    vi.mocked(updatePortalConfigFn).mockReturnValue(save.promise as never)
    const read = heldSave<PortalConfig>()
    vi.mocked(fetchPortalConfig).mockReturnValueOnce(read.promise as never)
    renderPage('portal-access')
    fireEvent.click(anonymous())
    await vi.waitFor(() => expect(anonymous().getAttribute('aria-checked')).toBe('true'))

    save.reject(new Error('boom'))
    await vi.waitFor(() => expect(fetchPortalConfig).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(anonymous().getAttribute('aria-checked')).toBe('false'))

    read.resolve(server.portal)
    await vi.waitFor(() => expect(anonymous()).toHaveProperty('disabled', false))
    expect(anonymous().getAttribute('aria-checked')).toBe('false')
  })
  it('on the Portal access widget sign-in switch', async () => {
    const widgetSignIn = () => screen.getByRole('switch', { name: 'Widget sign-in' })
    server.portal = {
      ...server.portal,
      access: {
        visibility: 'private',
        widgetSignIn: false,
        allowedDomains: [],
        allowedSegmentIds: [],
      },
    }
    qc.setQueryData(settingsQueries.portalConfig().queryKey, server.portal)
    const save = heldSave<unknown>()
    vi.mocked(updatePortalAccessFn).mockReturnValue(save.promise as never)
    const read = heldSave<PortalConfig>()
    vi.mocked(fetchPortalConfig).mockReturnValueOnce(read.promise as never)
    renderPage('portal-access')
    fireEvent.click(widgetSignIn())
    await vi.waitFor(() => expect(widgetSignIn().getAttribute('aria-checked')).toBe('true'))

    save.reject(new Error('boom'))
    await vi.waitFor(() => expect(fetchPortalConfig).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(widgetSignIn().getAttribute('aria-checked')).toBe('false'))

    read.resolve(server.portal)
    await vi.waitFor(() => expect(widgetSignIn()).toHaveProperty('disabled', false))
    expect(widgetSignIn().getAttribute('aria-checked')).toBe('false')
  })
})

describe('Two saves at once read the config again only when the last one settles', () => {
  it('on the Portal access tab, and the other switch keeps its choice meanwhile', async () => {
    const signup = () => screen.getByRole('switch', { name: 'Let visitors create an account' })
    const anonSave = heldSave<PortalConfig>()
    const signupSave = heldSave<PortalConfig>()
    vi.mocked(updatePortalConfigFn)
      .mockReturnValueOnce(anonSave.promise as never)
      .mockReturnValueOnce(signupSave.promise as never)
    renderPage('portal-access')
    expect(signup().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(anonymous())
    fireEvent.click(signup())
    await vi.waitFor(() => expect(updatePortalConfigFn).toHaveBeenCalledTimes(2))

    server.portal = {
      ...server.portal,
      features: { ...server.portal.features, allowAnonymous: true },
    }
    anonSave.resolve(server.portal)
    await vi.waitFor(() => expect(anonymous()).toHaveProperty('disabled', false))
    expect(fetchPortalConfig).not.toHaveBeenCalled()
    expect(signup().getAttribute('aria-checked')).toBe('true')
    expect(signup()).toHaveProperty('disabled', true)

    server.portal = { ...server.portal, openSignup: true }
    signupSave.resolve(server.portal)
    await vi.waitFor(() => expect(signup()).toHaveProperty('disabled', false))
    expect(fetchPortalConfig).toHaveBeenCalledTimes(1)
    expect(signup().getAttribute('aria-checked')).toBe('true')
    expect(anonymous().getAttribute('aria-checked')).toBe('true')
  })

  it('on the Sign-in tab, when two switches are clicked in the same moment', async () => {
    const twoFactor = () =>
      screen.getByRole('switch', { name: /require two-factor authentication/i })
    const first = heldSave<AuthConfig>()
    const second = heldSave<AuthConfig>()
    vi.mocked(updateAuthConfigFn)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    renderPage('sign-in')
    // Both clicks land before React renders the switches disabled.
    act(() => {
      magicLink().click()
      twoFactor().click()
    })
    await vi.waitFor(() => expect(updateAuthConfigFn).toHaveBeenCalledTimes(2))

    server.auth = { ...server.auth, oauth: { ...server.auth.oauth, magicLink: true } }
    first.resolve(server.auth)
    await vi.waitFor(() => expect(qc.isMutating()).toBe(1))
    expect(fetchAuthConfigFn).not.toHaveBeenCalled()

    server.auth = { ...server.auth, twoFactor: { required: true } }
    second.resolve(server.auth)
    await vi.waitFor(() => expect(magicLink()).toHaveProperty('disabled', false))
    expect(fetchAuthConfigFn).toHaveBeenCalledTimes(1)
    expect(magicLink().getAttribute('aria-checked')).toBe('true')
    expect(twoFactor().getAttribute('aria-checked')).toBe('true')
  })
})
