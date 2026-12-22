/**
 * One generated contract per registry area, against real Postgres: read, dry
 * run, apply, undo, revision conflict and a locked field. A new area is covered by adding one case.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { auditLog, eq, principal, settings, user, slaPolicies } from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { SETTINGS_AREAS, type SettingsArea } from '@/lib/shared/settings-registry'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/domains/ai/translate-call', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: () => null,
}))
vi.mock('@/lib/server/config-file/managed-guard', () => ({
  assertNotManaged: async () => undefined,
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  // A settings writer must use its caller's transaction, even when it
  // calls through another service. The plain fixture would hide an escape.
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  invalidateSettingsCache: async () => undefined,
}))

import {
  SETTINGS_REGISTRY,
  changeSettingsArea,
  listSettingsAreas,
  readSettingsArea,
  undoSettingsReceipt,
  type SettingsCaller,
} from '../index'

const fixture = await createDbTestFixture()
let actor: Actor
let caller: SettingsCaller
const defaultPolicyId = createId('sla_policy')
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  const userId = createId('user')
  const principalId = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Acme', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  actor = {
    principalId,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(ALL_PERMISSIONS),
  }
  caller = { actor }
  await testDb
    .insert(slaPolicies)
    .values({ id: defaultPolicyId, name: 'Acme response target', firstResponseTargetSecs: 600 })
  await testDb.insert(settings).values({
    name: 'Acme',
    slug: `acme-${createId('workspace')}`,
    createdAt: new Date(),
    brandingConfig: '{}',
    widgetConfig: '{}',
    metadata: '{}',
    featureFlags: '{}',
    portalConfig: '{}',
  })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

/** A patch that changes the area, from the value it holds now. */
const PATCHES: Record<SettingsArea, (current: Record<string, unknown>) => Record<string, unknown>> =
  {
    branding: () => ({ themeMode: 'dark' }),
    portal: () => ({ displayName: 'Acme Team' }),
    office_hours: () => ({ timezone: 'Europe/London' }),
    messenger: (current) => ({ welcomeMessage: `${current.welcomeMessage}Hello there` }),
    modules: (current) => ({ helpCenter: !current.helpCenter }),
    routing: (current) => ({ enabled: !current.enabled }),
    email_ack: (current) => ({ enabled: !current.enabled }),
    auto_close: (current) => ({ enabled: !current.enabled }),
    close_spam: (current) => ({ enabled: !current.enabled }),
    default_sla: () => ({ policyId: defaultPolicyId }),
    status: (current) => ({ emailsDisabled: !current.emailsDisabled }),
    changelog: (current) => ({ emailsDisabled: !current.emailsDisabled }),
    help_center: () => ({
      homepageTitle: 'How to get in touch',
      headerLinks: [{ label: 'News', url: '/changelog' }],
      seo: { indexable: false },
    }),
    languages: (current) => ({
      glossary: [...(current.glossary as unknown[]), { term: 'Acme', translations: {} }],
    }),
  }

/** The path a case reads back to see its change landed. */
const CHANGED: Record<SettingsArea, string> = {
  branding: 'themeMode',
  portal: 'displayName',
  office_hours: 'timezone',
  messenger: 'welcomeMessage',
  modules: 'helpCenter',
  routing: 'enabled',
  email_ack: 'enabled',
  auto_close: 'enabled',
  close_spam: 'enabled',
  default_sla: 'policyId',
  status: 'emailsDisabled',
  changelog: 'emailsDisabled',
  help_center: 'homepageTitle',
  languages: 'glossary',
}

