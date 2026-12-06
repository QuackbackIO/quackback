import { queryOptions } from '@tanstack/react-query'
import { fetchOfficeHoursFn } from '@/lib/server/functions/settings'

/**
 * The workspace's office hours schedule. Its own module, so the route's loader
 * reads it without pulling the page (and the settings page registry) into the
 * route's eager code.
 */
export const officeHoursQuery = queryOptions({
  queryKey: ['settings', 'officeHours'],
  queryFn: () => fetchOfficeHoursFn(),
  staleTime: 5 * 60 * 1000,
})
