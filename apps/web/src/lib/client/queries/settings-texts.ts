import { queryOptions } from '@tanstack/react-query'
import {
  getCopilotLanguagesFn,
  getHelpCenterTextLanguagesFn,
  getMessengerTextLanguagesFn,
} from '@/lib/server/functions/settings-texts'

/** The languages a page's texts are in. Read again on each visit, since the list is set elsewhere. */
export const settingsTextsQueries = {
  helpCenter: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'helpCenter'],
      queryFn: () => getHelpCenterTextLanguagesFn(),
      staleTime: 0,
    }),
  messenger: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'messenger'],
      queryFn: () => getMessengerTextLanguagesFn(),
      staleTime: 0,
    }),
  copilot: () =>
    queryOptions({
      queryKey: ['settings', 'textLanguages', 'copilot'],
      queryFn: () => getCopilotLanguagesFn(),
      staleTime: 5 * 60 * 1000,
    }),
}
