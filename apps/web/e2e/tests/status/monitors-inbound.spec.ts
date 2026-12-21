/**
 * Inbound alert monitors and monitor import, end to end.
 *
 * Journeys: STA-M-30 (an Inbound alert monitor made on the form, its
 * webhook URL shown once, a Down alert held as Not posted, an Up alert
 * recovering it), STA-M-31 (import a CSV: the preview's row errors, then
 * the monitors created).
 */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { monitorTarget, targetKey } from '../../support/monitor-target-client'
import {
  deleteMadeMonitors,
  downtimesOf,
  trackMonitor,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { openAdmin } from '../../product/status'

test.describe.configure({ timeout: 120_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await admin.dispose()
})

test(
  'STA-M-30 Inbound alert: the form shows its webhook URL once; a Down alert is held as Not posted and an Up alert recovers it',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const name = `${marker} Payments alerts`
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status/monitors/new')
    await ui.locator('[data-type-tile="inbound"]').click()
    await ui.locator('[data-inbound-preset="state_alerting_ok"]').click()
    await expect(ui.getByLabel('State field')).toHaveCount(0)
    await ui.getByRole('button', { name: /JSON fields/ }).click()
    await expect(ui.getByLabel('State field')).toHaveValue('state')
    await expect(ui.getByLabel('Down when it is')).toHaveValue('alerting')
    await ui.getByRole('button', { name: /Preview a JSON alert/ }).click()
    await ui.getByRole('button', { name: '{"state":"alerting"}', exact: true }).click()
    await expect(ui.getByText(/Matches Down/)).toBeVisible()
    await ui.getByRole('button', { name: '{"state":"ok"}', exact: true }).click()
    await expect(ui.getByText(/Matches Up/)).toBeVisible()
    const sharing = ui.getByRole('switch', { name: 'Show on status page' })
    await expect(sharing).not.toBeChecked()
    await sharing.click()
    await ui.getByLabel('Friendly name').fill(name)
    await ui.getByRole('button', { name: 'Create monitor' }).click()

    const dialog = ui.getByRole('dialog')
    await expect(dialog.getByText('Webhook URL')).toBeVisible()
    const webhookUrl = await dialog.getByRole('textbox').inputValue()
    expect(webhookUrl).toMatch(/\/api\/v1\/status\/inbound\/[0-9a-f]{64}$/)
    await dialog.getByRole('button', { name: 'Done' }).click()
    await ui.waitForURL(/\/admin\/status\/monitors\/status_component_/)
    const id = /status_component_[0-9a-z]+/.exec(ui.url())![0]
    trackMonitor(id)
    // The page shows the URL with its token hidden.
    await expect(ui.getByText(/\/api\/v1\/status\/inbound\/•+/)).toBeVisible()
    await expect(ui.getByText(/Waiting for the first matching webhook/)).toBeVisible()
    await expect(ui.locator('[data-monitor-measurements]')).toHaveCount(0)

    const path = new URL(webhookUrl).pathname
    const send = (body: unknown) => request.post(path, { data: body })
    // A token that names no monitor is not found.
    expect(
      (await request.post(`/api/v1/status/inbound/${'0'.repeat(64)}`, { data: {} })).status()
    ).toBe(404)
    // A state in neither list is ignored.
    expect((await send({ state: 'pending' })).status()).toBe(202)

    // Up once (the First Up guard), then Down.
    expect(await (await send({ state: 'ok' })).json()).toEqual({
      accepted: true,
      state: 'up',
      duplicate: false,
    })
    await waitForState(admin, id, 'up')
    const down = await send({ state: 'alerting', message: `${marker} checkout errors` })
    expect(down.status()).toBe(200)
    await waitForState(admin, id, 'down')
    const downtime = await waitForOpenDowntime(id)
    expect(downtime.postAt).not.toBeNull()

    await openAdmin(ui, `/admin/status/monitors/${id}`)
    await ui.getByRole('link', { name: 'Review incident' }).click()
    await expect(ui).toHaveURL(new RegExp('/admin/status/incidents/' + downtime.id))
    await expect(ui.getByRole('heading', { name: `${name} is down` })).toBeVisible()
    await expect(ui.locator('ol', { hasText: 'went Down' }).locator('li').nth(1)).toHaveText(
      /Confirmed Down, incident opened, not posted/
    )
    await expect(ui.getByText(`${marker} checkout errors`).first()).toBeVisible()

    // The tool resolves the alert: Up, and the Not posted incident ends.
    expect((await send({ state: 'ok' })).status()).toBe(200)
    await waitForState(admin, id, 'up')
    await expect.poll(async () => (await downtimesOf(id))[0]?.ended_at ?? null).not.toBeNull()
    expect((await downtimesOf(id))[0].state).toBe('not_posted')
  }
)

test(
  'STA-M-31 Import monitors: the preview names what is wrong by row, then a valid CSV creates them',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const url = monitorTarget.url(targetKey(marker))
    const group = `${marker} Imported`
    const names = [`${marker} Import site`, `${marker} Import desk`]
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status/monitors')
    await ui.locator('[data-import-monitors]').click()
    const dialog = ui.locator('[data-monitor-import]')
    const file = dialog.locator('input[type="file"]')
    const upload = (csv: string) =>
      file.setInputFiles({ name: 'monitors.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })

    try {
      await upload(`name,type,url\n${names[0]},ftp,${url}\n${names[1]},manual,`)
      await expect(dialog.locator('[data-import-row="2"]')).toContainText('Type ftp is not one of')
      await expect(dialog.getByText('1 row needs fixing')).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()

      await upload(
        `name,type,url,interval,group,visibility\n${names[0]},http,${url},60,${group},hidden\n${names[1]},manual,,,${group},hidden`
      )
      await expect(dialog.getByText('2 monitors are ready to import.')).toBeVisible()
      await dialog.getByRole('button', { name: 'Import 2 monitors' }).click()
      await expect(ui.getByText('2 monitors imported')).toBeVisible()
      await expect(ui.locator('[data-monitor-import]')).toHaveCount(0)

      const rows = await supportDb()<{ id: string; name: string; check_type: string }[]>`
        SELECT c.id, c.name, c.check_type FROM status_components c
        JOIN status_component_groups g ON g.id = c.group_id
        WHERE g.name = ${group} AND c.deleted_at IS NULL ORDER BY c.position`
      expect(rows.map((r) => [r.name, r.check_type])).toEqual([
        [names[0], 'http'],
        [names[1], 'manual'],
      ])
      await expect(ui.getByText(names[0]).first()).toBeVisible()
    } finally {
      const made = await supportDb()<{ id: string }[]>`
        SELECT id FROM status_components WHERE name = ANY(${names}) AND deleted_at IS NULL`
      for (const row of made) trackMonitor(fromUuid('status_component', row.id))
      await deleteMadeMonitors(admin)
      const groups = await supportDb()<{ id: string }[]>`
        SELECT id FROM status_component_groups WHERE name = ${group}`
      for (const g of groups) {
        await callServerFn(admin, 'deleteStatusGroupFn', { id: fromUuid('status_group', g.id) })
      }
    }
  }
)
