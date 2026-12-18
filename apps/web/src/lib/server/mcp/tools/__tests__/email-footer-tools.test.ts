/**
 * The email footer MCP tools: the same rules as the REST route. The actor's
 * settings.manage and the credential's scopes decide who reads or sets it; the
 * real domain module runs over stubbed storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedAgainstOutputSchema } from './output-schema-check'
import type { CallToolResult } from '@modelcontextprotocol/server'

const state = vi.hoisted(() => ({
  actorPermissions: [] as string[],
  resolvedWith: [] as string[],
  writes: [] as unknown[],
  audits: [] as Array<Record<string, unknown>>,
}))

vi.mock('../../resolve-actor', () => ({
  resolveMcpActor: async (_auth: unknown, scope: string) => {
    state.resolvedWith.push(scope)
    return {
      principalId: 'principal_lead',
      role: 'member',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(state.actorPermissions),
    }
  },
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  readSettingsRow: async () => ({
    metadata: JSON.stringify({ emailSettings: { footer: 'Acme Ltd' } }),
    portalConfig: null,
  }),
  writeLockedSettings: async (
    _options: unknown,
    write: (tx: unknown, row: { metadata: null; portalConfig: null }) => Promise<unknown>
  ) => write({}, { metadata: null, portalConfig: null }),
  writeMetadataKey: async (key: string, value: (stored: string | null) => unknown) => {
    state.writes.push({ key, value: value(null) })
  },
}))
vi.mock('@/lib/server/domains/settings/settings.email-switches', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/settings/settings.email-switches')
  >()),
  emailSwitchAuditActor: async () => ({ email: 'lead@acme.test', type: 'user' }),
}))
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: async (event: Record<string, unknown>) => {
    state.audits.push(event)
  },
}))
vi.mock('@/lib/server/mcp/tool-call-audit', () => ({ recordMcpToolCall: async () => {} }))

import { registerSettingsTools } from '../settings'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(scopes: string[]): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, config: unknown, handler: Handler) => {
      handlers.set(name, checkedAgainstOutputSchema(config, handler))
    },
  }
  registerSettingsTools(
    fakeServer as never,
    {
      principalId: 'principal_lead',
      name: 'Lead',
      role: 'member',
      permissions: new Set(state.actorPermissions),
      authMethod: 'oauth',
      scopes,
    } as unknown as McpAuthContext
  )
  return handlers
}

const text = (result: CallToolResult) => (result.content[0] as { text: string }).text
const ALL = ['read:settings', 'write:settings']

beforeEach(() => {
  state.actorPermissions = []
  state.resolvedWith = []
  state.writes = []
  state.audits = []
})

describe('email footer MCP tools', () => {
  it('get_email_footer returns the footer for settings.manage', async () => {
    state.actorPermissions = ['settings.manage']
    const result = await collect(ALL).get('get_email_footer')!({})
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(text(result))).toMatchObject({ footer: 'Acme Ltd' })
    expect(state.resolvedWith).toEqual(['read:settings'])
  })

  it('get_email_footer names settings.manage when refused', async () => {
    state.actorPermissions = ['changelog.manage', 'board.manage']
    const result = await collect(ALL).get('get_email_footer')!({})
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("'settings.manage'")
  })

  it('set_email_footer saves the footer and audits it', async () => {
    state.actorPermissions = ['settings.manage']
    const result = await collect(ALL).get('set_email_footer')!({ footer: ' Acme Ltd\nLeeds ' })
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(text(result))).toMatchObject({ footer: 'Acme Ltd\nLeeds' })
    expect(state.writes).toEqual([{ key: 'emailSettings', value: { footer: 'Acme Ltd\nLeeds' } }])
    expect(state.audits[0]).toMatchObject({ event: 'email.footer.changed' })
    expect(state.resolvedWith).toEqual(['write:settings'])
  })

  it('set_email_footer refuses without settings.manage, and over the cap', async () => {
    state.actorPermissions = ['changelog.manage']
    const refused = await collect(ALL).get('set_email_footer')!({ footer: 'Acme Ltd' })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain("'settings.manage'")

    state.actorPermissions = ['settings.manage']
    const tooLong = await collect(ALL).get('set_email_footer')!({ footer: 'x'.repeat(301) })
    expect(tooLong.isError).toBe(true)
    expect(text(tooLong)).toContain('the most is 300')
    expect(state.writes).toEqual([])
  })

  it('set_email_footer refuses a credential without write:settings', async () => {
    state.actorPermissions = ['settings.manage']
    const result = await collect(['read:settings']).get('set_email_footer')!({ footer: 'Acme' })
    expect(result.isError).toBe(true)
    expect(state.writes).toEqual([])
  })
})
