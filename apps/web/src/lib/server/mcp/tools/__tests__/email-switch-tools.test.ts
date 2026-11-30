/**
 * The email switch MCP tools: the same rules as the REST routes. The actor's
 * permissions and the credential's scopes decide which switches it may change;
 * the real domain module runs over stubbed storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkedAgainstOutputSchema } from './output-schema-check'
import type { CallToolResult } from '@modelcontextprotocol/server'

const state = vi.hoisted(() => ({
  actorPermissions: [] as string[],
  writes: [] as unknown[],
  audits: [] as Array<Record<string, unknown>>,
}))

vi.mock('../../resolve-actor', () => ({
  resolveMcpActor: async () => ({
    principalId: 'principal_lead',
    role: 'member',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(state.actorPermissions),
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  readSettingsRow: async () => ({ metadata: null, portalConfig: null }),
  writeMetadataKey: async (key: string, value: (stored: string | null) => unknown) => {
    state.writes.push({ key, value: value(null) })
  },
}))
vi.mock('@/lib/server/domains/settings/settings.changelog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.changelog')>()),
  updateChangelogSettings: async (input: unknown) => {
    state.writes.push({ changelog: input })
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
const ALL = ['read:settings', 'write:settings', 'write:changelog', 'write:chat', 'write:feedback']

beforeEach(() => {
  state.actorPermissions = []
  state.writes = []
  state.audits = []
})

describe('email switch MCP tools', () => {
  it('get_email_switches lists every email with what the caller may change', async () => {
    state.actorPermissions = ['changelog.manage']
    const result = await collect(ALL).get('get_email_switches')!({})
    expect(result.isError).not.toBe(true)
    const { switches } = JSON.parse(text(result)) as {
      switches: Array<{ id: string; canChange: boolean }>
    }
    expect(switches).toHaveLength(34)
    expect(switches.find((s) => s.id === 'changelog.new_entry')?.canChange).toBe(true)
    expect(switches.find((s) => s.id === 'tickets.reply')?.canChange).toBe(false)
  })

  it('set_email_switch turns off an email the caller may change, and audits it', async () => {
    state.actorPermissions = ['changelog.manage']
    const result = await collect(ALL).get('set_email_switch')!({
      purpose_id: 'changelog.new_entry',
      on: false,
    })
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(text(result))).toMatchObject({ id: 'changelog.new_entry', on: false })
    expect(state.writes).toEqual([{ changelog: { emailsDisabled: true } }])
    expect(state.audits[0]).toMatchObject({ event: 'email.switch.changed' })
  })

  it("refuses another module's email, and a credential without the module's scope", async () => {
    state.actorPermissions = ['channel_account.manage']
    const other = await collect(ALL).get('set_email_switch')!({
      purpose_id: 'changelog.new_entry',
      on: false,
    })
    expect(other.isError).toBe(true)
    expect(text(other)).toContain("'changelog.manage'")

    state.actorPermissions = ['changelog.manage']
    const unscoped = await collect(['read:settings', 'write:settings']).get('set_email_switch')!({
      purpose_id: 'changelog.new_entry',
      on: false,
    })
    expect(unscoped.isError).toBe(true)
    expect(state.writes).toEqual([])
  })

  it('refuses a locked email', async () => {
    state.actorPermissions = ['settings.manage']
    const result = await collect(ALL).get('set_email_switch')!({
      purpose_id: 'support.team_reply',
      on: false,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('EMAIL_PURPOSE_LOCKED')
  })
})
