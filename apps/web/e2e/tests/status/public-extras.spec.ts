/**
 * The public status page's extras: `summary.json`, status badges, and the
 * response time chart a monitor can turn on.
 *
 * Journeys: STA-P-30 (summary.json), STA-P-31 (badges), STA-P-32 (response
 * time chart).
 *
 * The page's overall status is workspace-wide, so these assert only on this
 * test's own services.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { supportEnv } from '../../support/env'
import { createMonitor, deleteMadeMonitors, trackMonitor } from '../../product/monitors'
import { createSegment, createService, must, openAdmin } from '../../product/status'

test.describe.configure({ timeout: 120_000 })

let admin: APIRequestContext
let anon: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
  anon = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await admin.dispose()
  await anon.dispose()
})

const PUBLIC_CACHE = 'public, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400'

interface SummaryComponent {
  id: string
  name: string
  group: string | null
  status: string
  uptime: Record<string, number | null> | null
}

test(
  'STA-P-30 summary.json lists what the public page shows, with no API key',
  { tag: '@core' },
  async ({ marker }) => {
    const shown = await createService(admin, `${marker} Website`, { status: 'partial_outage' })
    trackMonitor(shown.id)
    const segment = await createSegment(marker)
    const gated = await createService(admin, `${marker} Partner API`, {
      segmentIds: [segment.id],
    })
    trackMonitor(gated.id)
    // A hidden monitor: alerts only, never public.
    const hidden = await createMonitor(admin, marker, {
      name: `${marker} Internal queue`,
      publicName: null,
      visibility: 'hidden',
    })

    const res = await anon.get('/api/v1/status/summary.json')
    expect(res.status()).toBe(200)
    expect(res.headers()['cache-control']).toBe(PUBLIC_CACHE)
    const { data } = await res.json()
    expect(data.page.url).toMatch(/\/status$|\/$/)
    expect(data.uptime).toHaveProperty('d90')
    const mine = (data.components as SummaryComponent[]).filter((c) => c.name.startsWith(marker))
    expect(mine).toEqual([
      expect.objectContaining({
        id: shown.id,
        name: `${marker} Website`,
        status: 'partial_outage',
      }),
    ])
    const text = JSON.stringify(data)
    expect(text).not.toContain(gated.id)
    expect(text).not.toContain(hidden.id)

    // A signed-in reader gets the same anonymous answer, so a shared copy is
    // never a signed-in view.
    const signedIn = await admin.get('/api/v1/status/summary.json')
    expect(signedIn.status()).toBe(200)
    expect(signedIn.headers()['cache-control']).toBe(PUBLIC_CACHE)
    expect(JSON.stringify((await signedIn.json()).data)).not.toContain(gated.id)
  }
)

test(
  'STA-P-31 a badge for the page and for a public monitor; Unknown for one that is not public',
  { tag: '@core' },
  async ({ marker }) => {
    const down = await createService(admin, `${marker} Search`, { status: 'major_outage' })
    trackMonitor(down.id)
    const hidden = await createService(admin, `${marker} Hidden`)
    trackMonitor(hidden.id)
    await must(admin, 'updateStatusComponentFn', {
      id: hidden.id,
      monitor: { visibility: 'hidden' },
    })

    const badge = async (query: string) => {
      const res = await anon.get(`/api/v1/status/badge.svg${query}`)
      expect(res.status()).toBe(200)
      expect(res.headers()['content-type']).toBe('image/svg+xml; charset=utf-8')
      expect(res.headers()['cache-control']).toBe(PUBLIC_CACHE)
      return res.text()
    }

    expect(await badge('')).toMatch(/aria-label="status: (Up|Issues|Down)"/)
    expect(await badge(`?monitor=${down.id}&uptime=30d`)).toContain(
      `aria-label="${marker} Search: Down`
    )
    const unknown = await badge(`?monitor=${hidden.id}`)
    expect(unknown).toContain('aria-label="status: Unknown"')
    expect(unknown).not.toContain(marker)
    expect(await badge('?monitor=status_component_nope')).toBe(unknown)
  }
)

test(
  'STA-P-32 a monitor charts its response time on the page only once it is turned on',
  { tag: '@core' },
  async ({ asPerson, page, marker }) => {
    const monitor = await createMonitor(admin, marker)
    const row = page.locator(`[data-status-service="${monitor.id}"]`)

    // Off by default: the page carries no chart for it, even with checks saved.
    await expect
      .poll(async () => {
        await page.goto('/status')
        return row.count()
      })
      .toBe(1)
    await expect(row.locator('[data-response-time]')).toHaveCount(0)

    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/monitors/${monitor.id}/edit`)
    const display = ui.getByRole('button', { name: /Public display/ })
    const responseTime = ui.getByRole('switch', { name: 'Show response time on the status page' })
    await expect(display).toHaveAttribute('aria-expanded', 'false')
    await display.click()
    await expect(responseTime).not.toBeChecked()
    await responseTime.click()
    await display.click()
    await expect(display).toContainText('Response time')
    await ui.getByRole('button', { name: 'Save changes' }).click()
    await expect(ui).toHaveURL(new RegExp(`/admin/status/monitors/${monitor.id}$`))
    await expect(ui.getByText('Shown on the status page')).toBeVisible()

    // Once a flush has saved its checks, the page charts it, and says in
    // words what the chart shows.
    await expect
      .poll(
        async () => {
          await page.goto('/status')
          return row.locator('[data-response-time]').count()
        },
        { timeout: 60_000, intervals: [2_000] }
      )
      .toBe(1)
    await expect(row.locator('[data-response-time]')).toContainText(
      /Response time over the last 24 hours: typically \d+ ms/
    )
    await expect(row.locator('[data-response-time] svg')).toHaveAttribute('aria-hidden', 'true')
  }
)
