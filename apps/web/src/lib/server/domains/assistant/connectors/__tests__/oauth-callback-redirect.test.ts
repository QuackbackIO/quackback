import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorRow } from '../connectors.service'

vi.mock('@/lib/server/db', () => ({ db: {}, connectors: {} }))
vi.mock('../connectors.service', () => ({
  CONNECTOR_SECRETS_PURPOSE: 'connector-secrets',
  getConnector: vi.fn(async () => null),
}))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'test-secret-key-for-connector-oauth-abcdefgh',
}))
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://workspace.example.test',
}))

const { createConnectorOAuthProvider, finishConnectorOAuth } = await import('../oauth-provider')

// The host the request arrives on is a proxy hop, not the workspace's address.
const callback = (query: string) =>
  finishConnectorOAuth(new Request(`http://internal.example.test/oauth/connector/callback${query}`))

afterEach(() => vi.unstubAllEnvs())

describe('finishConnectorOAuth', () => {
  it('returns to the workspace address, not the request host', async () => {
    const response = await callback('?error=access_denied')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(
      'https://workspace.example.test/admin/settings/ai/actions?oauth=error&reason=invalid_state'
    )
  })

  it('returns a callback with no usable state to the Connectors settings page', async () => {
    const response = await callback('?code=abc&state=not-a-signed-state')
    expect(response.headers.get('location')).toBe(
      'https://workspace.example.test/admin/settings/ai/actions?oauth=error&reason=invalid_state'
    )
  })
})

describe('connector callback address and state', () => {
  const provider = () =>
    createConnectorOAuthProvider(
      { id: 'connector_1', secrets: null } as unknown as ConnectorRow,
      new Request('https://workspace.example.test/admin', {
        headers: { host: 'workspace.example.test', 'x-forwarded-proto': 'https' },
      }),
      { stage: 'start', attempt: 'a'.repeat(48), initiator: { principalId: 'principal_1' } }
    )

  it.each([
    ['', 'https://workspace.example.test/oauth/connector/callback'],
    ['https://gateway.example.test', 'https://gateway.example.test/oauth/connector/callback'],
  ])('uses the callback gateway only when one is set (%s)', (gateway, expected) => {
    vi.stubEnv('INTEGRATION_OAUTH_GATEWAY_URL', gateway)
    expect(provider().redirectUrl).toBe(expected)
  })

  it('names the workspace in the part of the state a gateway can read', async () => {
    const state = await provider().state!()
    // A gateway has no signing key: it decodes everything before the last dot.
    const payload = JSON.parse(
      Buffer.from(state.slice(0, state.lastIndexOf('.')), 'base64url').toString()
    )
    expect(payload).toMatchObject({
      connectorId: 'connector_1',
      returnDomain: 'workspace.example.test',
    })
  })
})
