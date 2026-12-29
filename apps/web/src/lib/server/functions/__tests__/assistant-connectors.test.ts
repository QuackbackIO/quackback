/**
 * Adding an OAuth connector saves a row before the browser leaves to sign in.
 * If sign-in cannot start, that row must not stay: it would hold the name and
 * refuse the next attempt.
 */
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ start: vi.fn(), remove: vi.fn(), audit: vi.fn() }))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = { validator: () => chain, handler: (fn: unknown) => fn }
    return chain
  },
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/lib/server/audit/log', () => ({
  recordAuditEvent: mocks.audit,
  actorFromAuth: () => ({}),
}))
vi.mock('../auth-helpers', () => ({
  requireAuth: async () => ({ principal: { id: 'principal_1' }, permissions: [] }),
  assertAnyPermission: vi.fn(),
  assertPermission: vi.fn(),
}))
vi.mock('@/lib/server/domains/assistant/connectors/connectors.service', () => {
  class ConnectorOAuthRequiredError extends Error {
    row = { id: 'connector_1', name: 'Catalog', url: 'https://mcp.example.test', authMode: 'oauth' }
  }
  return {
    ConnectorOAuthRequiredError,
    createConnector: async () => {
      throw new ConnectorOAuthRequiredError()
    },
    toConnectorDTO: (row: object) => row,
  }
})
vi.mock('@/lib/server/domains/assistant/connectors/connectors.health', () => ({
  deleteConnector: mocks.remove,
}))
vi.mock('@/lib/server/domains/assistant/connectors/oauth-provider', () => ({
  startConnectorOAuth: mocks.start,
}))

import { createConnectorFn } from '../assistant-connectors'

const create = () =>
  (createConnectorFn as unknown as (input: { data: object }) => Promise<unknown>)({
    data: { name: 'Catalog', url: 'https://mcp.example.test', authMode: 'oauth', assignments: {} },
  })

beforeEach(() => vi.clearAllMocks())

it('removes the connector and reports why when sign-in cannot start', async () => {
  const reason = new Error('registration unsupported')
  mocks.start.mockRejectedValue(reason)
  await expect(create()).rejects.toBe(reason)
  expect(mocks.remove).toHaveBeenCalledWith('connector_1', expect.any(Function))
  expect(mocks.audit).not.toHaveBeenCalled()
})

it('keeps the connector and returns the sign-in address when it can', async () => {
  mocks.start.mockResolvedValue({ authorizationUrl: 'https://auth.example.test/authorize' })
  await expect(create()).resolves.toMatchObject({
    id: 'connector_1',
    authorizationUrl: 'https://auth.example.test/authorize',
  })
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(mocks.audit).toHaveBeenCalledTimes(1)
})
