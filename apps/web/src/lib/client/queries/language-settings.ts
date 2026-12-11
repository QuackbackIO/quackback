/** What Settings > Languages shows, warmed by its route loader. */
import { queryOptions } from '@tanstack/react-query'
import { getLanguageSettingsFn } from '@/lib/server/functions/language-settings'

export const languageSettingsQuery = () =>
  queryOptions({
    queryKey: ['settings', 'languages'],
    queryFn: () => getLanguageSettingsFn(),
    staleTime: 30_000,
  })
