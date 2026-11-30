import { queryOptions } from '@tanstack/react-query'
import { getEmailSwitchesFn, setEmailPurposeOnFn } from '@/lib/server/functions/email-switches'

/**
 * The workspace email switches (Settings > Email): every email with whether it
 * is on and whether the viewer may change it.
 */
export const emailSwitchQueries = {
  list: () =>
    queryOptions({
      queryKey: ['settings', 'email-switches'],
      queryFn: () => getEmailSwitchesFn(),
    }),
}

/** Turn one email on or off for the whole workspace. */
export function setEmailPurposeOn(purposeId: string, on: boolean) {
  return setEmailPurposeOnFn({ data: { purposeId, on } })
}
