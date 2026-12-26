import { expect, it } from 'vitest'
import { scrubEventUrls, scrubReplayRequest } from '../analytics'

it('keeps no query string or fragment from an address in a session replay', () => {
  expect(scrubReplayRequest({ name: 'https://acme.test/admin/users?search=ada#top' })).toEqual({
    name: 'https://acme.test/admin/users',
  })
  const request = { name: 'https://acme.test/api/x?token=1', method: 'GET', status: 200 }
  expect(scrubReplayRequest(request)).toEqual({ ...request, name: 'https://acme.test/api/x' })
})

it("keeps no name of an uploaded file, only the file's id", () => {
  const id = '0b8f6a1e-3c1d-4a53-9d53-6f6a0f0f2b11'
  const at = `https://acme.test/api/storage/files/2026/12/${id}`
  expect(scrubReplayRequest({ name: `${at}-ada_lovelace_contract.pdf?w=200` }).name).toBe(at)
  // An id with nothing after it, or in the middle, is left alone.
  expect(scrubReplayRequest({ name: at }).name).toBe(at)
  expect(scrubReplayRequest({ name: `${at}-x/page` }).name).toBe(`${at}-x/page`)
})

it('scrubs person properties wherever an event carries them', () => {
  const full = 'https://acme.test/admin/users?search=ada'
  const bare = 'https://acme.test/admin/users'
  const event = {
    event: '$identify',
    properties: { $current_url: full, $set: { $current_url: full } },
    $set: { email: 'ana@example.com', $current_url: full },
    $set_once: { $initial_current_url: full },
  }
  expect(scrubEventUrls(event)).toEqual({
    event: '$identify',
    properties: { $current_url: bare, $set: { $current_url: bare } },
    $set: { email: 'ana@example.com', $current_url: bare },
    $set_once: { $initial_current_url: bare },
  })
  expect(scrubEventUrls({ $set: { $current_url: full } } as { properties?: never })).toEqual({
    $set: { $current_url: bare },
  })
  // The event handed in is not changed.
  expect(event.$set.$current_url).toBe(full)
})
