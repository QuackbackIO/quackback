import { useNavigate } from '@tanstack/react-router'
import { Route } from '@/routes/admin/help-center'
import { useMemo, useCallback } from 'react'
import type { ArticleLanguageFilter } from '@/lib/shared/schemas/help-center'

export type HelpCenterStatusFilter = 'all' | 'draft' | 'published'

export interface HelpCenterFilters {
  status: HelpCenterStatusFilter
  category?: string
  search?: string
  sort: 'newest' | 'oldest'
  showDeleted?: boolean
  showPerformance?: boolean
  languages?: ArticleLanguageFilter
  /** The one language `languages` is about. */
  language?: string
}

export function useHelpCenterFilters() {
  const navigate = useNavigate()
  const search = Route.useSearch()

  const filters: HelpCenterFilters = useMemo(
    () => ({
      status: search.status ?? 'all',
      category: search.category,
      search: search.search,
      sort: search.sort ?? 'newest',
      showDeleted: search.deleted,
      showPerformance: search.performance,
      languages: search.languages,
      language: search.language,
    }),
    [
      search.status,
      search.category,
      search.search,
      search.sort,
      search.deleted,
      search.performance,
      search.languages,
      search.language,
    ]
  )

  const setFilters = useCallback(
    (updates: Partial<HelpCenterFilters>) => {
      void navigate({
        to: '/admin/help-center',
        search: {
          ...search,
          ...('status' in updates && {
            status: updates.status === 'all' ? undefined : updates.status,
          }),
          ...('category' in updates && {
            category: updates.category || undefined,
          }),
          ...('search' in updates && {
            search: updates.search || undefined,
          }),
          ...('sort' in updates && {
            sort: updates.sort === 'newest' ? undefined : updates.sort,
          }),
          ...('languages' in updates && {
            languages: updates.languages || undefined,
            language: updates.language || undefined,
          }),
          ...('showDeleted' in updates && {
            deleted: updates.showDeleted || undefined,
            // Deleted items and the performance table are alternate full-page
            // views layered over the same route -- only one can be active.
            performance: updates.showDeleted ? undefined : search.performance,
          }),
          ...('showPerformance' in updates && {
            performance: updates.showPerformance || undefined,
            deleted: updates.showPerformance ? undefined : search.deleted,
          }),
        },
        replace: true,
      })
    },
    [navigate, search]
  )

  const clearFilters = useCallback(() => {
    void navigate({
      to: '/admin/help-center',
      search: {},
      replace: true,
    })
  }, [navigate])

  const hasActiveFilters = useMemo(() => {
    return (
      filters.status !== 'all' ||
      !!filters.search ||
      !!filters.languages ||
      !!filters.showDeleted ||
      !!filters.showPerformance ||
      !!filters.category
    )
  }, [
    filters.status,
    filters.search,
    filters.languages,
    filters.showDeleted,
    filters.showPerformance,
    filters.category,
  ])

  return {
    filters,
    setFilters,
    clearFilters,
    hasActiveFilters,
  }
}
