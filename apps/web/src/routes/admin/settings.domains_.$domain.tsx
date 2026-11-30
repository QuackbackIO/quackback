import { useIntl } from 'react-intl'
import { createFileRoute, Navigate, useNavigate, useRouter } from '@tanstack/react-router'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { domainUseLinks } from '@/lib/shared/domains-permissions'
import { visibleDomainUses } from '@/lib/shared/domain-uses'
import { portalSectionsEnabled } from '@/lib/shared/section-domains'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { DomainView } from '@/components/admin/settings/domain-view'
import { domainRows } from '@/components/admin/settings/domains-overview'
import { listedSections } from '@/components/admin/settings/section-domains-card'

// The trailing underscore on "domains_" escapes nesting under the Domains
// list, which has no Outlet. The URL is still /admin/settings/domains/:domain.
export const Route = createFileRoute('/admin/settings/domains_/$domain')({
  head: adminPageHead('Domain settings'),
  loader: async ({ context, params }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/domains/$domain')
    const { loadDomainPage } = await import('@/lib/client/domain-page-loader')
    const [page, areaMessages] = await Promise.all([
      loadDomainPage(context, params.domain),
      seedAdminAreas(context.personLocale, 'adminWorkspaceSettings', 'adminDomainSettings'),
    ])
    return { ...page, ...areaMessages }
  },
  component: DomainPage,
})

const DOMAIN_ROUTES = new Set<string>([Route.id, '/admin/settings/domains'])

function DomainPage() {
  const intl = useIntl()
  const { sending, signIn, sectionDomains, webAddresses, added, domain } = Route.useLoaderData()
  const params = Route.useParams()
  const context = Route.useRouteContext()
  const permissions = context.permissions ?? []
  const router = useRouter()
  const navigate = useNavigate()
  const name = (domain?.name ?? params.domain).trim().toLowerCase()
  // An added domain has its page with no use at all; a name only uses hold is
  // shown while one of them the viewer may see still holds it.
  const row = domainRows({
    sending,
    signIn,
    sectionDomains: sectionDomains?.sectionDomains,
    webAddresses,
    added,
    intl,
  }).find((r) => r.name === name)
  if (!row) return <Navigate to="/admin/settings/domains" replace />
  const settings = context.settings
  const sectionEnabled = portalSectionsEnabled({
    featureFlags: settings?.featureFlags,
    statusConfig: settings?.statusConfig,
    portalConfig: settings?.portalConfig,
  })

  return (
    <SettingsPage
      title={row.name}
      crumbs={[
        {
          label: intl.formatMessage({
            id: 'admin.shell.settingsNav.domains',
            defaultMessage: 'Domains',
          }),
          to: '/admin/settings/domains',
        },
      ]}
    >
      <DomainView
        row={row}
        links={domainUseLinks({ permissions })}
        setup={{
          // Section domains' own reading: a pooled workspace is Cloud before its projection lands.
          cloud: !!context.sectionDomainsCloud,
          sectionDomains,
          sections: listedSections({
            nav: settings?.portalConfig?.nav,
            sectionEnabled,
            map: sectionDomains?.sectionDomains ?? {},
          }),
        }}
        visibleUses={visibleDomainUses(permissions)}
        domain={domain}
        canManage={permissions.includes(PERMISSIONS.SETTINGS_MANAGE)}
        onChanged={() =>
          // Only this page and the Domains list (a preload of it may be cached) read a domain.
          void router.invalidate({ filter: (m) => DOMAIN_ROUTES.has(m.routeId) })
        }
        onRemoved={() => void navigate({ to: '/admin/settings/domains', replace: true })}
      />
    </SettingsPage>
  )
}
