// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import { describe, it, expect, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { generateId } from '@quackback/ids'
import { OutcomePreviewRail } from '../outcome-preview-rail'
import type { SsoTestCapture } from '@/lib/shared/sso-test-capture'
import type { IdentityProviderClaimMapping } from '@/lib/shared/oidc-claim-mapping'

vi.mock('../../sso/use-sso-test-sign-in', () => ({
  useSsoTestSignIn: () => ({ open: vi.fn(), lastSuccess: null, lastCapture: null }),
}))

vi.mock('../../sso/test-sign-in-button', () => ({
  TestSignInButton: ({ children }: { children?: React.ReactNode }) => (
    <button type="button">{children ?? 'Test sign-in'}</button>
  ),
}))

vi.mock('@/lib/client/hooks/use-user-attributes-queries', () => ({
  useUserAttributes: () => ({
    data: [{ key: 'department', type: 'string', label: 'Department' }],
  }),
}))

// happy-dom never loads images and reports every one as already failed;
// keep them loading so a test drives failure with an error event.
Object.defineProperty(HTMLImageElement.prototype, 'complete', {
  configurable: true,
  get: () => false,
})

const REG = 'oidc_x'
const defs = [{ key: 'department', type: 'string' as const, label: 'Department' }]
const policy = {
  autoCreateUsers: true,
  autoProvisionRole: null as 'user' | 'member' | 'admin' | null,
  registrationId: REG,
}

function v2(over: Partial<SsoTestCapture> = {}): SsoTestCapture {
  return {
    version: 2,
    registrationId: REG,
    capturedAt: '2026-09-01T00:00:00.000Z',
    detailsChangedAtAtStart: null,
    outcome: 'success',
    identity: {
      id: 'person-123',
      email: 'jane@example.test',
      name: 'Jane',
      sources: { id: 'idToken' },
    },
    claims: {
      sub: 'person-123',
      email: 'Jane@Example.TEST',
      name: 'Jane',
      groups: ['engineering'],
    },
    replay: {
      sources: [
        {
          source: 'idToken',
          claims: {
            sub: 'person-123',
            email: 'Jane@Example.TEST',
            name: 'Jane',
            groups: ['engineering'],
            iss: 'https://idp.example',
          },
        },
        { source: 'userinfo', claims: { sub: 'person-123', department: 'Engineering' } },
      ],
    },
    ...over,
  }
}

function renderRail(over: {
  capture?: SsoTestCapture | null
  draft?: IdentityProviderClaimMapping | null
  dirty?: boolean
  autoCreateUsers?: boolean
  autoProvisionRole?: 'user' | 'member' | 'admin' | null
  detailsChangedAt?: string | null
  verifiedDomains?: string[]
  roles?: Array<{ id: string; name: string }>
  adminTierRoleIds?: ReadonlySet<string>
}) {
  return renderInEnglish(
    <OutcomePreviewRail
      capture={over.capture === undefined ? v2() : over.capture}
      draft={over.draft ?? null}
      definitions={defs}
      providerPolicy={{
        ...policy,
        autoCreateUsers: over.autoCreateUsers ?? true,
        autoProvisionRole: over.autoProvisionRole ?? null,
        detailsChangedAt: over.detailsChangedAt,
      }}
      verifiedDomains={over.verifiedDomains}
      roles={over.roles}
      adminTierRoleIds={over.adminTierRoleIds}
      dirty={over.dirty ?? false}
      registrationId={REG}
      canTest
    />
  )
}

