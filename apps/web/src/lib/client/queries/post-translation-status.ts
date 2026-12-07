/**
 * Whether feedback post translation can be turned on, and how many posts it
 * translated this month: the Language card's read, warmed by the General
 * settings loader with its other reads (lib/server/read-registry.ts).
 */
import { queryOptions } from '@tanstack/react-query'
import { getPostTranslationStatusFn } from '@/lib/server/functions/language-settings'

export const postTranslationStatusQuery = () =>
  queryOptions({
    queryKey: ['settings', 'language', 'postTranslationStatus'],
    queryFn: () => getPostTranslationStatusFn(),
    staleTime: 60_000,
  })
