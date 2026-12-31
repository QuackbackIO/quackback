/** Exercise the real route, scope checks and request parsing with a synthetic key.
 * Import this fixture before the routes so they share the in-memory key lookup.
 */
import { vi } from 'vitest'
import type { ApiAuthContext } from '../auth'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: lookup.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: lookup.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))

type Handler = (event: { request: Request; params: Record<string, string> }) => Promise<Response>
export function requestAs(
  route: unknown,
  auth: ApiAuthContext,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'
    params?: Record<string, string>
    path: string
    headers?: Record<string, string>
    body?: unknown
  }
) {
  const { method = 'GET', params = {}, path, body } = options
  const {
    options: {
      server: { handlers },
    },
  } = route as { options: { server: { handlers: Record<string, Handler> } } }
  lookup.key.mockResolvedValueOnce(auth.apiKey)
  lookup.authority.mockResolvedValueOnce(auth)
  const request = new Request('https://workspace.example.test/api/v1/' + path, {
    method,
    headers: {
      authorization: 'Bearer synthetic',
      'content-type': 'application/json',
      ...options.headers,
    },
    body: JSON.stringify(body),
  })
  return handlers[method]!({ request, params })
}
