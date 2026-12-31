import { beforeEach, describe, expect, it, vi } from 'vitest'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { readSalesforceCustomers as read } from '../customer-page'
vi.mock('@/lib/server/integrations/sync/transport', () => ({ integrationFetch: vi.fn() }))
const request = vi.mocked(integrationFetch)
beforeEach(() => {
  request.mockReset()
})
describe('Salesforce customer fields', () => {
  const params = { accessToken: 'test', config: { instanceUrl: 'https://acme.my.salesforce.com' } }
  it('reads contact and account properties and pins the next query to the original instance', async () => {
    request
      .mockResolvedValueOnce(
        Response.json({
          done: false,
          nextRecordsUrl: '/services/data/v62.0/query/01gABC-200',
          records: [
            {
              Id: 'c',
              Email: 'ada@acme.test',
              Title: 'CEO',
              AccountId: 'a',
              Account: { Industry: 'Software', NumberOfEmployees: 45 },
            },
          ],
        })
      )
      .mockResolvedValueOnce(Response.json({ done: true, records: [] }))
    const page = await read(params)
    expect(page).toMatchObject({
      next: '01gABC-200',
      records: [
        {
          email: 'ada@acme.test',
          companyId: 'a',
          values: { Id: 'c', Title: 'CEO', 'Account.NumberOfEmployees': 45 },
        },
      ],
    })
    await read({ ...params, cursor: page.next })
    expect(String(request.mock.calls[1][0])).toBe(
      'https://acme.my.salesforce.com/services/data/v62.0/query/01gABC-200'
    )
    for (const [, options] of request.mock.calls)
      expect(options).toMatchObject({ method: 'GET', redirect: 'error' })
  })
  it('refuses an untrusted instance or locator before any network request', async () => {
    await expect(
      read({ ...params, config: { instanceUrl: 'https://salesforce.com.example.org' } })
    ).rejects.toThrow()
    await expect(read({ ...params, cursor: '//example.org' })).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('rejects an absolute continuation URL', async () => {
    request.mockResolvedValueOnce(
      Response.json({ done: false, nextRecordsUrl: 'https://example.org/path', records: [] })
    )
    await expect(read(params)).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })
})
