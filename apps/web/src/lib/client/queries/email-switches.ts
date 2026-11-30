import { queryOptions } from '@tanstack/react-query'
import { getEmailSwitchesFn, setEmailPurposeOnFn } from '@/lib/server/functions/email-switches'
import { EMAIL_SWITCHES_QUERY_KEY } from '@/lib/shared/email-settings-tabs'

/**
 * The workspace email switches (Settings > Email): each email a workspace can
 * turn off, with whether it is on and whether the viewer may change it. Only
 * those fields and those emails are kept: the rest comes from the registry,
 * and the list is carried in every page that reads it.
 */
export const emailSwitchQueries = {
  list: () =>
    queryOptions({
      queryKey: EMAIL_SWITCHES_QUERY_KEY,
      queryFn: async () =>
        (await getEmailSwitchesFn())
          .filter((s) => s.mode === 'switch')
          .map(({ id, on, canChange }) => ({ id, on, canChange })),
    }),
}

/** Turn one email on or off for the whole workspace. */
export function setEmailPurposeOn(purposeId: string, on: boolean) {
  return setEmailPurposeOnFn({ data: { purposeId, on } })
}
