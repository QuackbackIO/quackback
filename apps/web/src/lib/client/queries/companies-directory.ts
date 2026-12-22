import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { parseCompanyFilterParts } from '@/lib/shared/company-filters'
import { countCompaniesFn, listCompaniesPageFn } from '@/lib/server/functions/companies'

/** The companies directory (the people page's Companies tab). */
export const companiesDirectoryQueries = {
  /**
   * Keyset-paginated companies list (capped at 5 pages, like the People
   * list), fetched a page at a time instead of the whole directory at once.
   */
  page: (search: string | undefined, companyAttrs: string | undefined) => {
    const parts = parseCompanyFilterParts(companyAttrs)
    const data = {
      search,
      plan: parts.plan,
      mrr: parts.mrr,
      fields: parts.fields,
      attrs: parts.attrs,
    }
    return infiniteQueryOptions({
      queryKey: ['admin', 'companies', { search, companyAttrs }],
      queryFn: ({ pageParam }) =>
        listCompaniesPageFn({ data: { ...data, cursor: pageParam ?? undefined } }),
      initialPageParam: null as string | null,
      getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
      maxPages: 5,
      staleTime: 30_000,
      placeholderData: keepPreviousData,
    })
  },

  /** Unfiltered total for the nav badge, a cheap count rather than a list. */
  count: () =>
    queryOptions({
      queryKey: ['admin', 'companies', 'count'],
      queryFn: () => countCompaniesFn(),
      staleTime: 60_000,
    }),
}
