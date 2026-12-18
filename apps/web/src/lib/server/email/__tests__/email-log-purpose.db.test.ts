/**
 * The outbound email log keeps why each email was sent. Real database, real
 * sink: the entry the email package hands over is written as a row.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { EmailLogSink, EmailLogSinkEntry } from '@quackback/email'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { emailLog, eq } from '@/lib/server/db'

const captured = vi.hoisted(() => ({ sink: null as EmailLogSink | null }))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@quackback/email', async (original) => ({
  ...(await original<typeof import('@quackback/email')>()),
  setEmailLogSink: (sink: EmailLogSink | null) => {
    captured.sink = sink
  },
}))

import { ensureEmailLogSink } from '../email-log.sink'

const fixture = await createDbTestFixture()
afterAll(fixture.close)

async function purposeOf(address: string): Promise<string | null | undefined> {
  const [row] = await testDb
    .select({ purpose: emailLog.purpose })
    .from(emailLog)
    .where(eq(emailLog.address, address))
  return row ? row.purpose : undefined
}

function entry(to: string, purpose?: EmailLogSinkEntry['purpose']): EmailLogSinkEntry {
  return {
    direction: 'outbound',
    emailType: 'TicketEventEmail',
    provider: 'console',
    to,
    subject: 'We received your ticket',
    status: 'skipped',
    billable: false,
    ...(purpose === undefined ? {} : { purpose }),
  }
}

describe.skipIf(!fixture.available)('email log purpose (real DB)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())

  it('writes the purpose of an outbound send', async () => {
    ensureEmailLogSink()
    const to = `purpose-${randomUUID()}@example.com`
    await captured.sink!(entry(to, 'tickets.received'))
    await vi.waitFor(async () => expect(await purposeOf(to)).toBe('tickets.received'))
  })

  it('writes null for a send with no purpose', async () => {
    ensureEmailLogSink()
    const to = `raw-${randomUUID()}@example.com`
    await captured.sink!(entry(to))
    await vi.waitFor(async () => expect(await purposeOf(to)).toBeNull())
  })
})
