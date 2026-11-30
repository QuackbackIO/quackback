// @vitest-environment node
/**
 * Email previews and test sends from an email's sheet (Settings > Email).
 * Real server-function handlers, the real email package and sink, and the real
 * settings, user, rate-bucket and email log rows (rolled back); test sends go
 * over real SMTP to the local mail catcher (skipped where none runs); only the
 * session is stubbed. Each test's
 * person has an address of their own, so every message found is the test's.
 *
 * A preview renders the real sender on sample content in the workspace's name
 * and sends and logs nothing. A test goes to the signed-in person's own
 * address only, ten an hour, logged as a test that is never billable and never
 * counted on the email meter.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { EMAIL_PURPOSES } from '@quackback/email/purposes'
import { emailLog, settings, sql, user } from '@/lib/server/db'

const h = vi.hoisted(() => ({
  userId: '',
  principalId: '',
  email: '',
  permissions: [] as string[],
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// A server function is its handler here, called with `{ data }`.
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      middleware: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: async () => ({
    scope: 'dashboard',
    permissions: h.permissions,
    user: { id: h.userId, email: h.email, name: 'Avery Admin' },
    principal: { id: h.principalId, role: 'admin', type: 'user' },
    settings: { id: 'workspace_01', slug: 'acme', name: 'Acme Preview', logoKey: null },
  }),
}))

type Fn = (args: { data: unknown }) => Promise<unknown>
const fns = (await import('../email-preview')) as unknown as Record<string, Fn>
const { ensureEmailLogSink } = await import('@/lib/server/email/email-log.sink')
const { emailsSentThisMonth } = await import('@/lib/server/email/email-budget')
ensureEmailLogSink()

const MAILPIT = process.env.MAILPIT_API_URL ?? 'http://localhost:8025'
const mailpitUp = await fetch(`${MAILPIT}/api/v1/info`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.ok)
  .catch(() => false)

/** What reached `address` in the mail catcher. */
async function mailTo(address: string): Promise<Array<{ to: string; subject: string }>> {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`)
  const body = (await res.json()) as {
    messages: Array<{ To: Array<{ Address: string }>; Subject: string }>
  }
  return body.messages.map((m) => ({
    to: m.To.map((t) => t.Address).join(','),
    subject: m.Subject,
  }))
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT purpose FROM email_log LIMIT 0`)
  },
})

interface Preview {
  subject: string
  html: string
  text: string
  from: string | null
}
type TestResult = { ok: true; to: string; subject: string } | { ok: false; code: string }

const preview = (data: unknown) => fns.renderEmailPreviewFn({ data }) as Promise<Preview>
const sendTest = (data: unknown) => fns.sendEmailTestFn({ data }) as Promise<TestResult>

/** The sink writes after the send returns; wait for the rows to land. */
async function logRows(expected: number) {
  for (let i = 0; i < 50; i++) {
    const rows = await testDb.select().from(emailLog)
    if (rows.length >= expected) return rows
    await new Promise((r) => setTimeout(r, 20))
  }
  return testDb.select().from(emailLog)
}

const ENV = [
  'EMAIL_SMTP_HOST',
  'EMAIL_SMTP_PORT',
  'EMAIL_SMTP_USER',
  'EMAIL_SMTP_PASS',
  'EMAIL_FROM',
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SES_SECRET_ACCESS_KEY',
  'EMAIL_RESEND_API_KEY',
  'RESEND_API_KEY',
]
const savedEnv: Record<string, string | undefined> = {}