describe('OutcomePreviewRail', () => {
  it('preview uses production binder for unsaved draft', () => {
    renderRail({
      dirty: true,
      draft: { profile: { claims: { email: 'upn' } } },
      capture: v2({
        replay: {
          sources: [
            {
              source: 'idToken',
              claims: {
                sub: 'person-123',
                upn: 'Jane@Idp.Example',
                email: 'other@x.test',
                name: 'Jane',
              },
            },
            { source: 'userinfo', claims: { sub: 'person-123' } },
          ],
        },
      }),
    })
    expect(screen.getByText('Preview of unsaved changes')).toBeInTheDocument()
    expect(screen.getByText('jane@idp.example')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save and test' })).toBeInTheDocument()
  })

  it('wrong provider capture is ignored', () => {
    renderRail({ capture: v2({ registrationId: 'oidc_other' }) })
    expect(screen.getByText(/Run a test sign-in to inspect this IdP's claims/)).toBeInTheDocument()
  })

  it('legacy capture asks for retest', () => {
    renderRail({
      capture: {
        registrationId: REG,
        capturedAt: '2026-09-01T00:00:00.000Z',
        identity: { id: 'person-123', email: 'jane@example.test', sources: { id: 'idToken' } },
        claims: { sub: 'person-123' },
      },
    })
    expect(screen.getByText(/preview mappings accurately/i)).toBeInTheDocument()
    expect(screen.queryByText('Identifier')).not.toBeInTheDocument()
  })

  it('source change never invents provenance', () => {
    renderRail({
      draft: { profile: { sources: ['idToken', 'userinfo', 'accessTokenJwt'] } },
    })
    expect(screen.getByText(/Access token JWT was not captured/i)).toBeInTheDocument()
    expect(screen.queryByText('Identifier')).not.toBeInTheDocument()
  })

  it('role preview warns about off-domain admin rules even if test matches member', () => {
    renderRail({
      draft: {
        role: {
          claimPath: 'groups',
          rules: [
            { whenContains: 'platform-admins', role: 'admin' },
            { whenContains: 'engineering', role: 'member' },
          ],
        },
      },
    })
    // Only the outcome is shown; the Roles card holds the full list.
    expect(screen.getByText('Member (rule 2)')).toBeInTheDocument()
    expect(screen.queryByText('platform-admins')).not.toBeInTheDocument()
    expect(screen.getByText(/even outside this provider's verified domains/)).toBeInTheDocument()
    expect(screen.getByText(/does not limit this admin rule/)).toBeInTheDocument()
  })

  it('auto-create off suppresses role application but not User preview', () => {
    renderRail({
      autoCreateUsers: false,
      draft: {
        role: { claimPath: 'groups', rules: [{ whenContains: 'engineering', role: 'member' }] },
        attributes: { map: [{ claimPath: 'department', attributeKey: 'department' }] },
      },
    })
    expect(screen.getByText(/Roles are not applied/)).toBeInTheDocument()
    expect(screen.getByText(/Engineering/)).toBeInTheDocument()
  })

  it('placeholder preview never generates an address', () => {
    renderRail({
      draft: { profile: { allowMissingEmail: true } },
      capture: v2({
        replay: {
          sources: [
            { source: 'idToken', claims: { sub: 'person-123', name: 'Jane' } },
            { source: 'userinfo', claims: { sub: 'person-123' } },
          ],
        },
      }),
    })
    expect(screen.getByText('A placeholder address will be used.')).toBeInTheDocument()
    expect(screen.queryByText(/sso-/)).not.toBeInTheDocument()
  })

  it('metadata preview cannot claim existing values were kept', () => {
    renderRail({
      draft: {
        attributes: { map: [{ claimPath: 'department', attributeKey: 'department' }] },
      },
    })
    expect(screen.queryByText(/kept existing/i)).not.toBeInTheDocument()
    expect(screen.getByText(/Assumes the user has no attributes yet/)).toBeInTheDocument()
  })

  it('shows the avatar the draft resolves, and only when one does', () => {
    const none = renderRail({})
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText('Avatar')).not.toBeInTheDocument()
    none.unmount()
    const { container } = renderRail({
      draft: { profile: { claims: { image: 'photo_url' } } },
      capture: v2({
        replay: {
          sources: [
            {
              source: 'idToken',
              claims: {
                sub: 'person-123',
                email: 'jane@example.test',
                name: 'Jane',
                photo_url: 'https://cdn.example.com/photos/123',
              },
            },
            { source: 'userinfo', claims: { sub: 'person-123' } },
          ],
        },
      }),
    })
    expect(container.querySelector('dl img')).toHaveAttribute(
      'src',
      'https://cdn.example.com/photos/123'
    )
    expect(screen.getAllByText('https://cdn.example.com/photos/123').length).toBeGreaterThan(0)
    // Troubleshooting names the claim the avatar came from.
    expect(screen.getAllByText('Avatar')).toHaveLength(2)
    expect(screen.getByText('photo_url')).toBeInTheDocument()
  })

  it('names a matched custom role, or says a missing one changes nothing', () => {
    const roleId = generateId('role')
    const draft = {
      role: {
        claimPath: 'groups',
        rules: [{ whenContains: 'engineering', role: 'member' as const, roleId }],
      },
    }
    const { unmount } = renderRail({ draft, roles: [{ id: roleId, name: 'Support' }] })
    expect(screen.getByText('Support (rule 1)')).toBeInTheDocument()
    unmount()
    renderRail({ draft, roles: [] })
    const line = screen.getByText('No change (rule 1 names a role that no longer exists)')
    expect(line.className).toMatch(/text-warning/)
  })

  it('warns about an admin-level custom role rule like an Admin rule', () => {
    const roleId = generateId('role')
    const draft = {
      role: {
        claimPath: 'groups',
        rules: [{ whenContains: 'ops', role: 'member' as const, roleId }],
      },
    }
    const { unmount } = renderRail({ draft, adminTierRoleIds: new Set([roleId]) })
    expect(screen.getByText(/even outside this provider's verified domains/)).toBeInTheDocument()
    unmount()
    renderRail({ draft, adminTierRoleIds: new Set() })
    expect(screen.queryByText(/even outside this provider's verified domains/)).toBeNull()
  })

  it('names the matching rule as "Admin (rule 1)"', () => {
    renderRail({
      draft: {
        role: { claimPath: 'groups', rules: [{ whenContains: 'Engineering', role: 'admin' }] },
      },
    })
    expect(screen.getByText('Admin (rule 1)')).toBeInTheDocument()
  })

  it('gives an unmatched person at a verified domain the default, Member when never saved', () => {
    renderRail({
      draft: { role: { claimPath: 'groups', rules: [{ whenContains: 'sales', role: 'admin' }] } },
      verifiedDomains: ['example.test'],
    })
    expect(screen.getByText('Member (verified domain)')).toBeInTheDocument()
  })

  it('uses the saved default role at a verified domain', () => {
    renderRail({ autoProvisionRole: 'user', verifiedDomains: ['example.test'] })
    expect(screen.getByText('Portal user (verified domain)')).toBeInTheDocument()
  })

  it('leaves an unmatched person outside the verified domains a portal user', () => {
    renderRail({ verifiedDomains: ['acme.com'] })
    expect(screen.getByText('Portal user')).toBeInTheDocument()
    expect(screen.queryByText(/Member/)).not.toBeInTheDocument()
  })
})
