import { readCustomers, type ReadCustomerPage } from '@/lib/server/integrations/customer-page'
type Contact = {
  id: string
  email?: string
  role?: string
  last_seen_at?: number
  companies?: { data?: { id: string; company_id?: string }[]; total_count?: number }
  custom_attributes?: Record<string, unknown>
}

export const readIntercomCustomers: ReadCustomerPage = async ({ accessToken, cursor }) => {
  const url = new URL('https://api.intercom.io/contacts')
  url.searchParams.set('per_page', '50')
  if (cursor) url.searchParams.set('starting_after', cursor)
  const { data, pages } = await readCustomers<{
    data: Contact[]
    pages?: { next?: { starting_after?: string } | null }
  }>(url, accessToken, { 'Intercom-Version': '2.14' })
  if (pages?.next && !pages.next.starting_after) throw new Error('Missing Intercom cursor')
  return {
    records: data.map((contact) => {
      const companies = contact.companies?.data ?? []
      // Intercom can return a truncated array of associated companies.
      if (companies.length > 1 || (contact.companies?.total_count ?? 0) > 1) return { values: {} }
      const company = companies[0]
      const lastSeen = contact.last_seen_at ? new Date(contact.last_seen_at * 1000) : null
      return {
        email: contact.email,
        companyId: company?.company_id ?? company?.id,
        values: {
          id: contact.id,
          role: contact.role,
          last_seen_at:
            lastSeen && Number.isFinite(lastSeen.valueOf()) ? lastSeen.toISOString() : undefined,
          'custom_attributes.plan': contact.custom_attributes?.plan,
        },
      }
    }),
    next: pages?.next?.starting_after,
  }
}
