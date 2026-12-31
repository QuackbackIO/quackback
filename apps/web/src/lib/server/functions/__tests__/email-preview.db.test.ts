// @vitest-environment node
/**
 * Email previews and test sends from an email's sheet (Settings > Email).
 * Real server-function handlers, the real email package and sink, and the real
 * settings, user, rate-bucket and email log rows (rolled back); only the
 * session is stubbed. Test sends are rendered through the real sender and stop
 * at the package's send scope, which records where each would go, so every
 * refusal and the recipient rule run without a mail server; one block
 * delivers over real SMTP to the local mail catcher, where one runs. Each
 * test's person has an address of their own, so every message found is the
 * test's.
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
  /** Deliver test sends for real (to the mail catcher) instead of stopping at the scope. */
  deliver: false,
  /** Where each test send was addressed, as the send scope was given it. */
  testSentTo: [] as string[],
  /** The rate bucket's store fails (count null). */
  bucketFails: false,
  warns: [] as unknown[][],
}))

// The send scope: record the address a test goes to; without `deliver`, render
// it through the real sender (as a preview) instead of handing it to SMTP.
vi.mock('@quackback/email/preview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@quackback/email/preview')>()
  return {
    ...real,
    sendTestEmail: async <T>(to: string, send: () => Promise<T>) => {
      h.testSentTo.push(to)
      if (h.deliver) return real.sendTestEmail(to as never, send)
      const rendered = await real.previewEmail(send)
      return { result: { sent: true } as T, subject: rendered.subject }
    },
  }
})
vi.mock('@/lib/server/utils/rate-bucket', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/server/utils/rate-bucket')>()
  return {
    ...real,
    incrementBucket: async (spec: Parameters<typeof real.incrementBucket>[0]) =>
      h.bucketFails ? { count: null } : real.incrementBucket(spec),
  }
})
// The preview module's log: its warnings are recorded as well as written.
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/server/logger')>()
  const child = real.logger.child.bind(real.logger)
  real.logger.child = ((bindings: Record<string, unknown>) => {
    const c = child(bindings)
    if (bindings.component === 'email-preview') {
      const warn = c.warn.bind(c)
      c.warn = ((...args: unknown[]) => {
        h.warns.push(args)
        return (warn as (...a: unknown[]) => void)(...args)
      }) as typeof c.warn
    }
    return c
  }) as unknown as typeof real.logger.child
  return real
})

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

/** The sink writes after the send returns; wait for at least `expected` rows. */
async function logRows(expected: number) {
  for (let i = 0; i < 50; i++) {
    const rows = await testDb.select().from(emailLog)
    if (rows.length >= expected) return rows
    await new Promise((r) => setTimeout(r, 20))
  }
  return testDb.select().from(emailLog)
}

