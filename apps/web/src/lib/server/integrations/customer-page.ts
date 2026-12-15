import { integrationFetch } from './sync/transport'

export interface CustomerRecord {
  email?: string | null
  companyId?: string | null
  values: Record<string, unknown>
}
export type CustomerPage = { records: CustomerRecord[]; next?: string }
export type ReadCustomerPage = (params: {
  accessToken: string
  config: Record<string, unknown>
  cursor?: string
}) => Promise<CustomerPage>

/** The sync worker only reads. Redirects must not forward a token or
 * transform an untrusted cursor into a second network origin. */
export async function readCustomerResponse(
  url: URL,
  accessToken: string,
  headers: Record<string, string> = {}
): Promise<Response> {
  const response = await integrationFetch(url, {
    method: 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + accessToken, ...headers },
  })
  if (!response.ok)
    throw Object.assign(new Error('Customer page unavailable'), { status: response.status })
  return response
}
export async function readCustomers<T>(
  url: URL,
  accessToken: string,
  headers: Record<string, string> = {}
): Promise<T> {
  const response = await readCustomerResponse(url, accessToken, headers)
  return response.json() as Promise<T>
}
