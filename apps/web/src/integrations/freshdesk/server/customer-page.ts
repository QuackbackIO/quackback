import {
  readCustomerResponse,
  type ReadCustomerPage,
} from '@/lib/server/integrations/customer-page'
type Contact = {
  id: number
  email?: string
  job_title?: string
  tags?: string[]
  company_id?: number | null
  deleted?: boolean
}

export const readFreshdeskCustomers: ReadCustomerPage = async ({ accessToken, config, cursor }) => {
  const subdomain = config.subdomain
  if (typeof subdomain !== 'string' || !/^[a-z0-9-]+$/.test(subdomain))
    throw new Error('Invalid Freshdesk subdomain')
  const page = Number(cursor ?? '1')
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('Invalid Freshdesk page')
  const url = new URL('https://' + subdomain + '.freshdesk.com/api/v2/contacts')
  url.searchParams.set('per_page', '50')
  url.searchParams.set('page', String(page))
  const response = await readCustomerResponse(url, accessToken, {
    Authorization: 'Basic ' + btoa(accessToken + ':X'),
  })
  const contacts = (await response.json()) as Contact[]
  // Use the presence of rel=next. Never send the key to a supplied link.
  const more = /\brel\s*=\s*"?next\b/i.test(response.headers.get('link') ?? '')
  return {
    records: contacts.map((contact) => {
      if (contact.deleted) return { values: {} }
      const companyId = contact.company_id?.toString()
      return {
        email: contact.email,
        companyId,
        values: {
          id: contact.id.toString(),
          job_title: contact.job_title,
          tags: contact.tags?.join(', '),
          company_id: companyId,
        },
      }
    }),
    next: more ? String(page + 1) : undefined,
  }
}