/** Nothing was sent or logged: give a stray sink write time to land, then look. */
async function expectNothingSent() {
  await new Promise((r) => setTimeout(r, 250))
  expect(await testDb.select().from(emailLog)).toEqual([])
  if (mailpitUp) expect(await mailTo(h.email)).toEqual([])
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
    h.deliver = false
    h.testSentTo = []
    h.bucketFails = false
    h.warns = []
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
      await expectNothingSent()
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
      await expectNothingSent()
    })

    it('refuses a teammate who cannot open the Emails tab', async () => {
      h.permissions = ['post.set_status']
      await expect(preview({ purposeId: 'feedback.new_comment' })).rejects.toThrow(/Access denied/)
    })

    it('lets a changelog manager preview the changelog email, with its From', async () => {
      h.permissions = ['changelog.manage']
      const out = await preview({ purposeId: 'changelog.new_entry' })
      expect(out.subject).toContain('CSV export and faster search')
      expect(out.from).toContain('noreply@example.test')
    })

    it('shows a changelog manager a support email without its From, which they cannot read', async () => {
      h.permissions = ['changelog.manage']
      for (const purposeId of ['support.closing_message', 'tickets.assigned']) {
        const out = await preview({ purposeId })
        expect(out.subject.trim(), purposeId).not.toBe('')
        expect(out.from, purposeId).toBeNull()
      }
    })

    it('shows the From of a support email to whoever runs the support inbox', async () => {
      h.permissions = ['channel_account.manage']
      const out = await preview({ purposeId: 'support.closing_message' })
      expect(out.from).toContain('noreply@example.test')
    })

    it('refuses an email or template the registry does not have', async () => {
      await expect(preview({ purposeId: 'nope.not_real' })).rejects.toThrow(/No email/)
      await expect(
        preview({ purposeId: 'feedback.new_comment', templateIndex: 1 })
      ).rejects.toThrow(/no template/)
    })
  })

  describe('sendEmailTestFn', () => {
    it("sends to the signed-in person's own address only, whatever the call carries", async () => {
      const out = await sendTest({
        purposeId: 'changelog.new_entry',
        // Not in the schema: a typed address is never where a test goes.
        to: `someone-else-${h.userId}@evil.test`,
      })
      expect(out).toMatchObject({ ok: true, to: h.email })
      expect((out as { subject: string }).subject).toContain('CSV export')
      expect(h.testSentTo).toEqual([h.email])
    })

    it('refuses the eleventh test in an hour', async () => {
      for (let i = 0; i < 10; i++) {
        expect((await sendTest({ purposeId: 'feedback.mention' })).ok, `send ${i + 1}`).toBe(true)
      }
      expect(await sendTest({ purposeId: 'feedback.mention' })).toEqual({
        ok: false,
        code: 'RATE_LIMITED',
      })
      expect(h.testSentTo).toHaveLength(10)
    })

    it('lets the test through, and says so, when the rate store cannot be read', async () => {
      h.bucketFails = true
      expect((await sendTest({ purposeId: 'feedback.mention' })).ok).toBe(true)
      expect(h.warns.map((args) => args[args.length - 1])).toContain(
        'email test rate limit unreadable; letting the test through'
      )
    })

    it('refuses when no sending address is configured', async () => {
      delete process.env.EMAIL_SMTP_HOST
      expect(await sendTest({ purposeId: 'feedback.new_comment' })).toEqual({
        ok: false,
        code: 'EMAIL_NOT_CONFIGURED',
      })
      expect(h.testSentTo).toEqual([])
      await expectNothingSent()
    })

    it('refuses a teammate who cannot open the Emails tab', async () => {
      h.permissions = []
      await expect(sendTest({ purposeId: 'feedback.new_comment' })).rejects.toThrow(/Access denied/)
      expect(h.testSentTo).toEqual([])
    })

    it('refuses a test of an email the teammate cannot switch', async () => {
      h.permissions = ['changelog.manage']
      for (const purposeId of ['support.closing_message', 'feedback.new_comment']) {
        expect(await sendTest({ purposeId }), purposeId).toEqual({ ok: false, code: 'FORBIDDEN' })
      }
      expect(h.testSentTo).toEqual([])
      expect((await sendTest({ purposeId: 'changelog.new_entry' })).ok).toBe(true)
      expect(h.testSentTo).toEqual([h.email])
    })

    it('keeps tests of always-sent emails to settings managers', async () => {
      h.permissions = ['channel_account.manage', 'changelog.manage', 'board.manage']
      for (const purposeId of ['security.magic_link', 'support.team_reply']) {
        expect(await sendTest({ purposeId }), purposeId).toEqual({ ok: false, code: 'FORBIDDEN' })
      }
      h.permissions = ['settings.manage']
      expect((await sendTest({ purposeId: 'security.magic_link' })).ok).toBe(true)
    })
  })

  // Real delivery over SMTP to the local mail catcher, so only where one runs.
  describe.skipIf(!mailpitUp)('sendEmailTestFn delivering', () => {
    beforeEach(() => {
      h.deliver = true
    })

    it('arrives at the signed-in person only, logged as a test, not billable, not metered', async () => {
      const before = await emailsSentThisMonth()
      const out = await sendTest({ purposeId: 'changelog.new_entry' })
      expect(out).toMatchObject({ ok: true, to: h.email })
      expect(await mailTo(h.email)).toEqual([
        { to: h.email, subject: expect.stringContaining('CSV export') },
      ])
      const rows = await logRows(1)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        emailType: 'TemplateTest',
        status: 'sent',
        billable: false,
        purpose: null,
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
  })
})
