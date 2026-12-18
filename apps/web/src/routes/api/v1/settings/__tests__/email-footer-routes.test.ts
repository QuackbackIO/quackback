/**
 * The email footer route's wire behaviour: scope and permission gates, the
 * status each refusal maps to and the body rules. The real domain module runs
 * over stubbed storage; its rules against Postgres are in email-footer.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  scopes: null as string[] | null,
  permissions: ['settings.manage'] as string[],
  metadata: null as string | null,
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
  readSettingsRow: async () => ({ metadata: state.metadata, portalConfig: null }),
  // The row lock: the change runs against the stubbed row, as the only writer.
  writeLockedSettings: async (
    _options: unknown,
    write: (tx: unknown, row: { metadata: string | null; portalConfig: null }) => Promise<unknown>
  ) => write({}, { metadata: state.metadata, portalConfig: null }),
  writeMetadataKey: async (key: string, value: (stored: string | null) => unknown) => {
    state.writes.push({ key, value: value(state.metadata) })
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

import { Route } from '../email/footer'

type Handlers = Record<string, (ctx: { request: Request }) => Promise<Response>>
const handlers = (Route.options.server as { handlers: Handlers }).handlers

const URL = 'http://localhost/api/v1/settings/email/footer'
const get = () => handlers.GET({ request: new Request(URL) })
const patch = (body: unknown) =>
  handlers.PATCH({
    request: new Request(URL, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  })

beforeEach(() => {
  state.scopes = null
  state.permissions = ['settings.manage']
  state.metadata = null
  state.writes = []
  state.audits = []
})

describe('GET /settings/email/footer', () => {
  it('answers with the footer, empty when there is none', async () => {
    const empty = await get()
    expect(empty.status).toBe(200)
    expect((await empty.json()).data).toEqual({ footer: '' })

    state.metadata = JSON.stringify({ emailSettings: { footer: 'Acme Ltd' } })
    expect((await (await get()).json()).data).toEqual({ footer: 'Acme Ltd' })
  })

  it('lets a read-only key read', async () => {
    state.scopes = ['read:settings']
    expect((await get()).status).toBe(200)
  })

  it('refuses a key without read:settings and one without settings.manage', async () => {
    state.scopes = ['read:feedback']
    expect((await get()).status).toBe(403)
    state.scopes = null
    state.permissions = ['board.manage', 'changelog.manage']
    expect((await get()).status).toBe(403)
  })
})

describe('PATCH /settings/email/footer', () => {
  it('sets the footer, answers with it and audits the change', async () => {
    const response = await patch({ footer: '  Acme Ltd\n20 Station Road ' })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ footer: 'Acme Ltd\n20 Station Road' })
    expect(state.writes).toEqual([
      { key: 'emailSettings', value: { footer: 'Acme Ltd\n20 Station Road' } },
    ])
    expect(state.audits[0]).toMatchObject({
      event: 'email.footer.changed',
      actor: { email: 'owner@acme.test' },
      after: { footer: 'Acme Ltd\n20 Station Road' },
    })
  })

  it('refuses a key without settings.manage with 403, writing nothing', async () => {
    state.permissions = ['board.manage', 'changelog.manage', 'channel_account.manage']
    expect((await patch({ footer: 'Acme Ltd' })).status).toBe(403)
    expect(state.writes).toEqual([])
    expect(state.audits).toEqual([])
  })

  it('refuses a scoped key without write:settings', async () => {
    state.scopes = ['read:settings']
    expect((await patch({ footer: 'Acme Ltd' })).status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses text over the cap with 400 and a body without text', async () => {
    const tooLong = await patch({ footer: 'x'.repeat(301) })
    expect(tooLong.status).toBe(400)
    expect((await tooLong.json()).error.message).toContain('the most is 300')
    expect((await patch({ footer: 7 })).status).toBe(400)
    expect((await patch({})).status).toBe(400)
    expect((await patch('not json')).status).toBe(400)
    expect(state.writes).toEqual([])
  })
})
