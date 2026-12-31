/**
 * Workspace email switches against the real settings row (rolled back): the
 * gate, the sparse `emailSettings.off` map, the four switches that keep their
 * own storage, and who may change which switch.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { auditLog, desc, eq, settings, sql } from '@/lib/server/db'
import { ForbiddenError, LockedError, NotFoundError } from '@/lib/shared/errors'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { isEmailPurposeOn, listEmailSwitches, setEmailPurposeOn, resolveEmailSwitches } =
  await import('../settings.email-switches')
const { getChangelogSettings, updateChangelogSettings } = await import('../settings.changelog')
const { getStatusSettings, updateStatusSettings } = await import('../settings.status')
const { getEmailAutoAck, updateEmailAutoAck } = await import('../settings.email-auto-ack')
const { getPortalConfig, updatePortalConfig } = await import('../settings.service')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT metadata, portal_config FROM settings LIMIT 0`)
  },
})

async function freshSettingsRow(values: {
  metadata?: string | null
  portalConfig?: string | null
}) {
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  const next = { metadata: null, portalConfig: null, ...values }
  if (row) await testDb.update(settings).set(next)
  else
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${createId('user')}`, createdAt: new Date(), ...next })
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

describe('resolveEmailSwitches defaults', () => {
  it('is on for every purpose but the automatic reply, which starts off', () => {
    const on = resolveEmailSwitches({ metadata: null, portalConfig: null })
    expect(on['feedback.new_comment']).toBe(true)
    expect(on['changelog.new_entry']).toBe(true)
    expect(on['feedback.moderation_decision']).toBe(true)
    expect(on['support.automatic_reply']).toBe(false)
    expect(on['support.workflow_message']).toBe(true)
    expect(on['security.magic_link']).toBe(true)
  })

  it('never reads the off map for a locked or adapted purpose', () => {
    const metadata = JSON.stringify({
      emailSettings: {
        off: { 'support.team_reply': true, 'changelog.new_entry': true, 'tickets.reply': true },
      },
    })
    const on = resolveEmailSwitches({ metadata, portalConfig: null })
    expect(on['support.team_reply']).toBe(true)
    expect(on['changelog.new_entry']).toBe(true)
    expect(on['tickets.reply']).toBe(false)
  })
})

describe.skipIf(!fixture.available)('workspace email switches', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('the gate', () => {
    it('is on until the workspace turns a purpose off, then off, then on again', async () => {
      await freshSettingsRow({ metadata: JSON.stringify({ other: { keep: 1 } }) })
      expect(await isEmailPurposeOn('feedback.new_comment')).toBe(true)

      await setEmailPurposeOn(admin, { purposeId: 'feedback.new_comment', on: false })
      expect(await isEmailPurposeOn('feedback.new_comment')).toBe(false)
      expect(await isEmailPurposeOn('feedback.status_update')).toBe(true)
      expect(await storedMetadata()).toEqual({
        other: { keep: 1 },
        emailSettings: { off: { 'feedback.new_comment': true } },
      })

      await setEmailPurposeOn(admin, { purposeId: 'feedback.new_comment', on: true })
      expect(await isEmailPurposeOn('feedback.new_comment')).toBe(true)
      // Sparse: turning it back on removes the key rather than storing false.
      expect(await storedMetadata()).toEqual({ other: { keep: 1 }, emailSettings: { off: {} } })
    })

    it('is always on for a locked purpose, whatever is stored', async () => {
      await freshSettingsRow({
        metadata: JSON.stringify({ emailSettings: { off: { 'security.magic_link': true } } }),
      })
      expect(await isEmailPurposeOn('security.magic_link')).toBe(true)
      expect(await isEmailPurposeOn('support.rating_request')).toBe(true)
      expect(await isEmailPurposeOn(null)).toBe(true)
    })
  })

  describe('the four switches that keep their own storage', () => {
    it('changelog.new_entry is changelog emailsDisabled, inverted, both ways', async () => {
      await freshSettingsRow({})
      await setEmailPurposeOn(admin, { purposeId: 'changelog.new_entry', on: false })
      expect((await getChangelogSettings()).emailsDisabled).toBe(true)
      expect(await isEmailPurposeOn('changelog.new_entry')).toBe(false)
      expect((await storedMetadata()).emailSettings).toBeUndefined()

      await updateChangelogSettings({ emailsDisabled: false })
      expect(await isEmailPurposeOn('changelog.new_entry')).toBe(true)
    })

    it('status.incident_or_maintenance is status emailsDisabled, inverted, both ways', async () => {
      await freshSettingsRow({})
      await setEmailPurposeOn(admin, { purposeId: 'status.incident_or_maintenance', on: false })
      expect((await getStatusSettings()).emailsDisabled).toBe(true)
      expect((await getStatusSettings()).enabled).toBe(false)

      await updateStatusSettings({ emailsDisabled: false })
      expect(await isEmailPurposeOn('status.incident_or_maintenance')).toBe(true)
    })

    it('feedback.moderation_decision is moderationDefault.emailDecisions, keeping the rest', async () => {
      await freshSettingsRow({})
      await updatePortalConfig({
        moderationDefault: { requireApproval: 'anonymous', holdLinks: true },
      })
      await setEmailPurposeOn(admin, { purposeId: 'feedback.moderation_decision', on: false })
      const { moderationDefault } = await getPortalConfig('fresh')
      expect(moderationDefault).toMatchObject({
        requireApproval: 'anonymous',
        holdLinks: true,
        emailDecisions: false,
      })
      expect(await isEmailPurposeOn('feedback.moderation_decision')).toBe(false)

      await updatePortalConfig({
        moderationDefault: { requireApproval: 'all', emailDecisions: true },
      })
      expect(await isEmailPurposeOn('feedback.moderation_decision')).toBe(true)
    })

    it('a moderation default saved without emailDecisions keeps the switch off', async () => {
      await freshSettingsRow({})
      await setEmailPurposeOn(admin, { purposeId: 'feedback.moderation_decision', on: false })
      // The Settings > Moderation save sends only what its form holds.
      await updatePortalConfig({ moderationDefault: { requireApproval: 'all' } })
      expect(await isEmailPurposeOn('feedback.moderation_decision')).toBe(false)
    })

    it('support.automatic_reply is the auto-ack setting and starts off', async () => {
      await freshSettingsRow({})
      expect(await isEmailPurposeOn('support.automatic_reply')).toBe(false)
      await setEmailPurposeOn(caller(PERMISSIONS.CHANNEL_ACCOUNT_MANAGE), {
        purposeId: 'support.automatic_reply',
        on: true,
      })
      expect((await getEmailAutoAck()).enabled).toBe(true)
      expect(await isEmailPurposeOn('support.automatic_reply')).toBe(true)

      await updateEmailAutoAck({ enabled: false })
      expect(await isEmailPurposeOn('support.automatic_reply')).toBe(false)
    })
  })

  describe('who may change which switch', () => {
    it('lets a support lead change support and tickets emails but not the changelog', async () => {
      await freshSettingsRow({})
      const lead = caller(PERMISSIONS.CHANNEL_ACCOUNT_MANAGE)
      await setEmailPurposeOn(lead, { purposeId: 'tickets.resolved', on: false })
      await expect(
        setEmailPurposeOn(lead, { purposeId: 'changelog.new_entry', on: false })
      ).rejects.toBeInstanceOf(ForbiddenError)
      expect(await isEmailPurposeOn('changelog.new_entry')).toBe(true)
    })

    it('lets a changelog manager change the changelog email and nothing else', async () => {
      await freshSettingsRow({})
      const writer = caller(PERMISSIONS.CHANGELOG_MANAGE)
      await setEmailPurposeOn(writer, { purposeId: 'changelog.new_entry', on: false })
      expect(await isEmailPurposeOn('changelog.new_entry')).toBe(false)
      await expect(
        setEmailPurposeOn(writer, { purposeId: 'feedback.new_comment', on: false })
      ).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('guards moderation decisions with settings.moderation, not board.manage', async () => {
      await freshSettingsRow({})
      await expect(
        setEmailPurposeOn(caller(PERMISSIONS.BOARD_MANAGE), {
          purposeId: 'feedback.moderation_decision',
          on: false,
        })
      ).rejects.toBeInstanceOf(ForbiddenError)
      await setEmailPurposeOn(caller(PERMISSIONS.SETTINGS_MODERATION), {
        purposeId: 'feedback.moderation_decision',
        on: false,
      })
      await setEmailPurposeOn(caller(PERMISSIONS.BOARD_MANAGE), {
        purposeId: 'feedback.new_comment',
        on: false,
      })
      await setEmailPurposeOn(caller(PERMISSIONS.STATUS_PAGE_MANAGE), {
        purposeId: 'status.incident_or_maintenance',
        on: false,
      })
    })

    it('refuses a locked purpose, even for settings.manage, and an unknown one', async () => {
      await freshSettingsRow({})
      await expect(
        setEmailPurposeOn(admin, { purposeId: 'security.magic_link', on: false })
      ).rejects.toBeInstanceOf(LockedError)
      await expect(
        setEmailPurposeOn(admin, { purposeId: 'support.team_reply', on: false })
      ).rejects.toBeInstanceOf(LockedError)
      await expect(
        setEmailPurposeOn(admin, { purposeId: 'feedback.nope', on: false })
      ).rejects.toBeInstanceOf(NotFoundError)
      expect((await storedMetadata()).emailSettings).toBeUndefined()
    })

    it('lists every purpose with what the caller may change, and refuses a caller with none', async () => {
      await freshSettingsRow({})
      await setEmailPurposeOn(admin, { purposeId: 'tickets.resolved', on: false })
      const rows = await listEmailSwitches(caller(PERMISSIONS.CHANGELOG_MANAGE))
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
      expect(rows).toHaveLength(37)
      expect(rows).toContainEqual(
        expect.objectContaining({ id: 'support.workflow_message', mode: 'switch', on: true })
      )
      expect(byId['changelog.new_entry']).toMatchObject({ on: true, canChange: true })
      expect(byId['tickets.resolved']).toMatchObject({
        module: 'tickets',
        audience: 'customers',
        mode: 'switch',
        on: false,
        canChange: false,
      })
      expect(byId['security.magic_link']).toMatchObject({ mode: 'always', canChange: false })
      expect(
        (await listEmailSwitches(admin)).filter((r) => r.canChange).map((r) => r.id)
      ).toHaveLength(rows.filter((r) => r.mode === 'switch').length)
      await expect(listEmailSwitches(caller(PERMISSIONS.POST_EDIT))).rejects.toBeInstanceOf(
        ForbiddenError
      )
    })
  })

  it('audits each change, and records nothing when the state does not change', async () => {
    await freshSettingsRow({})
    await setEmailPurposeOn(admin, { purposeId: 'feedback.mention', on: false })
    await setEmailPurposeOn(admin, { purposeId: 'feedback.mention', on: false })
    const rows = await testDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.eventType, 'email.switch.changed'))
      .orderBy(desc(auditLog.occurredAt))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      targetType: 'email_purpose',
      targetId: 'feedback.mention',
      actorEmail: 'lead@acme.test',
    })
  })
})
