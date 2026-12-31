/**
 * The messenger's status banner: a posted incident shows in the messenger,
 * and resolving it takes the banner away.
 *
 * Journeys: STA-M-03.
 *
 * The messenger is off until the widget and the support surfaces are on
 * (`SETTINGS_BASELINE`), workspace-wide switches, so this runs in the
 * isolated job (`@isolated`, one worker). The
 * banner shows the most severe active incident first, so the incident here
 * is a major outage beside a lesser one that stays open.
 */
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { SETTINGS_BASELINE, withSettings } from '../../support/isolated-settings'
import { openWidget } from '../../support/widget-portal'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  postUpdate,
} from '../../product/status'

test.beforeEach(() => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
})

test(
  'STA-M-03 a posted incident shows the messenger banner; resolving it takes the banner away',
  { tag: ['@nightly', '@isolated'] },
  async ({ page, playwright, marker }) => {
    const admin = await personApi(playwright, 'admin')
    try {
      await withSettings(SETTINGS_BASELINE, async () => {
        const svc = await createService(admin, `${marker} Checkout`)
        const title = `${marker} checkout is down`
        const inc = await createIncident(admin, { title, services: [[svc.id, 'major_outage']] })
        // A lesser incident that stays open, so the banner is still there.
        const other = await createService(admin, `${marker} Search`)
        const slower = `${marker} search is slow`
        await createIncident(admin, {
          title: slower,
          services: [[other.id, 'degraded_performance']],
        })

        const widget = await openWidget(page)
        const banner = widget.getByRole('region', { name: 'Service status' })
        await expect(banner.getByText(title, { exact: true })).toBeVisible({ timeout: 20_000 })

        await postUpdate(admin, inc.id, 'resolved', `${marker} fixed`)
        const again = (await openWidget(page)).getByRole('region', { name: 'Service status' })
        // The banner is there for the incident still open, without this one.
        await expect(again).toBeVisible({ timeout: 20_000 })
        await expect(again.getByText(title, { exact: true })).toHaveCount(0)
      })
    } finally {
      await deleteMadeIncidents(admin)
      await admin.dispose()
    }
  }
)
