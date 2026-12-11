/**
 * A workspace with no brand, as the app's resolver reports it on a real send:
 * its name and square logo are known, its palette is null. Its emails keep
 * today's colours and buttons exactly; the header improves for everyone:
 * the logo is labelled with the workspace name, a sender that passes no logo
 * still shows the workspace's, and an SVG logo (which many mail clients do not
 * show) gives way to the name as text.
 */
import { describe, expect, it } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { render } from '@react-email/components'
import { EmailBrandingProvider, type EmailBranding } from '../branding'
import { EmailPoweredByProvider } from '../powered-by'
import { DEFAULT_LOGO_URL } from '../templates/shared-styles'
import { TEMPLATE_SAMPLES } from './template-fixtures'
import { PasswordResetEmail } from '../templates/password-reset'
import { RecoveryCodeUsedEmail } from '../templates/recovery-code-used'
import { ChangelogPublishedEmail } from '../templates/changelog-published'

const LOGO_PNG = 'https://acme.example.com/api/storage/logos/2026/11/a-logo.png?email=1'
const LOGO_SVG = 'https://acme.example.com/api/storage/logos/2026/11/a-logo.svg?email=1'

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What resolveWorkspaceEmailBranding returns for a workspace with a logo and no brand. */
const UNBRANDED: EmailBranding = {
  wordmarkUrl: null,
  logoUrl: LOGO_PNG,
  workspaceName: 'Acme Inc',
  palette: null,
}

const asSent = (element: ReactElement, branding: EmailBranding = UNBRANDED) =>
  render(createElement(EmailBrandingProvider, { value: branding, children: element }))

/**
 * Every inline style, in order, after the header (logo or name) section. The
 * plain conversation emails have no header: all their styles count.
 */
const bodyStyles = (html: string) => {
  const header = html.indexOf('padding-bottom:32px')
  const body = header < 0 ? html : html.slice(header)
  const afterHeader = header < 0 ? body : body.slice(body.indexOf('</table>'))
  return afterHeader.match(/style="[^"]*"/g) ?? []
}

describe('an unbranded workspace on a real send', () => {
  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    '%s keeps exactly today’s colours and buttons',
    async (_, sample) => {
      const today = await render(sample.element())
      const sent = await asSent(sample.element())
      expect(bodyStyles(today).length).toBeGreaterThan(5)
      expect(bodyStyles(sent)).toEqual(bodyStyles(today))
      if (sample.button) expect(sent).toContain('background-color:#FFD43B')
      if (sample.link && !sample.plain) expect(sent).toContain('color:#b45309')
    }
  )

  it('labels the logo with the workspace name where the template names none', async () => {
    const html = await asSent(PasswordResetEmail({ resetLink: 'https://acme.example.com/r' }))
    expect(html).toMatch(new RegExp(`<img[^>]*alt="Acme Inc"[^>]*src="${escapeRegExp(LOGO_PNG)}"`))
    expect(html).not.toContain('alt="Quackback"')
    expect(html).not.toContain(DEFAULT_LOGO_URL)
  })

  it('shows the workspace logo in an email whose sender passes none (recovery code used)', async () => {
    const element = RecoveryCodeUsedEmail({ workspaceName: 'Acme Inc', occurredAt: 'now' })
    expect(await render(element)).toContain(DEFAULT_LOGO_URL)
    const html = await asSent(element)
    expect(html).toContain(LOGO_PNG)
    expect(html).not.toContain(DEFAULT_LOGO_URL)
  })

  it('shows the name as text in place of an SVG logo', async () => {
    const html = await asSent(
      ChangelogPublishedEmail({
        changelogTitle: 'Release',
        changelogUrl: 'https://acme.example.com/changelog/1',
        contentPreview: 'Preview',
        organizationName: 'Acme',
        unsubscribeUrl: 'https://acme.example.com/unsubscribe?token=t',
        logoUrl: LOGO_SVG,
      })
    )
    expect(html).not.toContain(LOGO_SVG)
    expect(html).not.toContain(DEFAULT_LOGO_URL)
    expect(html).toMatch(/<p[^>]*font-weight:700[^>]*>Acme Inc<\/p>/)
  })

  it('shows the workspace name for a workspace with no logo and no brand', async () => {
    const html = await asSent(PasswordResetEmail({ resetLink: 'https://acme.example.com/r' }), {
      ...UNBRANDED,
      logoUrl: null,
    })
    expect(html).not.toContain(DEFAULT_LOGO_URL)
    expect(html).toMatch(/<p[^>]*font-weight:700[^>]*>Acme Inc<\/p>/)
  })

  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    "%s shows the workspace's logo, and Powered by last of all",
    async (_, sample) => {
      const html = await asSent(sample.element())
      expect(html).toContain(LOGO_PNG)
      expect(html).not.toContain(DEFAULT_LOGO_URL)
      expect(html.replace(/<[^>]*>/g, ' ').trim()).toMatch(/Powered by Quackback$/)
    }
  )

  it('shows the workspace name, never the default logo, once branding removal is bought', async () => {
    const element = PasswordResetEmail({ resetLink: 'https://acme.example.com/r' })
    const bought = (branding: EmailBranding) =>
      render(
        createElement(EmailPoweredByProvider, {
          value: false,
          children: createElement(EmailBrandingProvider, { value: branding, children: element }),
        })
      )
    const named = await bought({ ...UNBRANDED, logoUrl: null })
    expect(named).toMatch(/<p[^>]*font-weight:700[^>]*>Acme Inc<\/p>/)
    expect(named).not.toContain('quackback.io')
    expect(await bought({ wordmarkUrl: null })).not.toContain('quackback.io')
    expect(await bought(UNBRANDED)).toContain(LOGO_PNG)
  })
})
