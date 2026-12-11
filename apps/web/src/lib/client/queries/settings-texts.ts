import { queryOptions } from '@tanstack/react-query'
import {
  getCopilotLanguagesFn,
  getHelpCenterTextLanguagesFn,
  getMessengerTextLanguagesFn,
} from '@/lib/server/functions/settings-texts'

/** The languages a page's texts are in. A change on Settings > Languages marks them stale. */
export const settingsTextsQueries = {
  helpCenter: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'helpCenter'],
      queryFn: () => getHelpCenterTextLanguagesFn(),
      staleTime: 30_000,
    }),
  messenger: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'messenger'],
      queryFn: () => getMessengerTextLanguagesFn(),
      staleTime: 30_000,
    }),
  copilot: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'copilot'],
      queryFn: () => getCopilotLanguagesFn(),
      staleTime: 5 * 60 * 1000,
    }),
}
