import { beforeEach, describe, expect, it, vi } from 'vitest'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { readIntercomCustomers as read } from '../customer-page'
vi.mock('@/lib/server/integrations/sync/transport', () => ({ integrationFetch: vi.fn() }))
const request = vi.mocked(integrationFetch)
beforeEach(() => {
  request.mockReset()
})
describe('Intercom customer fields', () => {
  const params = { accessToken: 'test', config: {} }
  it('uses the API cursor and exposes only approved fields', async () => {
    request.mockResolvedValueOnce(
      Response.json({
        data: [
          {
            id: 'c1',
            email: 'ada@acme.test',
            role: 'user',
            last_seen_at: 1704067200,
            companies: { data: [{ id: 'intercom-co', company_id: 'external-co' }] },
            custom_attributes: { plan: 'Team', private: 'never-import' },
          },
        ],
        pages: { next: { starting_after: 'second' } },
      })
    )
    const page = await read({ ...params, cursor: 'first' })
    expect(page).toEqual({
      records: [
        {
          email: 'ada@acme.test',
          companyId: 'external-co',
          values: {
            id: 'c1',
            role: 'user',
            last_seen_at: '2024-01-01T00:00:00.000Z',
            'custom_attributes.plan': 'Team',
          },
        },
      ],
      next: 'second',
    })
    const [url, init] = request.mock.calls[0]
    expect(String(url)).toBe('https://api.intercom.io/contacts?per_page=50&starting_after=first')
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer test', 'Intercom-Version': '2.14' },
    })
  })
  it('counts a contact with multiple companies as skipped, even when only one is shown', async () => {
    request.mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'c', email: 'ada@acme.test', companies: { total_count: 2, data: [{ id: 'one' }] } },
        ],
      })
    )
    expect((await read(params)).records).toEqual([{ values: {} }])
  })
  it('fails the page if a cursor is missing', async () => {
    request.mockResolvedValueOnce(Response.json({ data: [], pages: { next: {} } }))
    await expect(read(params)).rejects.toThrow()
  })
})
