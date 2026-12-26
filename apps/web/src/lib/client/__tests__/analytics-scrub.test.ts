import { expect, it } from 'vitest'
import { scrubReplayRequest } from '../analytics'

it('keeps no query string or fragment from an address in a session replay', () => {
  expect(scrubReplayRequest({ name: 'https://acme.test/admin/users?search=ada#top' })).toEqual({
    name: 'https://acme.test/admin/users',
  })
  const request = { name: 'https://acme.test/api/x?token=1', method: 'GET', status: 200 }
  expect(scrubReplayRequest(request)).toEqual({ ...request, name: 'https://acme.test/api/x' })
})