describe('every settings area keeps one contract', () => {
  // Compare with the permissions of the underlying workspace actions, independently
  // of the registry metadata that supplies both the list and the action gates.
  it.each([
    ['routing', PERMISSIONS.ROUTING_MANAGE],
    ['email_ack', PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    ['auto_close', PERMISSIONS.WORKFLOW_MANAGE],
    ['close_spam', PERMISSIONS.WORKFLOW_MANAGE],
    ['default_sla', PERMISSIONS.SLA_MANAGE],
    ['status', PERMISSIONS.STATUS_PAGE_MANAGE],
    ['help_center', PERMISSIONS.HELP_CENTER_MANAGE],
    ['modules', PERMISSIONS.SETTINGS_MANAGE],
  ] as const)(
    'uses the %s permission for listing, reading and changing the area',
    async (area, required) => {
      const allowed = { ...actor, permissions: new Set([required]) }
      const denied = {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((key) => key !== required)),
      }
      const read = await readSettingsArea(allowed, area)
      expect(read.gates.permission).toBe(required)
      expect(await listSettingsAreas(allowed)).toContainEqual(expect.objectContaining({ id: area }))
      expect((await listSettingsAreas(denied)).some((entry) => entry.id === area)).toBe(false)
      const patch = PATCHES[area](read.value)
      const change = { patch, expectedRevision: read.revision }
      await expect(readSettingsArea(denied, area)).rejects.toMatchObject({
        code: 'SETTINGS_PERMISSION_REQUIRED',
      })
      await expect(changeSettingsArea({ actor: denied }, area, change)).rejects.toMatchObject({
        code: 'SETTINGS_PERMISSION_REQUIRED',
      })
      await expect(changeSettingsArea({ actor: allowed }, area, change)).resolves.toMatchObject({
        status: 'applied',
      })
      const after = await readSettingsArea(allowed, area)
      await expect(
        changeSettingsArea({ actor: allowed }, area, {
          ...change,
          expectedRevision: after.revision,
        })
      ).resolves.toMatchObject({ status: 'noop' })
      expect((await readSettingsArea(allowed, area)).revision).toBe(after.revision)
      const events = await testDb
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(eq(auditLog.eventType, 'settings.applied'))
      expect(events).toHaveLength(1)
    }
  )

  it('requires a new module review if the status audience changed after reading', async () => {
    const read = await readSettingsArea(actor, 'modules')
    await testDb.update(settings).set({
      metadata: JSON.stringify({
        statusSettings: { audience: 'segments', allowedSegmentIds: [] },
      }),
    })
    const changed = await readSettingsArea(actor, 'modules')
    expect(changed.value).toEqual(read.value)
    expect(changed.revision).not.toBe(read.revision)
    await expect(
      changeSettingsArea(caller, 'modules', {
        patch: PATCHES.modules(read.value),
        expectedRevision: read.revision,
      })
    ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
  })

  it('covers each area the registry has', () => {
    expect(Object.keys(PATCHES).sort()).toEqual([...SETTINGS_AREAS].sort())
    expect(Object.keys(SETTINGS_REGISTRY).sort()).toEqual([...SETTINGS_AREAS].sort())
  })

  describe.each(SETTINGS_AREAS)('%s', (area) => {
    const entry = SETTINGS_REGISTRY[area]

    it('reads a value, a revision, locked fields and its gates', async () => {
      const read = await readSettingsArea(actor, area)
      expect(entry.readSchema.safeParse(read.value).success).toBe(true)
      expect(read.revision).toMatch(/^[0-9a-f]{32}$/)
      expect(read.locked).toEqual([])
      expect(read.gates).toEqual({ permission: entry.permission })
      expect(read.secrets).toEqual({})
      const listed = (await listSettingsAreas(actor)).find((a) => a.id === area)
      expect(listed).toMatchObject({ revision: read.revision })
    })

    it('previews a change without writing it', async () => {
      const read = await readSettingsArea(actor, area)
      const patch = PATCHES[area](read.value)
      const result = await changeSettingsArea(caller, area, { patch, dryRun: true })
      expect(result).toMatchObject({ status: 'dry_run', preview: { area } })
      expect(result.status === 'dry_run' && 'risk' in result.preview).toBe(false)
      expect(result.status === 'dry_run' && result.preview.changes.length).toBeGreaterThan(0)
      expect((await readSettingsArea(actor, area)).revision).toBe(read.revision)
    })

    it('applies a change at once, with a receipt, an audit event and an undo', async () => {
      const read = await readSettingsArea(actor, area)
      const patch = PATCHES[area](read.value)
      const result = await changeSettingsArea(caller, area, {
        patch,
        expectedRevision: read.revision,
      })
      const changed = CHANGED[area]
      if (result.status !== 'applied') throw new Error(`expected applied, got ${result.status}`)
      expect(result.receipt.id).toMatch(/^audit_/)
      expect(result.receipt.undoable).toBe(true)
      expect(result.receipt.changes.length).toBeGreaterThan(0)
      expect(result.receipt.after[changed]).not.toEqual(result.receipt.before[changed])
      const after = await readSettingsArea(actor, area)
      expect(after.value[changed]).toEqual(result.receipt.after[changed])
      expect(after.revision).toBe(result.receipt.revision)
      expect(after.revision).not.toBe(read.revision)
      const [event] = await testDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.id, result.receipt.id as never))
      expect(event).toMatchObject({ eventType: 'settings.applied', targetId: area })

      // Undo restores the value, and only once.
      const undone = await undoSettingsReceipt(caller, result.receipt.id)
      expect(undone).toMatchObject({ status: 'undone', result: { undone: true, area } })
      expect((await readSettingsArea(actor, area)).revision).toBe(read.revision)
      await expect(undoSettingsReceipt(caller, result.receipt.id)).rejects.toMatchObject({
        code: 'SETTINGS_UNDO_UNAVAILABLE',
      })
    })

    it('refuses a stale revision and applies nothing', async () => {
      const read = await readSettingsArea(actor, area)
      await expect(
        changeSettingsArea(caller, area, {
          patch: PATCHES[area](read.value),
          expectedRevision: '0'.repeat(32),
        })
      ).rejects.toMatchObject({ code: 'REVISION_MISMATCH', statusCode: 412 })
      expect((await readSettingsArea(actor, area)).revision).toBe(read.revision)
    })

    it('requires a revision to write', async () => {
      const read = await readSettingsArea(actor, area)
      await expect(
        changeSettingsArea(caller, area, { patch: PATCHES[area](read.value) })
      ).rejects.toMatchObject({ code: 'IF_MATCH_REQUIRED' })
    })

    it('refuses a locked field and applies nothing', async () => {
      const read = await readSettingsArea(actor, area)
      const patch = PATCHES[area](read.value)
      const field = Object.keys(patch)[0]
      const lock = vi
        .spyOn(entry, 'lockedFields')
        .mockReturnValue([{ field, reason: 'config_file' }])
      try {
        await expect(
          changeSettingsArea(caller, area, { patch, expectedRevision: read.revision })
        ).rejects.toMatchObject({ code: 'FIELD_LOCKED', statusCode: 423 })
        expect((await readSettingsArea(actor, area)).locked).toEqual([
          { field, reason: 'config_file' },
        ])
      } finally {
        lock.mockRestore()
      }
      expect((await readSettingsArea(actor, area)).revision).toBe(read.revision)
    })
  })

  it('shows every Messenger activation effect and binds it to the reviewed revision', async () => {
    await testDb.update(settings).set({
      widgetConfig: JSON.stringify({ enabled: false }),
      featureFlags: JSON.stringify({ supportInbox: false }),
    })
    const patch = { enabled: true }
    const initial = await readSettingsArea(actor, 'messenger')
    const first = await changeSettingsArea(caller, 'messenger', { patch, dryRun: true })
    expect(first).toMatchObject({
      status: 'dry_run',
      preview: {
        changes: [
          {
            path: ['enabled'],
            before: false,
            after: true,
            effects: [
              'messengerTab',
              'widget',
              'supportInbox',
              'messengerEnabled',
              'portalSupport',
            ],
          },
        ],
      },
    })
    await testDb.update(settings).set({ featureFlags: JSON.stringify({ supportInbox: true }) })
    const current = await readSettingsArea(actor, 'messenger')
    expect(current.value).toEqual(initial.value)
    expect(current.revision).not.toEqual(initial.revision)
    await expect(
      changeSettingsArea(caller, 'messenger', { patch, expectedRevision: initial.revision })
    ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
    const next = await changeSettingsArea(caller, 'messenger', { patch, dryRun: true })
    const applied = await changeSettingsArea(caller, 'messenger', {
      patch,
      expectedRevision: current.revision,
    })
    expect(next).toMatchObject({
      status: 'dry_run',
      preview: { changes: [{ effects: ['messengerTab', 'widget'] }] },
    })
    if (next.status !== 'dry_run' || applied.status !== 'applied')
      throw new Error('Expected a preview and apply')
    expect(applied.receipt.changes).toEqual(next.preview.changes)
  })

  it('locks the workspace name when the config file manages it', async () => {
    await testDb.update(settings).set({ managedFieldPaths: ['workspace.name'] })
    const read = await readSettingsArea(actor, 'portal')
    expect(read.locked).toEqual([{ field: 'displayName', reason: 'config_file' }])
    await expect(
      changeSettingsArea(caller, 'portal', {
        patch: { displayName: 'Other' },
        expectedRevision: read.revision,
      })
    ).rejects.toMatchObject({ code: 'FIELD_LOCKED' })
  })

  it('refuses an undo by a caller without the area permission', async () => {
    const read = await readSettingsArea(actor, 'portal')
    const applied = await changeSettingsArea(caller, 'portal', {
      patch: { displayName: 'Acme Team' },
      expectedRevision: read.revision,
    })
    if (applied.status !== 'applied') throw new Error('expected applied')
    const limited: SettingsCaller = { ...caller, actor: { ...actor, permissions: new Set() } }
    await expect(undoSettingsReceipt(limited, applied.receipt.id)).rejects.toMatchObject({
      code: 'SETTINGS_PERMISSION_REQUIRED',
    })
    expect((await readSettingsArea(actor, 'portal')).value.displayName).toBe('Acme Team')
  })

  it('answers 404 for a malformed receipt id', async () => {
    await expect(undoSettingsReceipt(caller, 'audit_nope')).rejects.toMatchObject({
      code: 'SETTINGS_RECEIPT_NOT_FOUND',
    })
  })

  it('checks the credential scope for the area before writing or undoing', async () => {
    const read = await readSettingsArea(actor, 'changelog')
    const scoped: SettingsCaller = {
      ...caller,
      assertAreaScope: () => {
        throw new ForbiddenError('FORBIDDEN', 'missing scope')
      },
    }
    await expect(
      changeSettingsArea(scoped, 'changelog', {
        patch: { emailsDisabled: true },
        expectedRevision: read.revision,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it.each(['portal', 'messenger'] as const)(
    'refuses with the under-lock revision check when a write lands mid-request (%s)',
    async (area) => {
      const read = await readSettingsArea(actor, area)
      const patch = PATCHES[area](read.value)
      // The competing write is issued while the request's first check holds
      // the row it already read, so only the check under the lock can refuse.
      const original = SETTINGS_REGISTRY[area].read
      let race: PromiseLike<unknown> | undefined
      const spy = vi.spyOn(SETTINGS_REGISTRY[area], 'read').mockImplementationOnce((row) => {
        race = testDb
          .update(settings)
          .set(
            area === 'portal'
              ? { name: 'Written meanwhile' }
              : { widgetConfig: JSON.stringify({ messenger: { welcomeMessage: 'meanwhile' } }) }
          )
          .then(() => undefined)
        return original(row)
      })
      try {
        await expect(
          changeSettingsArea(caller, area, { patch, expectedRevision: read.revision })
        ).rejects.toMatchObject({ code: 'REVISION_MISMATCH', statusCode: 412 })
        await race
      } finally {
        spy.mockRestore()
      }
    }
  )

  it('refuses a caller without the area permission', async () => {
    const limited: SettingsCaller = {
      ...caller,
      actor: { ...actor, permissions: new Set() },
    }
    await expect(readSettingsArea(limited.actor, 'portal')).rejects.toMatchObject({
      code: 'SETTINGS_PERMISSION_REQUIRED',
    })
    expect(await listSettingsAreas(limited.actor)).toEqual([])
  })
})
