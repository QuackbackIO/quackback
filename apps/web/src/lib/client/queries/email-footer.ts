import { queryOptions } from '@tanstack/react-query'
import { getEmailFooterFn } from '@/lib/server/functions/email-footer'

/** The workspace email footer (Settings > Email > Sender). */
export const EMAIL_FOOTER_QUERY_KEY = ['settings', 'email-footer'] as const

export const emailFooterQueries = {
  get: () =>
    queryOptions({
      queryKey: EMAIL_FOOTER_QUERY_KEY,
      queryFn: async () => (await getEmailFooterFn()).footer,
    }),
}
