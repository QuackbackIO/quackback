/**
 * The email switch gate when the settings read fails: it sends (fail open) and
 * says so, and a locked purpose never reads settings at all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  reads: 0,
  fail: false,
  warn: vi.fn(),
  row: { metadata: null as string | null, portalConfig: null as string | null },
}))

vi.mock('../settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings.helpers')>()),
  deriveFromSettingsCached: async (
    _name: string,
    derive: (row: { metadata: string | null; portalConfig: string | null }) => unknown
  ) => {
    h.reads++
    if (h.fail) throw new Error('database unavailable')
    return derive(h.row)
  },
}))
vi.mock('@/lib/server/logger', () => {
  const child = () => ({ warn: h.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn(), child })
  return { logger: { child } }
})

const { isEmailPurposeOn } = await import('../settings.email-switches')

beforeEach(() => {
  h.reads = 0
  h.fail = false
  h.warn.mockReset()
  h.row = { metadata: null, portalConfig: null }
})

describe('isEmailPurposeOn', () => {
  it('reads the stored switch', async () => {
    h.row.metadata = JSON.stringify({ emailSettings: { off: { 'tickets.reply': true } } })
    expect(await isEmailPurposeOn('tickets.reply')).toBe(false)
    expect(await isEmailPurposeOn('tickets.assigned')).toBe(true)
  })

  it('sends when the settings read fails, and logs a warning', async () => {
    h.fail = true
    expect(await isEmailPurposeOn('tickets.reply')).toBe(true)
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.warn.mock.calls[0][0]).toMatchObject({ purpose: 'tickets.reply' })
  })

  it('keeps an email that is off by default off when the read fails (the automatic reply)', async () => {
    h.fail = true
    expect(await isEmailPurposeOn('support.automatic_reply')).toBe(false)
  })

  it('throws a retryable error for a subscriber broadcast when the read fails', async () => {
    h.fail = true
    await expect(isEmailPurposeOn('changelog.new_entry')).rejects.toMatchObject({
      code: 'EMAIL_SWITCH_UNREADABLE',
      status: 503,
    })
    await expect(isEmailPurposeOn('status.incident_or_maintenance')).rejects.toMatchObject({
      code: 'EMAIL_SWITCH_UNREADABLE',
    })
  })

  it('starts every switch where the registry says it starts', async () => {
    const { resolveEmailSwitches } = await import('../settings.email-switches')
    const { EMAIL_PURPOSES, emailPurposeDefaultOn } = await import('@quackback/email/purposes')
    const defaults = resolveEmailSwitches({ metadata: null, portalConfig: null })
    for (const p of EMAIL_PURPOSES.filter((p) => p.mode === 'switch'))
      expect([p.id, defaults[p.id]]).toEqual([p.id, emailPurposeDefaultOn(p.id)])
  })

  it('never reads settings for a locked purpose or none', async () => {
    h.fail = true
    expect(await isEmailPurposeOn('security.password_reset')).toBe(true)
    expect(await isEmailPurposeOn('support.rating_request')).toBe(true)
    expect(await isEmailPurposeOn('notices.onboarding_nudge')).toBe(true)
    expect(await isEmailPurposeOn(undefined)).toBe(true)
    expect(h.reads).toBe(0)
  })
})
