/**
 * A logo too pale to read on the white email card is passed over like an SVG
 * one: the header takes the next mark in the logo rule (wordmark, then square
 * logo, then the workspace name as text). The app decides which logos are
 * pale from their pixels (pale-logo.ts) and lists them in the branding.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { render } from '@react-email/components'
import { EmailBrandingProvider, type EmailBranding } from '../branding'
import { StatusChangeEmail } from '../templates/status-change'
import { DEFAULT_LOGO_URL } from '../templates/shared-styles'

const WORDMARK = 'https://acme.example/storage/header-logos/white-wordmark.png'
const SQUARE = 'https://acme.example/storage/logos/square.png'

const status = (logoUrl?: string) =>
  StatusChangeEmail({
    postTitle: 'Dark mode',
    postUrl: 'https://acme.example/b/f/posts/dark-mode',
    previousStatus: 'Planned',
    newStatus: 'In Progress',
    organizationName: 'Acme Inc',
    unsubscribeUrl: 'https://acme.example/unsub',
    logoUrl,
  })

const renderWith = (branding: EmailBranding, logoUrl?: string) =>
  render(createElement(EmailBrandingProvider, { value: branding, children: status(logoUrl) }))

/** The image sources in the email, in order. */
const images = (html: string) => [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map((m) => m[1])
const NAME_HEADER = /<p[^>]*font-weight:700[^>]*>Acme Inc<\/p>/

describe('a logo too pale for the white card', () => {
  it('a pale wordmark gives way to a square logo that shows', async () => {
    const html = await renderWith({
      wordmarkUrl: WORDMARK,
      logoUrl: SQUARE,
      workspaceName: 'Acme Inc',
      paleLogoUrls: [WORDMARK],
    })
    expect(images(html)).toEqual([SQUARE])
  })

  it('a pale wordmark and a pale square logo give way to the name, with no brand colour set', async () => {
    const html = await renderWith({
      wordmarkUrl: WORDMARK,
      logoUrl: SQUARE,
      workspaceName: 'Acme Inc',
      palette: null,
      paleLogoUrls: [WORDMARK, SQUARE],
    })
    expect(images(html)).toEqual([])
    expect(html).not.toContain(DEFAULT_LOGO_URL)
    expect(html).toMatch(NAME_HEADER)
  })

  it('a pale square logo passed in by the template gives way to the name', async () => {
    const html = await renderWith(
      { wordmarkUrl: null, logoUrl: SQUARE, workspaceName: 'Acme Inc', paleLogoUrls: [SQUARE] },
      SQUARE
    )
    expect(images(html)).toEqual([])
    expect(html).toMatch(NAME_HEADER)
  })

  it('a logo that shows is drawn as before', async () => {
    const html = await renderWith({
      wordmarkUrl: WORDMARK,
      logoUrl: SQUARE,
      workspaceName: 'Acme Inc',
      paleLogoUrls: [],
    })
    expect(images(html)).toEqual([WORDMARK])
    expect(html).not.toMatch(NAME_HEADER)
  })
})
