/**
 * The email footer server functions: the session's permissions reach the
 * domain as the caller, and only settings.manage reads or changes the footer.
 * The domain module's own rules are covered against Postgres
 * (email-footer.db.test.ts); here it runs for real over stubbed storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (args: { data?: Record<string, unknown> }) => Promise<unknown>
const h = vi.hoisted(() => ({
  handlers: new Map<number, Handler>(),
  count: 0,
  permissions: [] as string[],
  writes: [] as unknown[],
  audits: [] as Array<Record<string, unknown>>,
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const index = h.count++
    const chain = {
      validator: () => chain,
      handler(fn: Handler) {
        h.handlers.set(index, fn)
        return chain
      },
    }
    return chain
  },
}))
vi.mock('../auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth-helpers')>()),
  requireAuth: async (options?: { permission?: string }) => {
    if (options?.permission && !h.permissions.includes(options.permission))
      throw new Error('Access denied')
    return {
      scope: 'dashboard',
      permissions: h.permissions,
      user: { id: 'user_1', email: 'lead@acme.test' },
      principal: { role: 'member', type: 'user' },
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
    h.writes.push({ key, value: value(null) })
  },
}))
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: async (event: Record<string, unknown>) => {
    h.audits.push(event)
  },
}))

await import('../email-footer')
const getEmailFooterFn = h.handlers.get(0)!
const setEmailFooterFn = h.handlers.get(1)!

beforeEach(() => {
  h.permissions = []
  h.writes = []
  h.audits = []
})

describe('getEmailFooterFn', () => {
  it('reads the footer for a teammate who may manage settings', async () => {
    h.permissions = ['settings.manage']
    expect(await getEmailFooterFn({})).toEqual({ footer: 'Acme Ltd' })
  })

  it('refuses a teammate who may only manage a module', async () => {
    h.permissions = ['board.manage', 'channel_account.manage']
    await expect(getEmailFooterFn({})).rejects.toThrow(/Access denied/)
  })
})

describe('setEmailFooterFn', () => {
  it('saves the footer as the signed-in teammate and audits it', async () => {
    h.permissions = ['settings.manage']
    expect(await setEmailFooterFn({ data: { footer: 'Acme Ltd\nLeeds' } })).toEqual({
      footer: 'Acme Ltd\nLeeds',
    })
    expect(h.writes).toEqual([{ key: 'emailSettings', value: { footer: 'Acme Ltd\nLeeds' } }])
    expect(h.audits[0]).toMatchObject({
      event: 'email.footer.changed',
      actor: { email: 'lead@acme.test' },
    })
  })

  it('refuses a teammate without settings.manage, writing nothing', async () => {
    h.permissions = ['board.manage', 'changelog.manage']
    await expect(setEmailFooterFn({ data: { footer: 'Acme Ltd' } })).rejects.toThrow(
      /Access denied/
    )
    expect(h.writes).toEqual([])
    expect(h.audits).toEqual([])
  })

  it('refuses a footer over the cap with a typed error', async () => {
    h.permissions = ['settings.manage']
    await expect(setEmailFooterFn({ data: { footer: 'x'.repeat(301) } })).rejects.toMatchObject({
      code: 'EMAIL_FOOTER_TOO_LONG',
    })
    expect(h.writes).toEqual([])
  })
})
