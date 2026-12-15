import { readCustomers, type ReadCustomerPage } from '@/lib/server/integrations/customer-page'

export const readStripeCustomers: ReadCustomerPage = async ({ accessToken, cursor }) => {
  const url = new URL('https://api.stripe.com/v1/customers')
  url.searchParams.set('limit', '50')
  if (cursor) url.searchParams.set('starting_after', cursor)
  const { data, has_more } = await readCustomers<{
    data: { id: string; email?: string; currency?: string; metadata?: Record<string, string> }[]
    has_more: boolean
  }>(url, accessToken)
  if (has_more && !data.at(-1)?.id) throw new Error('Missing Stripe customer cursor')
  return {
    records: data.map(({ id, email, currency, metadata }) => ({
      email,
      companyId: metadata?.company_id,
      values: {
        id,
        currency,
        'metadata.subscription': metadata?.subscription,
        'metadata.plan': metadata?.plan,
        'metadata.mrr_cents': metadata?.mrr_cents,
      },
    })),
    next: has_more ? data.at(-1)?.id : undefined,
  }
}
