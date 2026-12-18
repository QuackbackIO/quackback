/**
 * The email switch server functions: the session's permissions reach the
 * domain as the caller, a teammate with none of the switch permissions is
 * refused before anything is read, and a locked purpose is refused with a
 * typed error. The domain module's own rules are covered against Postgres
 * (email-switches.db.test.ts); here it runs for real over stubbed storage.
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
  requireAuth: async () => ({
    scope: 'dashboard',
    permissions: h.permissions,
    user: { id: 'user_1', email: 'lead@acme.test' },
    principal: { role: 'member', type: 'user' },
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
    h.writes.push({ key, value: value(null) })
  },
}))
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: async (event: Record<string, unknown>) => {
    h.audits.push(event)
  },
}))

await import('../email-switches')
const getEmailSwitchesFn = h.handlers.get(0)!
const setEmailPurposeOnFn = h.handlers.get(1)!

beforeEach(() => {
  h.permissions = []
  h.writes = []
  h.audits = []
})

describe('getEmailSwitchesFn', () => {
  it("lists every email with what this teammate's permissions may change", async () => {
    h.permissions = ['channel_account.manage']
    const rows = (await getEmailSwitchesFn({})) as Array<{ id: string; canChange: boolean }>
    const changeable = rows.filter((r) => r.canChange).map((r) => r.id)
    expect(changeable).toContain('tickets.resolved')
    expect(changeable).toContain('support.automatic_reply')
    expect(changeable).not.toContain('changelog.new_entry')
  })

  it('refuses a teammate who can change none of them', async () => {
    h.permissions = ['post.edit']
    await expect(getEmailSwitchesFn({})).rejects.toThrow(/Access denied/)
  })
})

describe('setEmailPurposeOnFn', () => {
  it('turns an email off as the signed-in teammate and audits it', async () => {
    h.permissions = ['board.manage']
    const row = await setEmailPurposeOnFn({
      data: { purposeId: 'feedback.new_comment', on: false },
    })
    expect(row).toMatchObject({ id: 'feedback.new_comment', on: false })
    expect(h.writes).toEqual([
      { key: 'emailSettings', value: { off: { 'feedback.new_comment': true } } },
    ])
    expect(h.audits[0]).toMatchObject({
      event: 'email.switch.changed',
      actor: { email: 'lead@acme.test' },
    })
  })

  it("refuses another module's email", async () => {
    h.permissions = ['board.manage']
    await expect(
      setEmailPurposeOnFn({ data: { purposeId: 'tickets.resolved', on: false } })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(h.writes).toEqual([])
  })

  it('refuses a locked email with a typed error', async () => {
    h.permissions = ['settings.manage']
    await expect(
      setEmailPurposeOnFn({ data: { purposeId: 'security.password_reset', on: false } })
    ).rejects.toMatchObject({ code: 'EMAIL_PURPOSE_LOCKED', statusCode: 423 })
  })
})
