/**
 * Every email draws its buttons, links and accent bars in the workspace brand
 * when one is set, and exactly as before when none is. The header shows the
 * workspace name when a brand is set but no logo can show.
 */
import { describe, expect, it } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { render } from '@react-email/components'
import { EmailBrandingProvider, type EmailBranding, type EmailPalette } from '../branding'
import { DEFAULT_LOGO_URL } from '../templates/shared-styles'
import { TEMPLATE_SAMPLES } from './template-fixtures'
import { ChangelogPublishedEmail } from '../templates/changelog-published'
import { PasswordResetEmail } from '../templates/password-reset'

const PALETTE: EmailPalette = {
  primary: '#123456',
  primaryInk: '#fefefe',
  link: '#0b5394',
  radiusPx: 4,
  buttonShape: 'rounded',
}

const TODAY = { fill: '#FFD43B', ink: '#09090b', link: '#b45309' }

const withBranding = (branding: EmailBranding, element: ReactElement) =>
  createElement(EmailBrandingProvider, { value: branding, children: element })

const branded = (element: ReactElement, more: Partial<EmailBranding> = {}) =>
  render(withBranding({ wordmarkUrl: null, palette: PALETTE, ...more }, element))

/** The filled button styles in the email that carry this declaration. */
const buttonWith = (html: string, declaration: string) =>
  (html.match(/style="[^"]*"/g) ?? []).filter(
    (style) => style.includes(declaration) && style.includes('padding:14px 28px')
  )

describe('emails with no brand', () => {
  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    '%s renders the same with no branding, a null palette, or the defaults',
    async (_, sample) => {
      const plain = await render(sample.element())
      expect(await render(withBranding({ wordmarkUrl: null }, sample.element()))).toBe(plain)
      expect(
        await render(
          withBranding({ wordmarkUrl: null, palette: null, workspaceName: null }, sample.element())
        )
      ).toBe(plain)
      if (sample.button) {
        expect(buttonWith(plain, `background-color:${TODAY.fill}`)[0]).toContain(
          `color:${TODAY.ink}`
        )
        expect(buttonWith(plain, `background-color:${TODAY.fill}`)[0]).toContain(
          'border-radius:8px'
        )
      }
      if (sample.link && !sample.plain) expect(plain).toContain(`color:${TODAY.link}`)
    }
  )
})

describe('emails with a brand', () => {
  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    '%s draws its button, links and accents in the brand colours',
    async (_, sample) => {
      const html = await branded(sample.element())
      // None of the default colours is left.
      expect(html).not.toContain(TODAY.fill)
      expect(html).not.toContain(TODAY.link)
      if (sample.button) {
        const [button] = buttonWith(html, `background-color:${PALETTE.primary}`)
        expect(button).toBeDefined()
        expect(button).toContain(`color:${PALETTE.primaryInk}`)
        expect(button).toContain('border-radius:4px')
      }
      if (sample.link) expect(html).toContain(`color:${PALETTE.link}`)
      if (sample.accent) expect(html).toContain(PALETTE.primary)
      if (sample.plain) expect(html).not.toContain(PALETTE.primary)
    }
  )

  it('draws pill buttons when the brand uses pill buttons', async () => {
    const html = await branded(PasswordResetEmail({ resetLink: 'https://acme.example.com/r' }), {
      palette: { ...PALETTE, buttonShape: 'pill' },
    })
    expect(buttonWith(html, `background-color:${PALETTE.primary}`)[0]).toContain(
      'border-radius:9999px'
    )
  })
})

const LOGO_PNG = 'https://acme.example.com/api/storage/logos/2026/11/a-logo.png?email=1'
const LOGO_SVG = 'https://acme.example.com/api/storage/logos/2026/11/a-logo.SVG?email=1'
const WORDMARK_SVG = 'https://acme.example.com/api/storage/header-logos/2026/11/w.svg?email=1'

const changelog = (logoUrl?: string) =>
  ChangelogPublishedEmail({
    changelogTitle: 'Release',
    changelogUrl: 'https://acme.example.com/changelog/1',
    contentPreview: 'Preview',
    organizationName: 'Acme',
    unsubscribeUrl: 'https://acme.example.com/unsubscribe?token=t',
    logoUrl,
  })

/** The header name: bold, centred text in place of a logo. */
const NAME_HEADER =
  /<p[^>]*style="[^"]*font-weight:700[^"]*text-align:center[^"]*"[^>]*>Acme Inc<\/p>/

describe('email header logo', () => {
  it('shows the workspace name instead of the default logo when a brand is set and no logo is', async () => {
    const html = await branded(changelog(), { workspaceName: 'Acme Inc' })
    expect(html).not.toContain(DEFAULT_LOGO_URL)
    expect(html).toMatch(NAME_HEADER)
  })

  it('shows the workspace name with no brand and no logo too', async () => {
    const html = await render(
      withBranding({ wordmarkUrl: null, palette: null, workspaceName: 'Acme Inc' }, changelog())
    )
    expect(html).not.toContain(DEFAULT_LOGO_URL)
    expect(html).toMatch(NAME_HEADER)
  })

  it('keeps the default logo when no workspace is known', async () => {
    const html = await render(withBranding({ wordmarkUrl: null }, changelog()))
    expect(html).toContain(DEFAULT_LOGO_URL)
  })

  it('shows the square logo from branding when the template passes none', async () => {
    const html = await branded(changelog(), { workspaceName: 'Acme Inc', logoUrl: LOGO_PNG })
    expect(html).toContain(LOGO_PNG)
    expect(html).not.toContain(DEFAULT_LOGO_URL)
  })

  it('skips an SVG wordmark for the square logo', async () => {
    const html = await branded(changelog(LOGO_PNG), {
      workspaceName: 'Acme Inc',
      wordmarkUrl: WORDMARK_SVG,
    })
    expect(html).not.toContain(WORDMARK_SVG)
    expect(html).toContain(LOGO_PNG)
  })

  it('skips an SVG square logo for the workspace name, brand or not', async () => {
    for (const palette of [PALETTE, null]) {
      const html = await render(
        withBranding(
          { wordmarkUrl: WORDMARK_SVG, palette, workspaceName: 'Acme Inc' },
          changelog(LOGO_SVG)
        )
      )
      expect(html).not.toContain(LOGO_SVG)
      expect(html).not.toContain(WORDMARK_SVG)
      expect(html).not.toContain(DEFAULT_LOGO_URL)
      expect(html).toMatch(NAME_HEADER)
    }
  })

  it('labels the logo with the workspace name, not the product', async () => {
    const html = await branded(
      PasswordResetEmail({ resetLink: 'https://a.example/r', logoUrl: LOGO_PNG }),
      {
        workspaceName: 'Acme Inc',
      }
    )
    expect(html).toContain('alt="Acme Inc"')
    expect(html).not.toContain('alt="Quackback"')
  })
})
