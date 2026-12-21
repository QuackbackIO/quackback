import { readCustomers, type ReadCustomerPage } from '@/lib/server/integrations/customer-page'

export const readHubSpotCustomers: ReadCustomerPage = async ({ accessToken, cursor }) => {
  const url = new URL('https://api.hubapi.com/crm/v3/objects/contacts')
  url.searchParams.set('limit', '50')
  url.searchParams.set(
    'properties',
    'email,associatedcompanyid,lifecyclestage,jobtitle,industry,numemployees,website'
  )
  if (cursor) url.searchParams.set('after', cursor)
  const { results, paging } = await readCustomers<{
    results: { properties: Record<string, string | null> }[]
    paging?: { next?: { after: string } }
  }>(url, accessToken)
  return {
    records: results.map(({ properties }) => ({
      email: properties.email,
      companyId: properties.associatedcompanyid,
      values: properties,
    })),
    next: paging?.next?.after,
  }
}
