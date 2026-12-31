/** Integration regressions for the local product suite and its Mailpit inbox. */
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { apiFor, createKey, expectJson } from '../../support/api-client'
import { supportEnv } from '../../support/env'
import { supportDb } from '../../support/db'
import { mailTo } from '../../support/mailpit'
import { waitForEventHandled } from '../../support/bells'
import {
  createService,
  deleteMadeIncidents,
  mintPortalUser,
  subscribeAs,
  unsubscribeAs,
} from '../../product/status'
import {
  createMaintenanceWindow,
  deleteMadeWindows,
  windowRow,
} from '../../product/status-maintenance'

test('@isolated a pause and change in one request sends no announcement until resume', async ({
  playwright,
  people,
  marker,
}) => {
  test.setTimeout(90000)
  const admin = await personApi(playwright, 'admin')
  const key = createKey({ creatorEmail: people.people.admin.email, kind: 'personal' })
  const api = await apiFor(playwright, supportEnv().baseUrl, key.key)
  const svc = await createService(admin, marker + ' service')
  const sub = await mintPortalUser(playwright, marker, 'sub')
  await subscribeAs(sub, 'page')
  try {
    const title = marker + ' maintenance'
    const w = await createMaintenanceWindow(admin, { title, componentIds: [svc.id], startMin: 120 })
    const path = '/api/v1/status/maintenance-windows/' + w.id
    const findMail = async () => (await mailTo(sub.email)).filter((m) => m.Subject.includes(title))
    const before = await findMail()
    await expectJson(await api.patch(path, { data: { paused: true, postOnStatusPage: true } }), 200)
    const paused = await windowRow(w.id)
    if (paused.announced_at)
      await waitForEventHandled(title, { type: 'status.maintenance_scheduled' })
    const during = await findMail()
    await expectJson(await api.patch(path, { data: { paused: false } }), 200)
    const resumed = await windowRow(w.id)
    if (resumed.incident_id)
      await waitForEventHandled(resumed.incident_id, { type: 'status.maintenance_scheduled' })
    const after = await findMail()
    const counts = {
      initial: before.length,
      whilePaused: during.length - before.length,
      onResuming: after.length - during.length,
    }

    expect(counts).toEqual({ initial: 0, whilePaused: 0, onResuming: 1 })
  } finally {
    await unsubscribeAs(sub)
    await sub.api.dispose()
    await deleteMadeWindows(admin)
    await deleteMadeIncidents(admin)
    await admin.dispose()
    await api.dispose()
  }
})

test('@isolated two concurrent first publishes email the subscriber once', async ({
  playwright,
  people,
  marker,
}) => {
  test.setTimeout(100000)
  const admin = await personApi(playwright, 'admin')
  const key = createKey({ creatorEmail: people.people.admin.email, kind: 'personal' })
  const api = await apiFor(playwright, supportEnv().baseUrl, key.key)
  const svc = await createService(admin, marker + ' service')
  const sub = await mintPortalUser(playwright, marker, 'sub')
  await subscribeAs(sub, 'page')
  try {
    const title = marker + ' maintenance'
    const w = await createMaintenanceWindow(admin, { title, componentIds: [svc.id], startMin: 120 })
    const path = '/api/v1/status/maintenance-windows/' + w.id
    async function publish() {
      return expectJson(await api.patch(path, { data: { postOnStatusPage: true } }), 200)
    }
    await Promise.all([publish(), publish()])
    const announced =
      await supportDb()`SELECT payload->'incident'->>'id' AS id FROM events WHERE type='status.maintenance_scheduled' AND payload->'incident'->>'title'=${title}`
    for (const event of announced)
      await waitForEventHandled(event.id, { type: 'status.maintenance_scheduled' })
    const mails = (await mailTo(sub.email)).filter((m) => m.Subject.includes(title))
    const active =
      await supportDb()`SELECT id FROM status_incidents WHERE deleted_at IS NULL AND title=${title}`
    const outcome = { events: announced.length, mails: mails.length, incidents: active.length }

    expect(outcome).toEqual({ events: 1, mails: 1, incidents: 1 })
  } finally {
    await unsubscribeAs(sub)
    await sub.api.dispose()
    await deleteMadeWindows(admin)
    await deleteMadeIncidents(admin)
    await admin.dispose()
    await api.dispose()
  }
})
