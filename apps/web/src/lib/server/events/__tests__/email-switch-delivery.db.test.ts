/**
 * A send queued before the workspace turned its email off does not go out:
 * the email hook's send reads the switch again and the email log records it
 * as skipped, with why. Real database, real email package, real sink and gate
 * (installed by ensureEmailLogSink); the console provider stands in for one.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { emailLog, eq, settings } from '@/lib/server/db'
import type { EventData } from '../types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { ensureEmailLogSink } = await import('@/lib/server/email/email-log.sink')
const { emailHook } = await import('../handlers/email')

const fixture = await createDbTestFixture()
afterAll(fixture.close)

const PROVIDER_ENV = [
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SMTP_HOST',
  'EMAIL_RESEND_API_KEY',
  'RESEND_API_KEY',
] as const
const savedEnv: Record<string, string | undefined> = {}

async function storeOff(...purposes: string[]) {
  const metadata = JSON.stringify({
    emailSettings: { off: Object.fromEntries(purposes.map((p) => [p, true])) },
  })
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set({ metadata })
  else
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${createId('user')}`, createdAt: new Date(), metadata })
  const { invalidateSettingsCache } = await import('@/lib/server/domains/settings/settings.helpers')
  await invalidateSettingsCache()
}

function resolvedEvent(): EventData {
  return {
    id: createId('event'),
    type: 'ticket.status_changed',
    timestamp: new Date().toISOString(),
    actor: { type: 'service', principalId: null },
    data: {},
  } as unknown as EventData
}

/** The queued job for one copy of the resolved email, as the target builder made it. */
function resolvedJob(purpose: 'tickets.resolved' | 'tickets.resolved_watching', to: string) {
  return {
    target: { email: to, unsubscribeUrl: '' },
    config: {
      kind: 'status_resolved',
      purpose,
      ticketLabel: '#7',
      title: 'Printer on fire',
      ctaUrl: 'https://acme.test/t/7',
      workspaceName: 'Acme',
      ...(purpose === 'tickets.resolved' ? { fromDisplayName: 'Acme' } : {}),
    },
  }
}

async function logOf(address: string) {
  const [row] = await testDb
    .select({ status: emailLog.status, error: emailLog.error, purpose: emailLog.purpose })
    .from(emailLog)
    .where(eq(emailLog.address, address))
  return row
}

describe.skipIf(!fixture.available)('the email switch at delivery (real DB)', () => {
  beforeEach(async () => {
    for (const key of PROVIDER_ENV) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    await fixture.begin()
    ensureEmailLogSink()
  })
  afterEach(async () => {
    await fixture.rollback()
    for (const key of PROVIDER_ENV) {
      if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key]
      else delete process.env[key]
    }
  })

  it('skips a queued send whose purpose is now off and logs it skipped with the reason', async () => {
    await storeOff('tickets.resolved')
    const customer = `customer-${randomUUID()}@example.com`
    const job = resolvedJob('tickets.resolved', customer)

    const result = await emailHook.run(resolvedEvent(), job.target, job.config)

    expect(result).toEqual({ success: true })
    await vi.waitFor(async () =>
      expect(await logOf(customer)).toEqual({
        status: 'skipped',
        error: 'workspace_off',
        purpose: 'tickets.resolved',
      })
    )
  })

  it('still sends the other copy of the same email', async () => {
    await storeOff('tickets.resolved')
    const watcher = `watcher-${randomUUID()}@example.com`
    const job = resolvedJob('tickets.resolved_watching', watcher)

    await emailHook.run(resolvedEvent(), job.target, job.config)

    // On the console rung a send that went ahead is a preview: skipped, with no reason.
    await vi.waitFor(async () =>
      expect(await logOf(watcher)).toEqual({
        status: 'skipped',
        error: null,
        purpose: 'tickets.resolved_watching',
      })
    )
  })
})
