import { directoryFilters } from '@/lib/shared/integration-filters'
import { createFileRoute, Outlet, retainSearchParams } from '@tanstack/react-router'
import { IntegrationDirectoryProvider } from '@/components/admin/settings/integrations/directory-state'

export const Route = createFileRoute('/admin/settings/integrations')({
  validateSearch: directoryFilters,
  // Keep the two directory filters through app links and breadcrumbs. Do not
  // carry the app's OAuth result or history tab back to the directory.
  search: { middlewares: [retainSearchParams(['appSearch', 'appCategory'])] },
  component: IntegrationSettings,
})

function IntegrationSettings() {
  const filters = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <IntegrationDirectoryProvider
      filters={filters}
      onChange={(search) => void navigate({ search, replace: true, resetScroll: false })}
    >
      <Outlet />
    </IntegrationDirectoryProvider>
  )
}
