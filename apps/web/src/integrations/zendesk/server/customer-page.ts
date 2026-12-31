import { readCustomers, type ReadCustomerPage } from '@/lib/server/integrations/customer-page'
type EndUser = {
  id: number
  email?: string
  role: string
  active?: boolean
  suspended?: boolean
  locale?: string
  tags?: string[]
  organization_id?: number | null
}

export const readZendeskCustomers: ReadCustomerPage = async ({ accessToken, config, cursor }) => {
  const subdomain = config.subdomain
  if (typeof subdomain !== 'string' || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(subdomain))
    throw new Error('Invalid Zendesk subdomain')
  const url = new URL('https://' + subdomain + '.zendesk.com/api/v2/users.json')
  url.searchParams.set('role', 'end-user')
  url.searchParams.set('page[size]', '50')
  if (cursor) url.searchParams.set('page[after]', cursor)
  const { users, meta } = await readCustomers<{
    users: EndUser[]
    meta: { has_more: boolean; after_cursor?: string }
  }>(url, accessToken)
  if (meta.has_more && !meta.after_cursor) throw new Error('Missing Zendesk cursor')
  return {
    records: users.map((person) => {
      if (person.role !== 'end-user' || person.suspended || person.active === false)
        return { values: {} }
      const organizationId = person.organization_id?.toString()
      return {
        email: person.email,
        companyId: organizationId,
        values: {
          id: person.id.toString(),
          locale: person.locale,
          tags: person.tags?.join(', '),
          organization_id: organizationId,
        },
      }
    }),
    next: meta.has_more ? meta.after_cursor : undefined,
  }
}
