// @vitest-environment node
/**
 * The footer a workspace saved reaches the emails it sends: the real settings
 * row, the real branding resolver the workspace installs, and the real email
 * package rendering a real sender (no provider: it is a preview). Saving a new
 * footer shows on the very next email, and clearing it removes it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { settings, sql } from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const email = await import('@quackback/email')
const { previewEmail } = await import('@quackback/email/preview')
const { ensureEmailLogSink } = await import('../email-log.sink')
const { setEmailFooter } = await import('@/lib/server/domains/settings/settings.email-footer')
ensureEmailLogSink()

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT metadata FROM settings LIMIT 0`)
  },
})

const admin = {
  holds: (p: PermissionKey) => p === PERMISSIONS.SETTINGS_MANAGE,
  auditActor: { email: 'lead@acme.test', role: 'admin', type: 'user' as const },
}

const comment = () =>
  previewEmail(() =>
    email.sendNewCommentEmail({
      to: 'customer@example.test',
      postTitle: 'Dark mode',
      postUrl: 'https://acme.test/p/1',
      commenterName: 'Riley',
      commentPreview: 'We started on this today.',
      isTeamMember: true,
      workspaceName: 'Acme',
      unsubscribeUrl: 'https://acme.test/u',
    })
  )

describe.skipIf(!fixture.available)('workspace footer in sent emails', () => {
  beforeEach(async () => {
    await fixture.begin()
    const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
    if (row) await testDb.update(settings).set({ metadata: null })
    else
      await testDb.insert(settings).values({
        name: 'Acme',
        slug: `acme-${createId('user')}`,
        createdAt: new Date(),
      })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('shows a saved footer above the unsubscribe line and drops it when cleared', async () => {
    const before = await comment()
    expect(before.html).not.toContain('20 Station Road')

    await setEmailFooter(admin, { footer: 'Acme Ltd\n20 Station Road, Leeds' })
    const withFooter = await comment()
    expect(withFooter.html).toContain('Acme Ltd<br/>20 Station Road, Leeds')
    expect(withFooter.text).toContain('20 Station Road, Leeds')
    expect(withFooter.html.indexOf('20 Station Road')).toBeLessThan(
      withFooter.html.indexOf('https://acme.test/u')
    )

    await setEmailFooter(admin, { footer: '' })
    const cleared = await comment()
    expect(cleared.html).toBe(before.html)
  })
})
