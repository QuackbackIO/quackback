import type { QueryClient } from '@tanstack/react-query'
import { adminQueries } from '@/lib/client/queries/admin'
import {
  defaultUsersFilters,
  portalUsersInfiniteOptions,
  totalUserCountOptions,
} from '@/lib/client/hooks/use-users-queries'
import { userTagsQueryOptions } from '@/lib/client/hooks/use-user-tags'
import { portalInvitesQueryOptions } from '@/lib/client/queries/portal-invites'
// Keep the view independent of the loader chunk. A failed static dependency
// can leave the view's own import unusable in WebKit until a full reload.
import { companiesDirectoryQueries } from '@/lib/client/queries/companies-directory'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

/** Whether the viewer reads the companies directory: its reads need company.view. */
export function canReadCompanies(permissions: readonly PermissionKey[]) {
  return permissions.includes(PERMISSIONS.COMPANY_VIEW)
}

/**
 * Warm what the people page reads on every load, for its route loader: the
 * unfiltered people list, the segment and tag filters, the attribute
 * definitions, the nav badge counts and the companies directory. Each is
 * best-effort: a failed read is left to the page's own query. The segment
 * filter needs segment.view, so it is warmed only for a viewer holding it.
 */
export function warmUsersPage(queryClient: QueryClient, permissions: readonly PermissionKey[]) {
  const companies = canReadCompanies(permissions)
  return Promise.all([
    queryClient.ensureInfiniteQueryData(portalUsersInfiniteOptions(defaultUsersFilters)),
    permissions.includes(PERMISSIONS.SEGMENT_VIEW)
      ? queryClient.ensureQueryData(adminQueries.segments())
      : undefined,
    warmQuery(queryClient, totalUserCountOptions('users')),
    warmQuery(queryClient, totalUserCountOptions('leads')),
    warmQuery(queryClient, adminQueries.userAttributes()),
    warmQuery(queryClient, adminQueries.companyAttributes()),
    warmQuery(queryClient, userTagsQueryOptions()),
    permissions.includes(PERMISSIONS.SETTINGS_MANAGE)
      ? warmQuery(queryClient, portalInvitesQueryOptions())
      : undefined,
    companies ? warmQuery(queryClient, companiesDirectoryQueries.count()) : undefined,
    companies
      ? queryClient
          .ensureInfiniteQueryData(companiesDirectoryQueries.page(undefined, undefined))
          .catch(() => undefined)
      : undefined,
  ])
}
