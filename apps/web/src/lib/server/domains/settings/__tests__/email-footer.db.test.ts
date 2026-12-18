/**
 * The workspace email footer against the real settings row (rolled back): one
 * plain text kept under `emailSettings.footer` beside the switches, trimmed and
 * capped, changed only by settings.manage and audited when it changes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { auditLog, desc, eq, settings, sql } from '@/lib/server/db'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { EMAIL_FOOTER_MAX_LENGTH } from '@/lib/shared/email-footer'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { getEmailFooter, setEmailFooter, resolveEmailFooter } =
  await import('../settings.email-footer')
const { setEmailPurposeOn } = await import('../settings.email-switches')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT metadata FROM settings LIMIT 0`)
  },
})

async function freshSettingsRow(metadata: string | null) {
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set({ metadata })
  else
    await testDb.insert(settings).values({
      name: 'Acme',
      slug: `acme-${createId('user')}`,
      createdAt: new Date(),
      metadata,
    })
}

function caller(...permissions: PermissionKey[]) {
  return {
    holds: (p: PermissionKey) => permissions.includes(p),
    auditActor: { email: 'lead@acme.test', role: 'member', type: 'user' as const },
  }
}

const admin = caller(PERMISSIONS.SETTINGS_MANAGE)

async function storedMetadata(): Promise<Record<string, unknown>> {
  const [row] = await testDb.select({ metadata: settings.metadata }).from(settings).limit(1)
  return JSON.parse(row.metadata ?? '{}')
}

async function footerAudits() {
  return testDb
    .select()
    .from(auditLog)
    .where(eq(auditLog.eventType, 'email.footer.changed'))
    .orderBy(desc(auditLog.occurredAt))
}

describe('resolveEmailFooter', () => {
  it('is empty when nothing is stored, or what is stored is not text', () => {
    expect(resolveEmailFooter(null)).toBe('')
    expect(resolveEmailFooter('not json')).toBe('')
    expect(resolveEmailFooter(JSON.stringify({ emailSettings: { off: {} } }))).toBe('')
    expect(resolveEmailFooter(JSON.stringify({ emailSettings: { footer: 7 } }))).toBe('')
  })

  it('reads the stored text', () => {
    const metadata = JSON.stringify({ emailSettings: { footer: 'Acme Ltd' } })
    expect(resolveEmailFooter(metadata)).toBe('Acme Ltd')
  })
})

describe.skipIf(!fixture.available)('workspace email footer', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('starts empty and stores a trimmed footer with its line breaks', async () => {
    await freshSettingsRow(null)
    expect(await getEmailFooter(admin)).toEqual({ footer: '' })

    const saved = await setEmailFooter(admin, { footer: '  Acme Ltd\r\n20 Station Road  \n' })
    expect(saved).toEqual({ footer: 'Acme Ltd\n20 Station Road' })
    expect(await getEmailFooter(admin)).toEqual({ footer: 'Acme Ltd\n20 Station Road' })
    expect(await storedMetadata()).toEqual({
      emailSettings: { footer: 'Acme Ltd\n20 Station Road' },
    })
  })

  it('keeps the switches and every other key beside it', async () => {
    await freshSettingsRow(JSON.stringify({ other: { keep: 1 } }))
    await setEmailPurposeOn(admin, { purposeId: 'feedback.new_comment', on: false })
    await setEmailFooter(admin, { footer: 'Acme Ltd' })
    expect(await storedMetadata()).toEqual({
      other: { keep: 1 },
      emailSettings: { off: { 'feedback.new_comment': true }, footer: 'Acme Ltd' },
    })

    // And a switch changed afterwards keeps the footer.
    await setEmailPurposeOn(admin, { purposeId: 'feedback.new_comment', on: true })
    expect(await getEmailFooter(admin)).toEqual({ footer: 'Acme Ltd' })
  })

  it('clears the footer by removing it, keeping the rest of emailSettings', async () => {
    await freshSettingsRow(
      JSON.stringify({
        emailSettings: { off: { 'feedback.new_comment': true }, footer: 'Acme Ltd' },
      })
    )
    expect(await setEmailFooter(admin, { footer: '  \n ' })).toEqual({ footer: '' })
    expect(await storedMetadata()).toEqual({
      emailSettings: { off: { 'feedback.new_comment': true } },
    })
  })

  it('accepts exactly the cap and refuses one more, leaving the old footer', async () => {
    await freshSettingsRow(null)
    expect(EMAIL_FOOTER_MAX_LENGTH).toBe(300)
    await setEmailFooter(admin, { footer: 'a'.repeat(300) })
    await expect(setEmailFooter(admin, { footer: 'b'.repeat(301) })).rejects.toBeInstanceOf(
      ValidationError
    )
    expect((await getEmailFooter(admin)).footer).toBe('a'.repeat(300))
  })

  it('counts the trimmed text, so padding never costs room', async () => {
    await freshSettingsRow(null)
    const saved = await setEmailFooter(admin, { footer: `  ${'a'.repeat(300)}  ` })
    expect(saved.footer).toHaveLength(300)
  })

  it('refuses a footer that is not text', async () => {
    await freshSettingsRow(null)
    await expect(setEmailFooter(admin, { footer: 12 as unknown as string })).rejects.toBeInstanceOf(
      ValidationError
    )
  })

  it('drops control characters but keeps text that looks like markup', async () => {
    await freshSettingsRow(null)
    const saved = await setEmailFooter(admin, { footer: 'a\u0000b <b>c</b> & d' })
    expect(saved.footer).toBe('ab <b>c</b> & d')
  })

  it('refuses a caller without settings.manage, writing and auditing nothing', async () => {
    await freshSettingsRow(null)
    const editor = caller(PERMISSIONS.BOARD_MANAGE, PERMISSIONS.CHANGELOG_MANAGE)
    await expect(setEmailFooter(editor, { footer: 'Acme Ltd' })).rejects.toBeInstanceOf(
      ForbiddenError
    )
    await expect(getEmailFooter(editor)).rejects.toBeInstanceOf(ForbiddenError)
    expect(await storedMetadata()).toEqual({})
    expect(await footerAudits()).toEqual([])
  })

  it('audits a change with the text before and after, and a no-op not at all', async () => {
    await freshSettingsRow(null)
    await setEmailFooter(admin, { footer: 'Acme Ltd' })
    await setEmailFooter(admin, { footer: ' Acme Ltd ' })
    expect(await footerAudits()).toHaveLength(1)

    await setEmailFooter(admin, { footer: '' })
    const rows = await footerAudits()
    expect(rows).toHaveLength(2)
    // One transaction, so the rows share a timestamp: find the clearing by content.
    expect(rows.find((r) => (r.afterValue as { footer: string }).footer === '')).toMatchObject({
      eventType: 'email.footer.changed',
      actorEmail: 'lead@acme.test',
      beforeValue: { footer: 'Acme Ltd' },
      afterValue: { footer: '' },
    })
  })
})
