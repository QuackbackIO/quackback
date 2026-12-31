/**
 * The email switch routes' wire behaviour: scope and permission gates, the
 * status each refusal maps to, and the body rules. The real domain module runs
 * over stubbed storage; its rules against Postgres are in email-switches.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  scopes: null as string[] | null,
  permissions: ['settings.manage'] as string[],
  writes: [] as unknown[],
  audits: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/server/domains/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: async () => ({
    apiKey: {
      id: 'api_key_1',
      name: 'CI',
      kind: 'personal',
      scopes: state.scopes,
      createdById: 'principal_owner',
    },
    principalId: 'principal_key',
    role: 'member',
    permissions: new Set(state.permissions),
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  readSettingsRow: async () => ({ metadata: null, portalConfig: null }),
  // The row lock: the change runs against the stubbed row, as the only writer.
  writeLockedSettings: async (
    _options: unknown,
    write: (tx: unknown, row: { metadata: null; portalConfig: null }) => Promise<unknown>
  ) => write({}, { metadata: null, portalConfig: null }),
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
  emailSwitchAuditActor: async () => ({ email: 'owner@acme.test', type: 'user' }),
}))
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: async (event: Record<string, unknown>) => {
    state.audits.push(event)
  },
}))

import { Route as ListRoute } from '../email/switches'
import { Route as PatchRoute } from '../email/switches.$purposeId'

type Handlers = Record<
  string,
  (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>
>
const list = (ListRoute.options.server as { handlers: Handlers }).handlers
const change = (PatchRoute.options.server as { handlers: Handlers }).handlers

const get = () =>
  list.GET({
    request: new Request('http://localhost/api/v1/settings/email/switches'),
    params: {},
  })
const patch = (purposeId: string, body: unknown) =>
  change.PATCH({
    request: new Request(`http://localhost/api/v1/settings/email/switches/${purposeId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    params: { purposeId },
  })

beforeEach(() => {
  state.scopes = null
  state.permissions = ['settings.manage']
  state.writes = []
  state.audits = []
})

describe('GET /settings/email/switches', () => {
  // Exercise each module and the moderation exception independently of the shared permission map.
  const owners = [
    ['feedback.new_comment', 'board.manage'],
    ['feedback.moderation_decision', 'settings.moderation'],
    ['support.new_message', 'channel_account.manage'],
    ['tickets.resolved', 'channel_account.manage'],
    ['changelog.new_entry', 'changelog.manage'],
    ['status.incident_or_maintenance', 'status_page.manage'],
  ] as const

  it.each(['settings.manage', ...new Set(owners.map(([, owner]) => owner))])(
    'reports which switches %s may change',
    async (permission) => {
      state.permissions = [permission]
      const response = await get()
      expect(response.status).toBe(200)
      const rows = (await response.json()).data as Array<{ id: string; canChange: boolean }>
      for (const [id, owner] of owners) {
        expect(rows.find((row) => row.id === id)?.canChange, id).toBe(
          permission === owner || permission === 'settings.manage'
        )
      }
    }
  )

  it('lists every email with whether the key may change it', async () => {
    state.permissions = ['changelog.manage']
    const response = await get()
    expect(response.status).toBe(200)
    const rows = (await response.json()).data as Array<{ id: string; canChange: boolean }>
    expect(rows).toHaveLength(37)
    expect(rows).toContainEqual(
      expect.objectContaining({ id: 'support.workflow_message', mode: 'switch', on: true })
    )
    expect(rows.find((r) => r.id === 'changelog.new_entry')?.canChange).toBe(true)
    expect(rows.find((r) => r.id === 'tickets.resolved')?.canChange).toBe(false)
  })

  it('lets a read-only key read, without claiming it can change anything', async () => {
    state.scopes = ['read:settings']
    const response = await get()
    expect(response.status).toBe(200)
    const rows = (await response.json()).data as Array<{ canChange: boolean }>
    expect(rows.some((r) => r.canChange)).toBe(false)
  })

  it('refuses a key without read:settings, and one with no switch permission', async () => {
    state.scopes = ['read:feedback']
    expect((await get()).status).toBe(403)
    state.scopes = null
    state.permissions = ['post.edit']
    expect((await get()).status).toBe(403)
  })
})

describe('PATCH /settings/email/switches/:purposeId', () => {
  it('turns an email off and answers with its new state', async () => {
    const response = await patch('tickets.resolved', { on: false })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({ id: 'tickets.resolved', on: false })
    expect(state.writes).toEqual([
      { key: 'emailSettings', value: { off: { 'tickets.resolved': true } } },
    ])
    expect(state.audits[0]).toMatchObject({
      event: 'email.switch.changed',
      actor: { email: 'owner@acme.test' },
      target: { id: 'tickets.resolved' },
    })
  })

  it("writes the changelog's own setting for the changelog email", async () => {
    state.permissions = ['changelog.manage']
    expect((await patch('changelog.new_entry', { on: false })).status).toBe(200)
    expect(state.writes).toEqual([{ changelog: { emailsDisabled: true } }])
  })

  it("refuses with 403 a key without the email's module permission", async () => {
    state.permissions = ['channel_account.manage']
    const response = await patch('changelog.new_entry', { on: false })
    expect(response.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it("refuses a scoped key that lacks the scope the module's permission maps to", async () => {
    state.permissions = ['changelog.manage']
    state.scopes = ['write:settings']
    expect((await patch('changelog.new_entry', { on: false })).status).toBe(403)
    state.scopes = ['write:settings', 'write:changelog']
    expect((await patch('changelog.new_entry', { on: false })).status).toBe(200)
  })

  it('refuses a locked email with 423 and an unknown one with 404', async () => {
    const locked = await patch('security.magic_link', { on: false })
    expect(locked.status).toBe(423)
    expect((await locked.json()).error.code).toBe('EMAIL_PURPOSE_LOCKED')
    expect((await patch('feedback.nope', { on: false })).status).toBe(404)
    expect(state.writes).toEqual([])
  })

  it('refuses a key without write:settings and a body without a boolean on', async () => {
    state.scopes = ['read:settings']
    expect((await patch('tickets.resolved', { on: false })).status).toBe(403)
    state.scopes = null
    expect((await patch('tickets.resolved', { on: 'no' })).status).toBe(400)
    expect((await patch('tickets.resolved', '[1]')).status).toBe(400)
    expect(state.writes).toEqual([])
  })
})
