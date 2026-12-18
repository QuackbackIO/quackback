import { beforeEach, describe, expect, it, vi } from 'vitest'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { readZendeskCustomers as read } from '../customer-page'
vi.mock('@/lib/server/integrations/sync/transport', () => ({ integrationFetch: vi.fn() }))
const request = vi.mocked(integrationFetch)
beforeEach(() => {
  request.mockReset()
})
describe('Zendesk customer fields', () => {
  const params = { accessToken: 'test', config: { subdomain: 'acme' } }
  it('reads customer fields with cursor pagination, excluding staff and suspended customers', async () => {
    request.mockResolvedValueOnce(
      Response.json({
        users: [
          {
            id: 17,
            role: 'end-user',
            email: 'ada@acme.test',
            locale: 'en-GB',
            tags: ['vip', 'beta'],
            organization_id: 55,
            notes: 'private',
          },
          { id: 18, role: 'agent' },
          { id: 19, role: 'end-user', suspended: true },
        ],
        meta: { has_more: true, after_cursor: 'page2' },
        links: { next: 'https://elsewhere.test/never-follow-this' },
      })
    )
    const page = await read({ ...params, cursor: 'first+page' })
    expect(page).toEqual({
      next: 'page2',
      records: [
        {
          email: 'ada@acme.test',
          companyId: '55',
          values: { id: '17', locale: 'en-GB', tags: 'vip, beta', organization_id: '55' },
        },
        { values: {} },
        { values: {} },
      ],
    })
    const [target, init] = request.mock.calls[0]
    const url = new URL(String(target))
    expect(url.origin).toEqual('https://acme.zendesk.com')
    expect(url.searchParams.get('role')).toBe('end-user')
    expect(url.searchParams.get('page[after]')).toBe('first+page')
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer test' },
    })
  })
  it('refuses invalid subdomains before making a request', async () => {
    await expect(read({ ...params, config: { subdomain: 'elsewhere.test/' } })).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })
  it('does not advance when a continuation cursor is missing', async () => {
    request.mockResolvedValueOnce(Response.json({ users: [], meta: { has_more: true } }))
    await expect(read(params)).rejects.toThrow()
  })
})
