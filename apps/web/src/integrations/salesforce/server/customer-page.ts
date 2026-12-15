import { readCustomers, type ReadCustomerPage } from '@/lib/server/integrations/customer-page'
import { salesforceOrigin } from './enrichment'

const queryPath = '/services/data/v62.0/query'
const query =
  'SELECT Id, Email, Title, AccountId, Account.Industry, Account.NumberOfEmployees, Account.Website FROM Contact WHERE Email != null ORDER BY Id'
type Contact = {
  Id: string
  Email: string
  Title?: string
  AccountId?: string
  Account?: { Industry?: string; NumberOfEmployees?: number; Website?: string } | null
}

export const readSalesforceCustomers: ReadCustomerPage = async ({
  accessToken,
  config,
  cursor,
}) => {
  const origin = salesforceOrigin(config)
  // A query locator is opaque. Rebuild the path at the trusted instance
  // instead of following an absolute URL from a paginated response.
  if (cursor && !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('Invalid Salesforce locator')
  const url = new URL(cursor ? queryPath + '/' + cursor : queryPath, origin)
  if (!cursor) url.searchParams.set('q', query)
  const { records, done, nextRecordsUrl } = await readCustomers<{
    records: Contact[]
    done: boolean
    nextRecordsUrl?: string
  }>(url, accessToken, { 'Sforce-Query-Options': 'batchSize=200' })
  const next =
    !done && nextRecordsUrl?.startsWith(queryPath + '/')
      ? nextRecordsUrl.slice(queryPath.length + 1)
      : undefined
  if (!done && (!next || !/^[A-Za-z0-9_-]+$/.test(next)))
    throw new Error('Missing Salesforce query locator')
  return {
    records: records.map((c) => ({
      email: c.Email,
      companyId: c.AccountId,
      values: {
        Id: c.Id,
        Title: c.Title,
        'Account.Industry': c.Account?.Industry,
        'Account.NumberOfEmployees': c.Account?.NumberOfEmployees,
        'Account.Website': c.Account?.Website,
      },
    })),
    next,
  }
}