describe.skipIf(!fixture.available)('email preview and test send', () => {
  beforeEach(async () => {
    await fixture.begin()
    for (const k of ENV) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    process.env.EMAIL_SMTP_HOST = process.env.MAILPIT_SMTP_HOST ?? 'localhost'
    process.env.EMAIL_SMTP_PORT = process.env.MAILPIT_SMTP_PORT ?? '1025'
    process.env.EMAIL_FROM = 'noreply@example.test'
    h.permissions = ['settings.manage']
    const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
    if (row) await testDb.update(settings).set({ name: 'Acme Preview' })
    else
      await testDb.insert(settings).values({
        name: 'Acme Preview',
        slug: `acme-${createId('user')}`,
        createdAt: new Date(),
      })
    await testDb.delete(emailLog)
    await testDb.execute(sql`DELETE FROM rate_bucket`)
    h.userId = createId('user')
    h.principalId = createId('principal')
    h.email = `avery-${h.userId}@acme.test`
    await testDb.insert(user).values({
      id: h.userId as never,
      name: 'Avery Admin',
      email: h.email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })
  afterEach(async () => {
    for (const k of ENV) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k]
      else delete process.env[k]
    }
    await fixture.rollback()
  })
  afterAll(fixture.close)

  describe('renderEmailPreviewFn', () => {
    it('renders the email in the workspace name and sends and logs nothing', async () => {
      const out = await preview({ purposeId: 'feedback.new_comment', locale: 'en' })
      expect(out.subject).toContain('Export reports as CSV')
      expect(out.html).toContain('Acme Preview')
      expect(out.text.trim()).not.toBe('')
      expect(out.from).toContain('noreply@example.test')
      // A send would have left a log row, sent or failed.
      expect(await logRows(0)).toEqual([])
    })

    it('renders the second template of a two-template email', async () => {
      const incident = await preview({ purposeId: 'status.incident_or_maintenance' })
      const maintenance = await preview({
        purposeId: 'status.incident_or_maintenance',
        templateIndex: 1,
      })
      expect(incident.subject).toContain('Slow page loads')
      expect(maintenance.subject).toContain('Database upgrade')
    })

    it('previews a locked sign-in email with a fake code', async () => {
      const out = await preview({ purposeId: 'security.magic_link', locale: 'en' })
      expect(out.subject).toContain('000000')
      expect(out.html).toContain('/email-preview/sample-link')
    })

    it('renders every email of every purpose right to left in Arabic', async () => {
      for (const purpose of EMAIL_PURPOSES) {
        for (let i = 0; i < purpose.templates.length; i++) {
          const out = await preview({ purposeId: purpose.id, templateIndex: i, locale: 'ar' })
          expect(out.html, `${purpose.id} #${i}`).toContain('dir="rtl"')
          expect(out.subject.trim(), `${purpose.id} #${i}`).not.toBe('')
        }
      }
      expect(await logRows(0)).toEqual([])
    })

    it('refuses a teammate who cannot open the Emails tab', async () => {
      h.permissions = ['post.set_status']
      await expect(preview({ purposeId: 'feedback.new_comment' })).rejects.toThrow(/Access denied/)
    })

    it('lets a changelog manager preview the changelog email', async () => {
      h.permissions = ['changelog.manage']
      const out = await preview({ purposeId: 'changelog.new_entry' })
      expect(out.subject).toContain('CSV export and faster search')
    })

    it('refuses an email or template the registry does not have', async () => {
      await expect(preview({ purposeId: 'nope.not_real' })).rejects.toThrow(/No email/)
      await expect(
        preview({ purposeId: 'feedback.new_comment', templateIndex: 1 })
      ).rejects.toThrow(/no template/)
    })
  })

  // Sends over real SMTP to the local mail catcher, so only where one runs.
  describe.skipIf(!mailpitUp)('sendEmailTestFn', () => {
    it('sends to the signed-in person only, logged as a test, not billable, not metered', async () => {
      const before = await emailsSentThisMonth()
      const out = await sendTest({
        purposeId: 'changelog.new_entry',
        // Not in the schema: a typed address is never where a test goes.
        to: `someone-else-${h.userId}@evil.test`,
      })
      expect(out).toMatchObject({ ok: true, to: h.email })
      expect(await mailTo(h.email)).toEqual([
        { to: h.email, subject: expect.stringContaining('CSV export') },
      ])
      expect(await mailTo(`someone-else-${h.userId}@evil.test`)).toEqual([])
      const rows = await logRows(1)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        emailType: 'TemplateTest',
        status: 'sent',
        billable: false,
        purpose: 'changelog.new_entry',
        address: h.email,
      })
      expect(await emailsSentThisMonth()).toBe(before)
    })

    it('sends a test of an email the workspace turned off', async () => {
      const { setEmailPurposeOn } =
        await import('@/lib/server/domains/settings/settings.email-switches')
      await setEmailPurposeOn(
        { holds: () => true, auditActor: { principalId: h.principalId } as never },
        { purposeId: 'feedback.new_comment', on: false }
      )
      const out = await sendTest({ purposeId: 'feedback.new_comment' })
      expect(out.ok).toBe(true)
      expect(await mailTo(h.email)).toHaveLength(1)
    })

    it('refuses the eleventh test in an hour', async () => {
      for (let i = 0; i < 10; i++) {
        expect((await sendTest({ purposeId: 'feedback.mention' })).ok).toBe(true)
      }
      expect(await sendTest({ purposeId: 'feedback.mention' })).toEqual({
        ok: false,
        code: 'RATE_LIMITED',
      })
      expect(await mailTo(h.email)).toHaveLength(10)
    })

    it('refuses when no sending address is configured', async () => {
      delete process.env.EMAIL_SMTP_HOST
      expect(await sendTest({ purposeId: 'feedback.new_comment' })).toEqual({
        ok: false,
        code: 'EMAIL_NOT_CONFIGURED',
      })
      expect(await mailTo(h.email)).toEqual([])
    })

    it('refuses a teammate who cannot open the Emails tab', async () => {
      h.permissions = []
      await expect(sendTest({ purposeId: 'feedback.new_comment' })).rejects.toThrow(/Access denied/)
      expect(await mailTo(h.email)).toEqual([])
    })
  })
})
