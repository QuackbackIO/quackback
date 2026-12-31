import { beforeEach, describe, expect, it, vi } from 'vitest'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { readFreshdeskCustomers as read } from '../customer-page'
vi.mock('@/lib/server/integrations/sync/transport', () => ({ integrationFetch: vi.fn() }))
const request = vi.mocked(integrationFetch)
beforeEach(() => {
  request.mockReset()
})
describe('Freshdesk customer fields', () => {
  const params = { accessToken: 'test', config: { subdomain: 'acme' } }
  it('reads contacts and advances by page number, never forwarding the key to an arbitrary URL', async () => {
    request
      .mockResolvedValueOnce(
        Response.json(
          [
            {
              id: 1,
              email: 'ada@acme.test',
              job_title: 'CEO',
              tags: ['vip', 'beta'],
              company_id: 50,
              description: 'private',
            },
            { id: 2, deleted: true },
          ],
          { headers: { Link: '<https://elsewhere.test/evil>;rel="next"' } }
        )
      )
      .mockResolvedValueOnce(Response.json([]))
    const page = await read(params)
    expect(page).toEqual({
      next: '2',
      records: [
        {
          email: 'ada@acme.test',
          companyId: '50',
          values: { id: '1', job_title: 'CEO', tags: 'vip, beta', company_id: '50' },
        },
        { values: {} },
      ],
    })
    const last = await read({ ...params, cursor: page.next })
    expect(last.next).toBeUndefined()
    expect(String(request.mock.calls[1][0])).toBe(
      'https://acme.freshdesk.com/api/v2/contacts?per_page=50&page=2'
    )
    for (const [, init] of request.mock.calls)
      expect(init).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: 'Basic ' + btoa('test:X') },
      })
  })
  it('refuses invalid subdomains and page numbers locally', async () => {
    await expect(read({ ...params, config: { subdomain: 'elsewhere.test/' } })).rejects.toThrow()
    await expect(read({ ...params, cursor: 'NaN' })).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('signals a rejected API key without logging provider response data', async () => {
    request.mockResolvedValueOnce(Response.json({ error: 'private' }, { status: 401 }))
    await expect(read(params)).rejects.toMatchObject({
      message: 'Customer page unavailable',
      status: 401,
    })
  })
})
