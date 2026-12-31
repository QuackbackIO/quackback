/**
 * The install sheet's live status rides the evidence the public widget
 * endpoints record. Read uncached, it turns from waiting to seen the moment
 * the SDK first loads from the customer's own site.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { settings } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  INSTALL_INSTRUCTIONS_PER_HOUR,
  assertInstallInstructionsAllowed,
  getMessengerInstallStatus,
  readyMessengerForInstall,
} from '../messenger-install'
import { widgetReview } from '@/lib/server/domains/settings/widget-review'
import {
  observeExternalWidgetRequest,
  updateWidgetConfig,
  updateWidgetAssistantDeployment,
} from '@/lib/server/domains/settings/settings.widget'

const fixture = await createDbTestFixture()

function sdkRequest(origin: string | null): Request {
  const request = new Request('https://acme.quackback.test/api/widget/sdk.js')
  if (origin) request.headers.set('origin', origin)
  return request
}

describe.skipIf(!fixture.available)('Messenger install status (real DB)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.delete(settings)
    await testDb.insert(settings).values({
      name: 'Acme',
      slug: `acme-${createId('workspace')}`,
      createdAt: new Date(),
      widgetConfig: JSON.stringify({ enabled: false }),
      featureFlags: JSON.stringify({ supportInbox: true }),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('waits until the SDK loads from the customer site, then names the site', async () => {
    expect(await getMessengerInstallStatus()).toMatchObject({ seenHost: null, seenAt: null })
    // A load from the workspace's own host (the admin preview) is not the site.
    await observeExternalWidgetRequest(sdkRequest('https://acme.quackback.test'))
    expect((await getMessengerInstallStatus()).seenHost).toBeNull()
    await observeExternalWidgetRequest(sdkRequest('https://www.acme.example'))
    const seen = await getMessengerInstallStatus()
    expect(seen.seenHost).toBe('www.acme.example')
    expect(Date.now() - Date.parse(seen.seenAt!)).toBeLessThan(60_000)
  })

  it('switches Messenger on as the snippet goes out, once', async () => {
    expect((await getMessengerInstallStatus()).enabled).toBe(false)
    await readyMessengerForInstall()
    expect((await getMessengerInstallStatus()).enabled).toBe(true)
    const [before] = await testDb.select({ widgetConfig: settings.widgetConfig }).from(settings)
    await readyMessengerForInstall()
    const [after] = await testDb.select({ widgetConfig: settings.widgetConfig }).from(settings)
    expect(after.widgetConfig).toBe(before.widgetConfig)
  })

  it('uses the visitor-facing gates, preserves existing deployment choices and never turns the module on indirectly', async () => {
    const widget = {
      enabled: true,
      tabs: { messenger: false },
      messenger: { enabled: true, assistant: { enabled: true, respond: false } },
    }
    await testDb.update(settings).set({ widgetConfig: JSON.stringify(widget) })
    expect((await getMessengerInstallStatus()).enabled).toBe(false)
    await readyMessengerForInstall()
    expect((await getMessengerInstallStatus()).enabled).toBe(true)
    const [before] = await testDb.select().from(settings)
    expect(JSON.parse(before.widgetConfig!).messenger.assistant.respond).toBe(false)
    await testDb.update(settings).set({ featureFlags: JSON.stringify({ supportInbox: false }) })
    expect((await getMessengerInstallStatus()).enabled).toBe(false)
    await expect(readyMessengerForInstall()).rejects.toMatchObject({ code: 'SUPPORT_DISABLED' })
    const [after] = await testDb.select().from(settings)
    expect(after.widgetConfig).toBe(before.widgetConfig)
    expect(JSON.parse(after.featureFlags!).supportInbox).toBe(false)
  })

  it('rejects an edit reviewed before another widget save and accepts a fresh review', async () => {
    const snapshot = async () => widgetReview((await testDb.select().from(settings))[0]).revision
    const first = await snapshot()
    await updateWidgetConfig({ position: 'bottom-left' }, { expectedRevision: first })
    const current = await snapshot()
    expect(current).not.toBe(first)
    await expect(
      updateWidgetConfig({ position: 'bottom-right' }, { expectedRevision: first })
    ).rejects.toMatchObject({ code: 'STALE_REVIEW' })
    expect(await snapshot()).toBe(current)
    await updateWidgetConfig({ position: 'bottom-right' }, { expectedRevision: current })
    expect(await snapshot()).not.toBe(current)
  })

  it('does not overwrite an assistant choice made after the install sheet opened', async () => {
    const state = { enabled: true, respond: false }
    const stored = JSON.stringify({ messenger: { assistant: state } })
    await testDb.update(settings).set({ widgetConfig: stored })
    await expect(
      updateWidgetAssistantDeployment(
        { enabled: false, respond: false },
        {},
        { enabled: true, respond: true }
      )
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await testDb.select().from(settings))[0].widgetConfig).toBe(stored)
  })

  it('limits instruction emails per teammate and refuses customers', async () => {
    const sender = createId('principal')
    for (let i = 0; i < INSTALL_INSTRUCTIONS_PER_HOUR; i++) {
      await assertInstallInstructionsAllowed(sender, 'admin')
    }
    await expect(assertInstallInstructionsAllowed(sender, 'admin')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    })
    await expect(assertInstallInstructionsAllowed(createId('principal'), 'member')).resolves.toBe(
      undefined
    )
    await expect(
      assertInstallInstructionsAllowed(createId('principal'), 'user')
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})
