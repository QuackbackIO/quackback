import { afterEach, describe, expect, it, vi } from 'vitest'
import { unavailableResponse } from '../unavailable-page'

const browser = (acceptLanguage?: string) =>
  new Request('https://t1.example.com/', {
    headers: {
      accept: 'text/html,application/xhtml+xml',
      'sec-fetch-dest': 'document',
      ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}),
    },
  })

describe('unavailableResponse', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('points whoever runs the workspace at the control plane when it is configured', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    const res = await unavailableResponse(browser(), 'paused', {
      status: 503,
      host: 't1.example.com',
    })
    const html = await res.text()
    expect(html).toContain('href="https://app.example.com/login"')
    expect(html).toContain('Sign in to Quackback')
    expect(html).toContain('This workspace is offline for now')
  })

  it('does not say who took a paused workspace offline', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    const html = await (
      await unavailableResponse(browser(), 'paused', { status: 503, host: 't1.example.com' })
    ).text()
    expect(html).toContain('<p>Anything you&#39;ve already shared is kept.</p>')
    expect(html).toContain('Do you run this workspace? Sign in to Quackback to see why.')
    expect(html).not.toMatch(/team|paused/)
  })

  it('says only that a workspace is unavailable, with no owner line and no link', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    vi.stubEnv('QUACKBACK_SUPPORT_EMAIL', 'support@example.com')
    vi.stubEnv('QUACKBACK_ABUSE_REPORT_EMAIL', 'abuse@example.com')
    const res = await unavailableResponse(browser(), 'unavailable', {
      status: 404,
      host: 't1.example.com',
    })
    const html = await res.text()
    expect(html).toContain('<h1>This workspace isn&#39;t available</h1>')
    expect(html).toContain('<p>t1.example.com isn&#39;t available right now.</p>')
    expect(html).not.toMatch(
      /<a[\s>]|Sign in|class="(owner|note|warning|by)"|@example\.com|legal|deleted|suspended/
    )
  })

  it('tells a visitor maintenance is brief, and asks nobody to sign in', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    const res = await unavailableResponse(browser(), 'maintenance', {
      status: 503,
      host: 't1.example.com',
    })
    const html = await res.text()
    expect(html).toContain('<h1>This workspace will be back in a few minutes</h1>')
    expect(html).toContain(
      '<p>It&#39;s down for maintenance. Anything you&#39;ve already shared is kept.</p>'
    )
    expect(html).not.toMatch(/paused|Sign in|class="owner"|app\.example\.com/)
  })

  it("says maintenance in the visitor's language", async () => {
    const html = await (
      await unavailableResponse(browser('de-DE,de;q=0.9'), 'maintenance', {
        status: 503,
        host: 't1.example.com',
      })
    ).text()
    expect(html).toContain('Dieser Workspace ist in wenigen Minuten zurück')
  })

  it('shows no Powered by line on a paused or maintenance page, as the workspace may have paid to remove it', async () => {
    const page = async (state: 'paused' | 'maintenance' | 'deleted') =>
      (await unavailableResponse(browser(), state, { status: 503, host: 't1.example.com' })).text()
    expect(await page('paused')).not.toContain('class="by"')
    expect(await page('maintenance')).not.toContain('class="by"')
    expect(await page('deleted')).toContain('class="by"')
  })

  it('leaves the sign-in line out where there is no control plane, as on a self-hosted install', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', '')
    const html = await (
      await unavailableResponse(browser(), 'deleted', { status: 404, host: 't1.example.com' })
    ).text()
    expect(html).not.toContain('Sign in to Quackback')
    expect(html).toContain('t1.example.com has been deleted by the team that ran it.')
  })

  it('rings a focused link in a 2px grey outline, with no yellow halo', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    const html = await (
      await unavailableResponse(browser(), 'paused', { status: 503, host: 't1.example.com' })
    ).text()
    const focus = html.match(/\.btn:focus-visible\{([^}]*)\}/)?.[1]
    expect(focus).toBe('outline:2px solid var(--muted);outline-offset:2px')
    // The duck logo stays yellow; the stylesheet has no yellow left in it.
    const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1]
    expect(style).toBeDefined()
    expect(style).not.toMatch(/--duck|#f7cc29/i)
  })

  it('never links to a control plane that is not https', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'http://app.example.com')
    const html = await (
      await unavailableResponse(browser(), 'unknown', { status: 404, host: 't1.example.com' })
    ).text()
    expect(html).not.toContain('http://app.example.com')
  })

  it('keeps an unknown address quiet: no sign-in, no link, no Powered by', async () => {
    vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
    const html = await (
      await unavailableResponse(browser(), 'unknown', { status: 404, host: 't1.example.com' })
    ).text()
    expect(html).toContain('Nothing is set up at t1.example.com. Check the address for typos.')
    expect(html).toContain(
      'If an email you weren&#39;t expecting sent you here, you can ignore it.'
    )
    expect(html).not.toMatch(/<a |Sign in|class="owner"|class="by"|app\.example\.com/)
  })

  describe('suspended', () => {
    const page = async (init?: { accept?: string; host?: string }) =>
      (
        await unavailableResponse(browser(init?.accept), 'suspended', {
          status: 404,
          host: init?.host ?? 't1.example.com',
        })
      ).text()

    it('says the workspace is suspended for violating the terms, and warns of a possible scam', async () => {
      const html = await page()
      expect(html).toContain('<h1>This workspace is suspended</h1>')
      expect(html).toContain(
        'Quackback has suspended t1.example.com for violating its terms of service.'
      )
      expect(html).toContain('<strong>Be careful with messages from this workspace.</strong>')
      expect(html).toContain('it may be a scam')
      expect(html).toContain('contact your bank now, using a number you know is real.')
    })

    it('gives whoever runs the workspace an address to write to, when one is configured', async () => {
      vi.stubEnv('QUACKBACK_SUPPORT_EMAIL', 'support@example.com')
      expect(await page()).toContain(
        'The suspension email explains how to appeal. You can also write to support@example.com.'
      )
      expect(await page({ accept: 'de' })).toContain(
        'Du kannst auch an support@example.com schreiben.'
      )
      vi.stubEnv('QUACKBACK_SUPPORT_EMAIL', '')
      expect(await page()).not.toContain('Do you run this workspace?')
    })

    it('has no link of any kind, no sign-in and no Powered by', async () => {
      vi.stubEnv('QUACKBACK_CONTROL_PLANE_URL', 'https://app.example.com/')
      vi.stubEnv('QUACKBACK_ABUSE_REPORT_EMAIL', 'abuse@example.com')
      vi.stubEnv('QUACKBACK_SUPPORT_EMAIL', 'support@example.com')
      const html = await page()
      expect(html).not.toMatch(/<a[\s>]|href=|mailto:|Sign in|class="by"|app\.example\.com/)
    })

    it('escapes the host', async () => {
      const html = await page({ host: '<b>x</b>.example.com' })
      expect(html).toContain('&lt;b&gt;x&lt;/b&gt;.example.com')
      expect(html).not.toContain('<b>x</b>')
    })

    it('omits the report line unless an address is configured', async () => {
      vi.stubEnv('QUACKBACK_ABUSE_REPORT_EMAIL', '')
      expect(await page()).not.toContain('Something to report?')
    })

    it('shows the report line, as plain text, for a valid address', async () => {
      vi.stubEnv('QUACKBACK_ABUSE_REPORT_EMAIL', 'abuse@example.com')
      const html = await page()
      expect(html).toContain('Something to report? Write to abuse@example.com.')
      expect(html).not.toContain('mailto:')
    })

    it.each([
      'not an address',
      'a@b',
      '<script>@example.com',
      'a@b.c\nx@y.zz',
      'https://example.com',
    ])('ignores %j as an address', async (value) => {
      vi.stubEnv('QUACKBACK_ABUSE_REPORT_EMAIL', value)
      vi.stubEnv('QUACKBACK_SUPPORT_EMAIL', value)
      const html = await page()
      expect(html).not.toContain('Do you run this workspace?')
      expect(html).not.toContain('Something to report?')
      expect(html).not.toContain('<script>')
    })

    it('styles the warning as a callout with its own light and dark colours', async () => {
      const html = await page()
      expect(html).toContain('class="warning"')
      expect(html).toContain('--warn-bg:#fdf6d8')
      expect(html).toMatch(/prefers-color-scheme:dark[^}]*--warn-bg/)
    })

    it("renders the title in the visitor's language", async () => {
      const html = await page({ accept: 'de-DE,de;q=0.9' })
      expect(html).toContain('<html lang="de" dir="ltr">')
      expect(html).not.toContain('This workspace is suspended')
      expect(html).toMatch(/<h1>[^<]*[Ss]uspendiert[^<]*<\/h1>|<h1>[^<]*gesperrt[^<]*<\/h1>/)
    })

    it('answers JSON clients with the state and text clients with the title', async () => {
      const json = await unavailableResponse(
        new Request('https://t1.example.com/api/x', { headers: { accept: 'application/json' } }),
        'suspended',
        { status: 404, host: 't1.example.com' }
      )
      expect(await json.json()).toEqual({
        error: { code: 'workspace_unavailable', state: 'suspended' },
      })
      const text = await unavailableResponse(
        new Request('https://t1.example.com/api/x'),
        'suspended',
        {
          status: 404,
          host: 't1.example.com',
        }
      )
      expect(await text.text()).toBe('This workspace is suspended')
    })
  })

  it('keeps one line of text for clients that asked for neither HTML nor JSON', async () => {
    const res = await unavailableResponse(new Request('https://t1.example.com/api/x'), 'unknown', {
      status: 404,
      host: 't1.example.com',
    })
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).toBe("There's no workspace here")
  })

  it('treats a widget iframe as a page', async () => {
    const res = await unavailableResponse(
      new Request('https://t1.example.com/widget', { headers: { 'sec-fetch-dest': 'iframe' } }),
      'paused',
      { status: 503, host: 't1.example.com' }
    )
    expect(res.headers.get('content-type')).toContain('text/html')
  })

  it("speaks the visitor's language, since there is no workspace to take one from", async () => {
    const res = await unavailableResponse(browser('de-DE,de;q=0.9,en;q=0.5'), 'paused', {
      status: 503,
      host: 't1.example.com',
    })
    const html = await res.text()
    expect(html).toContain('<html lang="de" dir="ltr">')
    expect(html).toContain('Dieser Workspace ist vorerst offline')
  })

  it('lays the page out right to left for Arabic', async () => {
    const html = await (
      await unavailableResponse(browser('ar'), 'deleted', { status: 404, host: 't1.example.com' })
    ).text()
    expect(html).toContain('dir="rtl"')
  })

  it('escapes the host inside the translated sentence', async () => {
    const html = await (
      await unavailableResponse(browser('fr'), 'unknown', {
        status: 404,
        host: '<b>x</b>.example.com',
      })
    ).text()
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;.example.com')
    expect(html).not.toContain('<b>x</b>')
  })

  it('is never run as a script by a widget tag that receives it', async () => {
    const res = await unavailableResponse(
      new Request('https://t1.example.com/api/widget/sdk.js'),
      'paused',
      {
        status: 503,
        host: 't1.example.com',
      }
    )
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })
})
