import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedAgainstOutputSchema } from './output-schema-check'
import type { CallToolResult } from '@modelcontextprotocol/server'

const mockUpdate = vi.fn()
vi.mock('@/lib/server/domains/users/user.identify', () => ({
  updatePortalUser: (...a: unknown[]) => mockUpdate(...a),
}))

import { registerPeopleTools } from '../people'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(auth: McpAuthContext): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, config: unknown, handler: Handler) => {
      handlers.set(name, checkedAgainstOutputSchema(config, handler))
    },
  }
  registerPeopleTools(fakeServer as never, auth)
  return handlers
}

const teamAuth = {
  principalId: 'principal_key',
  userId: 'user_1',
  name: 'Agent',
  email: 'agent@acme.com',
  role: 'admin' as const,
  authMethod: 'api-key' as const,
  scopes: ['write:feedback'],
} as unknown as McpAuthContext

const parse = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text)

const GERMAN = { language: 'de', source: 'chosen', chosen: 'de', detected: 'fr' }

beforeEach(() => {
  vi.clearAllMocks()
  mockUpdate.mockResolvedValue({ principalId: 'principal_customer', language: GERMAN })
})

describe('people MCP tools', () => {
  it('registers set_person_language', () => {
    expect([...collect(teamAuth).keys()]).toEqual(['set_person_language'])
  })

  it("sets the customer's language as their chosen one, and returns it with its source", async () => {
    const out = await collect(teamAuth).get('set_person_language')!({
      principalId: 'principal_customer',
      language: 'de',
    })
    expect(out.isError).toBeFalsy()
    expect(mockUpdate).toHaveBeenCalledWith('principal_customer', { language: 'de' })
    expect(parse(out)).toEqual({ principalId: 'principal_customer', language: GERMAN })
  })

  it('clears it back to Automatic with null', async () => {
    await collect(teamAuth).get('set_person_language')!({
      principalId: 'principal_customer',
      language: null,
    })
    expect(mockUpdate).toHaveBeenCalledWith('principal_customer', { language: null })
  })

  it('is team-only and needs write:feedback', async () => {
    const portal = { ...teamAuth, role: 'user' } as unknown as McpAuthContext
    const noScope = { ...teamAuth, scopes: ['read:feedback'] } as unknown as McpAuthContext
    for (const auth of [portal, noScope]) {
      const out = await collect(auth).get('set_person_language')!({
        principalId: 'principal_customer',
        language: 'de',
      })
      expect(out.isError).toBe(true)
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})
