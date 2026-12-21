// @vitest-environment happy-dom
/**
 * Verifies that the "Require two-factor authentication" toggle is rendered
 * inside <SignInProvidersTab> (nested under the Password row) — not in
 * the deleted <TeamAuthMethodsSection>.
 *
 * - When password is ON  → 2FA switch is enabled.
 * - When password is OFF → 2FA switch is disabled (TOTP enrolls on top
 *   of a password; no password means no viable 2FA flow).
 *
 * Also verifies the single write-path contract: toggling a built-in method
 * calls updateAuthConfigFn exactly once and never calls updatePortalConfigFn.
 *
 * Recovery codes now live inside <IdentityProvidersSection> (the SSO card),
 * which is stubbed here, so this file no longer asserts their placement.
 */
import { renderInEnglish } from '@/test/english-intl'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SignInProvidersTab } from '../sign-in-providers-tab'
import { updateAuthConfigFn, updatePortalConfigFn } from '@/lib/server/functions/settings'
import type { AuthConfig } from '@/lib/shared/types/settings'

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  useRouteContext: () => ({ managedFieldPaths: [] }),
}))

vi.mock('@/lib/server/functions/settings', () => ({
  updateAuthConfigFn: vi.fn(),
  fetchAuthConfigFn: vi.fn(),
  updatePortalConfigFn: vi.fn(),
}))

// Heavy async sections — stub out to keep this test focused on the
// Password / 2FA area.
vi.mock('@/components/admin/settings/security/identity-providers/provider-list', () => ({
  IdentityProvidersSection: () => <div data-testid="identity-providers-section" />,
}))

vi.mock('@/components/admin/settings/auth-shared/oauth-provider-grid', () => ({
  OAuthProviderGrid: () => <div data-testid="oauth-provider-grid" />,
}))

const baseTeamAuth: AuthConfig = {
  oauth: { password: true, magicLink: false, google: false, github: false },
  openSignup: false,
}

// Two methods enabled so neither is the "last method" and both can be toggled.
const twoMethodTeamAuth: AuthConfig = {
  oauth: { password: true, magicLink: true, google: false, github: false },
  openSignup: false,
}

function renderTab(teamAuth: AuthConfig) {
  const qc = new QueryClient()
  // The tab reads the identity-providers suspense query for its method count.
  qc.setQueryData(['settings', 'identityProviders'], [])
  qc.setQueryData(['settings', 'authConfig'], teamAuth)
  return renderInEnglish(
    <QueryClientProvider client={qc}>
      <SignInProvidersTab
        credentialStatus={{ _emailConfigured: true }}
        customOidcProviderTier={false}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('2FA nested under Password in <SignInProvidersTab>', () => {
  it('renders the "Require two-factor authentication" row when password is enabled', () => {
    renderTab(baseTeamAuth)
    expect(screen.getByText(/require two-factor authentication/i)).toBeInTheDocument()
  })

  it('2FA switch is enabled when password is on', () => {
    renderTab({ ...baseTeamAuth, twoFactor: { required: false } })
    // Find the switch next to the 2FA label. The Password switch comes
    // first, then the 2FA switch directly after it in DOM order.
    const switches = screen.getAllByRole('switch')
    // Password switch is first; 2FA switch is second.
    expect(switches.length).toBeGreaterThanOrEqual(2)
    const twoFaSwitch = switches[1]
    expect(twoFaSwitch).not.toBeDisabled()
  })

  it('2FA switch is disabled when password is off', () => {
    renderTab({ ...baseTeamAuth, oauth: { password: false } })
    const switches = screen.getAllByRole('switch')
    // Password off → oauthState.password false → 2FA switch disabled.
    // Password switch: enabled (it's off but can be toggled on).
    // 2FA switch: disabled.
    const twoFaSwitch = switches[1]
    expect(twoFaSwitch).toBeDisabled()
  })

  it('2FA switch reflects twoFactor.required initial state', () => {
    renderTab({ ...baseTeamAuth, twoFactor: { required: true } })
    const switches = screen.getAllByRole('switch')
    const twoFaSwitch = switches[1]
    expect(twoFaSwitch).toHaveAttribute('aria-checked', 'true')
  })
})

describe('single write-path contract', () => {
  it('toggling password calls updateAuthConfigFn once and never calls updatePortalConfigFn', async () => {
    vi.mocked(updateAuthConfigFn).mockResolvedValueOnce({
      oauth: { password: false, magicLink: true, google: false, github: false },
      openSignup: false,
    })

    renderTab(twoMethodTeamAuth)
    const passwordSwitch = screen.getAllByRole('switch')[0]
    fireEvent.click(passwordSwitch)

    await waitFor(() => {
      expect(vi.mocked(updateAuthConfigFn)).toHaveBeenCalledOnce()
    })
    expect(vi.mocked(updatePortalConfigFn)).not.toHaveBeenCalled()
  })
})
