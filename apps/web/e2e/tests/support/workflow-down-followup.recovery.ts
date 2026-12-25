/** Two real Monitor Down workflows changing one incident, compared with two actions in one run. */
import { fromUuid } from '@quackback/ids'
import { incidentRow, incidentUpdates, publicSnapshot } from '../../product/status'
import {
  createMonitor,
  deleteMadeMonitors,
  downtimesOf,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { withWorkflows } from '../../support/automation'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { monitorTarget } from '../../support/monitor-target-client'
import { RecoveryApp } from '../../support/recovery-app'
import { incidentRule, reasons } from '../../support/status-workflows'
import { sink } from '../../support/webhook-sink-client'
import { waitForHydration } from '../../utils/helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(async () => {
  await app.setup()
  await patchSettings({
    feature_flags: { statusPage: true },
    metadata: {
      'statusSettings.enabled': true,
      'statusSettings.emailsDisabled': true,
    },
  })
})
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())
for (const separate of [false, true]) {
  test(
    separate
      ? 'Monitor Down explains why a second workflow skipped its incident update'
      : 'Monitor Down advances one incident with two steps in the same workflow',
    async ({ playwright, newTeammate, marker, request, browser }) => {
      test.setTimeout(130000)
      const teammate = await newTeammate({ roleKey: 'admin' })
      const admin = await teammate.api(playwright)
      const monitor = await createMonitor(admin, marker, {
        name: 'Payments ' + marker.slice(-7),
        downAlertRecipients: [],
        upAlertRecipients: [],
      })
      const event = 'status.monitor_down'
      const diagnose = {
        type: 'add_status_incident_update',
        status: 'identified',
        body: 'We found the cause of the delay.',
        notifySubscribers: false,
      }
      const next = {
        type: 'add_status_incident_update',
        status: 'monitoring',
        body: 'Payments are processing again. We are checking the queue.',
        notifySubscribers: false,
      }
      const start = [{ type: 'post_status_incident' }, diagnose]
      const finish = [{ type: 'send_webhook', url: sink.url(marker) }, next]
      const rules = separate
        ? [
            incidentRule(monitor.id, start, event),
            {
              ...incidentRule(monitor.id, finish, event),
              name: 'Follow-up ' + marker,
            },
          ]
        : [incidentRule(monitor.id, [...start, ...finish], event)]
      try {
        await waitForState(admin, monitor.id, 'up')
        await sink.respondWith(marker, 'hold')
        await withWorkflows(rules, async (ids) => {
          await monitorTarget.script(monitor.key, { status: 503 })
          await waitForOpenDowntime(monitor.id)
          await sink.waitForDeliveries(marker)
          if (separate)
            await expect
              .poll(() => reasons(ids[0]), {
                timeout: 6000,
                intervals: [50, 80, 100],
              })
              .toEqual(['started', 'completed'])
          const [down] = await downtimesOf(monitor.id)
          expect(down.incident_id).toBeTruthy()
          const id = fromUuid('status_incident', down.incident_id!)
          const before = await incidentUpdates(id)
          expect(before.at(-1)).toMatchObject({
            status: diagnose.status,
            body: diagnose.body,
          })
          await sink.respondWith(marker, 200)
          const target = ids[ids.length - 1]
          await expect.poll(() => reasons(target), { timeout: 16000 }).toContain('completed')
          const after = await incidentUpdates(id)
          const history = await reasons(target)
          const last = (await incidentRow(id)).status
          const active = (await publicSnapshot(request)).activeIncidents.some((x) => x.id === id)
          expect(active).toBe(true)
          const timeline = before.map((u) => u.body)
          if (!separate) timeline.push(next.body)
          expect(after.map((u) => u.body)).toEqual(timeline)
          expect(last).toBe(separate ? diagnose.status : next.status)
          if (!separate) {
            expect(history).toEqual(['started', 'completed'])
            return
          }

          // A second rule must not take credit for the first rule's update.
          expect(history).toEqual(['started', 'status_skipped:incident_changed', 'completed'])
          const page = await teammate.newPage(browser)
          try {
            await page.goto('/admin/settings/workflows')
            const historyButton = page.getByRole('button', {
              name: `View runs · Follow-up ${marker}`,
            })
            await waitForHydration(historyButton)
            await historyButton.click()
            await expect(
              page.getByText('Update skipped · The incident has changed', { exact: true })
            ).toBeVisible()
          } finally {
            await page.close()
          }
        })
      } finally {
        await sink.respondWith(marker, 200)
        await sink.respondWith(marker, null)
        await monitorTarget.script(monitor.key, {})
        await deleteMadeMonitors(admin)
        await admin.dispose()
      }
    }
  )
}
