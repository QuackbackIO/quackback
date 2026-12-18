/**
 * The default security headers on the production build: every kind of
 * response carries them, a route's own headers win, the pages made to be
 * framed by other sites still are, and a rendered document's report-only
 * content policy matches what the page loads.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { APIResponse, Response as PageResponse } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { apiFor } from '../../support/api-client'
import { adminApi } from '../../product/api-rest-content'
import { supportDb } from '../../support/db'

test.describe.configure({ timeout: 60_000 })

test.beforeAll(enableWidget)

const SELF_FRAMING = "frame-ancestors 'self'"
const ANY_FRAMING = 'frame-ancestors *'
const REFERRER_POLICY = 'strict-origin-when-cross-origin'
const DOWNLOAD_POLICY = "sandbox; default-src 'none'"

// A 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

/** Every value a response carries for `name` (a repeated header is one each). */
function values(res: APIResponse, name: string): string[] {
  return res
    .headersArray()
    .filter((header) => header.name.toLowerCase() === name)
    .map((header) => header.value)
}

/** The same for a response a page received. */
async function pageValues(res: PageResponse, name: string): Promise<string[]> {
  const headers = await res.headersArray()
  return headers.filter((header) => header.name.toLowerCase() === name).map((h) => h.value)
}

/**
 * Turn the widget on, merged into the current settings in one statement so a
 * parallel test's write is never lost. Only ever turns on.
 */
async function enableWidget(): Promise<void> {
  await supportDb()`UPDATE settings SET widget_config =
    (coalesce(nullif(widget_config, '')::jsonb, '{}'::jsonb) || '{"enabled": true}'::jsonb)::text`
  await supportDb()`DELETE FROM kv_store WHERE key = 'settings:workspace'`
}

/** The headers every response carries, whatever it is. */
function expectPlainDefaults(res: APIResponse) {
  expect(values(res, 'x-content-type-options')).toEqual(['nosniff'])
  expect(values(res, 'referrer-policy')).toHaveLength(1)
  // The suite's BASE_URL is http: no transport rule is promised.
  expect(values(res, 'strict-transport-security')).toEqual([])
}

test(
  'pages, the API and a stored file carry the default security headers',
  { tag: '@smoke' },
  async ({ playwright, baseURL, people, asPerson }) => {
    const anonymous = await apiFor(playwright, baseURL, null)

    // The portal sets its own framing rule; it is sent once.
    const portal = await anonymous.get('/')
    expect(portal.status()).toBe(200)
    expectPlainDefaults(portal)
    expect(values(portal, 'referrer-policy')).toEqual([REFERRER_POLICY])
    expect(values(portal, 'content-security-policy')).toEqual([SELF_FRAMING])

    // A page with no rule of its own: the team sign-in page.
    const signIn = await anonymous.get('/admin/login')
    expect(signIn.status()).toBe(200)
    expect(signIn.headers()['content-type']).toContain('text/html')
    expectPlainDefaults(signIn)
    expect(values(signIn, 'content-security-policy')).toEqual([SELF_FRAMING])
    expect(values(signIn, 'x-frame-options')).toEqual([])

    // The admin app, signed in.
    const admin = await asPerson('admin')
    const adminPage = await admin.request.get('/admin')
    expect(adminPage.status()).toBe(200)
    expect(new URL(adminPage.url()).pathname).toMatch(/^\/admin/)
    expectPlainDefaults(adminPage)
    expect(values(adminPage, 'content-security-policy')).toEqual([SELF_FRAMING])

    // The REST API keeps its own headers and gains the rest.
    const api = await anonymous.get('/api/v1/posts')
    expect(api.status()).toBe(401)
    expectPlainDefaults(api)
    expect(values(api, 'referrer-policy')).toEqual([REFERRER_POLICY])
    expect(values(api, 'x-frame-options')).toEqual(['DENY'])
    // JSON is no page: it gets no framing policy.
    expect(values(api, 'content-security-policy')).toEqual([])

    // The widget's script, loaded by other sites, is still typed as a script.
    const sdk = await anonymous.get('/api/widget/sdk.js')
    expect(sdk.status()).toBe(200)
    expect(sdk.headers()['content-type']).toContain('javascript')
    expectPlainDefaults(sdk)

    // A stored image is shown in place: the defaults, and no page framing rule.
    const { api: chat } = await adminApi(playwright, baseURL, people, {
      scopes: ['read:chat', 'write:chat'],
    })
    const upload = async (name: string, contentType: string, data: Buffer) => {
      const stored = await chat.post(`/api/v1/files?name=${name}`, {
        data,
        headers: { 'content-type': contentType },
      })
      expect(stored.status(), name).toBe(201)
      return chat.get((await stored.json()).data.url)
    }
    const image = await upload('pixel.png', 'image/png', PNG)
    expect(image.status()).toBe(200)
    expect(image.headers()['content-type']).toBe('image/png')
    expectPlainDefaults(image)
    expect(values(image, 'content-security-policy')).toEqual([])

    // A stored document is a download with the storage route's own policy,
    // sent once: the default for pages does not replace or join it.
    const download = await upload('notes.txt', 'text/plain', Buffer.from('plain notes'))
    expect(download.status()).toBe(200)
    expect(download.headers()['content-disposition']).toContain('attachment')
    expectPlainDefaults(download)
    expect(values(download, 'content-security-policy')).toEqual([DOWNLOAD_POLICY])

    for (const context of [anonymous, chat]) await context.dispose()
  }
)

test(
  'a rendered document carries a report-only content policy naming its script nonce',
  { tag: '@smoke' },
  async ({ playwright, baseURL }) => {
    const anonymous = await apiFor(playwright, baseURL, null)
    const nonces: string[] = []
    for (const path of ['/', '/admin/login', '/widget']) {
      const res = await anonymous.get(path)
      expect(res.status(), path).toBe(200)
      const [policy, ...more] = values(res, 'content-security-policy-report-only')
      expect(more, path).toEqual([])
      const nonce = /script-src [^;]*'nonce-([^']+)'/.exec(policy ?? '')?.[1]
      expect(nonce, path).toBeTruthy()
      nonces.push(nonce!)
      // The policy reports only: it sets no framing rule and is never enforced.
      expect(policy).not.toContain('frame-ancestors')
      expect(values(res, 'content-security-policy').join(' '), path).not.toContain('script-src')

      // Every inline script of the document carries the nonce the policy names.
      const html = await res.text()
      const inline = [...html.matchAll(/<script\b([^>]*)>/gi)]
        .map((match) => match[1])
        .filter((attrs) => !/\bsrc=/.test(attrs) && !/type="application\/(ld\+)?json"/.test(attrs))
      expect(inline.length, path).toBeGreaterThan(0)
      for (const attrs of inline) expect(attrs, path).toContain(`nonce="${nonce}"`)
    }
    // A nonce is never reused.
    expect(new Set(nonces).size).toBe(nonces.length)

    // Pages that write their own HTML, and responses that are not pages, get none.
    for (const path of ['/api/v1/docs', '/api/v1/posts', '/api/widget/sdk.js']) {
      const res = await anonymous.get(path)
      expect(values(res, 'content-security-policy-report-only'), path).toEqual([])
    }
    await anonymous.dispose()
  }
)

test(
  'the embeddable pages keep their own framing rule, sent once',
  { tag: '@smoke' },
  async ({ playwright, baseURL }) => {
    const anonymous = await apiFor(playwright, baseURL, null)
    for (const path of ['/widget', '/apps/zendesk/sidebar']) {
      const res = await anonymous.get(path)
      expect(res.status(), path).toBe(200)
      // A second policy would be intersected with the first by the browser.
      expect(values(res, 'content-security-policy'), path).toEqual([ANY_FRAMING])
      expectPlainDefaults(res)
    }
    await anonymous.dispose()
  }
)

test(
  'the widget loads framed by a page on another site',
  { tag: '@smoke' },
  async ({ page, baseURL }) => {
    // The host page is served from another site: a loopback server of its
    // own, under a name that is not the app's.
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Host page</title></head>
  <body>
    <h1>Host page</h1>
    <script src="${baseURL}/api/widget/sdk.js"></script>
    <script>
      Quackback('init', { instanceUrl: ${JSON.stringify(baseURL)} })
      Quackback('open')
    </script>
  </body>
</html>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const host = `http://widget-host.localhost:${(server.address() as AddressInfo).port}`

    const refusals: string[] = []
    page.on('console', (message) => {
      const text = message.text()
      if (/content security policy|refused to|frame-ancestors|x-frame-options/i.test(text)) {
        refusals.push(text)
      }
    })
    const frameDocuments: PageResponse[] = []
    page.on('response', (response) => {
      const url = new URL(response.url())
      if (response.request().isNavigationRequest() && url.pathname.startsWith('/widget')) {
        frameDocuments.push(response)
      }
    })

    await page.goto(`${host}/`)
    expect(new URL(host).origin).not.toBe(new URL(baseURL!).origin)
    const iframe = page.locator('iframe.quackback-widget-iframe')
    await expect(iframe).toBeVisible({ timeout: 20_000 })
    expect(new URL((await iframe.getAttribute('src'))!).origin).toBe(new URL(baseURL!).origin)

    // The frame rendered the widget, not a refusal page.
    const widget = page.frameLocator('iframe.quackback-widget-iframe')
    await expect(widget.getByRole('button').first()).toBeVisible({ timeout: 20_000 })

    expect(frameDocuments.length).toBeGreaterThan(0)
    for (const document of frameDocuments) {
      expect(await pageValues(document, 'content-security-policy')).toEqual([ANY_FRAMING])
      expect(await pageValues(document, 'x-content-type-options')).toEqual(['nosniff'])
    }
    expect(refusals).toEqual([])
    server.close()
  }
)

test(
  'the admin previews still frame the portal and the widget',
  { tag: '@core' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    const refusals: string[] = []
    admin.on('console', (message) => {
      const text = message.text()
      if (/content security policy|refused to|frame-ancestors|x-frame-options/i.test(text)) {
        refusals.push(text)
      }
    })

    await admin.goto('/admin/settings/widget')
    const widgetPreview = admin.frameLocator('iframe[src^="/widget"]')
    await expect(widgetPreview.getByRole('button').first()).toBeVisible({ timeout: 20_000 })

    await admin.goto('/admin/settings/portal')
    const portalPreview = admin.frameLocator('iframe[src*="preview=true"]').first()
    await expect(portalPreview.locator('body')).toContainText(/\S/, { timeout: 20_000 })
    await expect(portalPreview.getByRole('link').first()).toBeVisible({ timeout: 20_000 })

    expect(refusals).toEqual([])
  }
)
