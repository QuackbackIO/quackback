/**
 * The last parts of emails in the workspace brand: mail apps in dark mode are
 * asked to keep the light brand colours, the closing message's rating links
 * carry words and not only faces, and every email takes its square logo from
 * the same place.
 */
import { describe, expect, it } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { render } from '@react-email/components'
import { EmailBrandingProvider, type EmailBranding } from '../branding'
import { TEMPLATE_SAMPLES } from './template-fixtures'
import { ConversationClosedEmail } from '../templates/conversation-closed'
import { NewSignInEmail } from '../templates/new-sign-in'
import { MagicLinkEmail } from '../templates/magic-link'
import { PasswordResetEmail } from '../templates/password-reset'
import type { EmailLocale } from '../i18n'

const withBranding = (branding: EmailBranding, element: ReactElement) =>
  createElement(EmailBrandingProvider, { value: branding, children: element })

/** A meta tag with this name and content, in either attribute order. */
const metaTag = (name: string, content: string) =>
  new RegExp(`<meta(?=[^>]*\\bname="${name}")(?=[^>]*\\bcontent="${content}")[^>]*>`, 'i')

describe('dark-mode mail apps keep the brand colours', () => {
  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    '%s asks for the light colour scheme',
    async (_, sample) => {
      const html = await render(sample.element())
      const head = html.slice(0, html.indexOf('</head>'))
      expect(head).toMatch(metaTag('color-scheme', 'light'))
      expect(head).toMatch(metaTag('supported-color-schemes', 'light'))
    }
  )
})

const RATING_URLS = [1, 2, 3, 4, 5].map(
  (n) => `https://acme.example/csat?token=t&rating=${n}`
) as unknown as readonly [string, string, string, string, string]

const LABELS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great'] as const

const closing = (i18n?: EmailLocale) =>
  ConversationClosedEmail({
    workspaceName: 'Acme',
    variant: 'closed',
    csatPrompt: 'How did we do?',
    ratingUrls: RATING_URLS,
    i18n,
  })

/** Each anchor's href and the words inside it, markup removed. */
function anchors(html: string): Array<{ href: string; text: string }> {
  return [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: m[1]!.replaceAll('&amp;', '&'),
    text: m[2]!
      .replace(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  }))
}

describe('the closing message rating links', () => {
  it('each rating link says what it means, with the face hidden from screen readers', async () => {
    const html = await render(closing())
    const rating = anchors(html).filter((a) => a.href.includes('rating='))
    expect(rating.map((a) => a.href)).toEqual([...RATING_URLS])
    // The link's accessible name is its words: the face is decoration.
    expect(rating.map((a) => a.text)).toEqual([...LABELS])
    for (const face of ['😞', '🙁', '😐', '🙂', '😄']) {
      expect(html).toMatch(new RegExp(`<span[^>]*aria-hidden="true"[^>]*>${face}</span>`))
    }
  })

  it('the plain-text version puts each word next to its own link', async () => {
    const text = await render(closing(), { plainText: true })
    const faces = ['😞', '🙁', '😐', '🙂', '😄']
    const lines = text.split('\n').filter((line) => line.includes('rating='))
    expect(lines).toEqual(LABELS.map((label, i) => `${faces[i]} ${label} ${RATING_URLS[i]}`))
  })

  it('the words come from the reader language', async () => {
    const words: Record<string, string> = {
      'email.csat.ratingVeryBad': 'Sehr schlecht',
      'email.csat.ratingBad': 'Schlecht',
      'email.csat.ratingOkay': 'Okay',
      'email.csat.ratingGood': 'Gut',
      'email.csat.ratingGreat': 'Super',
    }
    const german: EmailLocale = {
      lang: 'de',
      dir: 'ltr',
      t: (m) => words[m.id] ?? m.defaultMessage,
    }
    const rating = anchors(await render(closing(german))).filter((a) => a.href.includes('rating='))
    expect(rating.map((a) => a.text)).toEqual(Object.values(words))
  })

  it('no rating links means no rating words', async () => {
    const html = await render(ConversationClosedEmail({ workspaceName: 'Acme', variant: 'closed' }))
    for (const label of LABELS.filter((l) => l !== 'Okay')) expect(html).not.toContain(label)
  })
})

describe('one square logo for every email', () => {
  const LOGO = 'https://acme.example/api/storage/logos/acme.png?email=1'
  const logoSrcs = (html: string) =>
    [...html.matchAll(/<img\b[^>]*src="([^"]*)"/g)].map((m) => m[1]!.replaceAll('&amp;', '&'))

  it('the new sign-in email shows the same logo as the other emails, from the branding', async () => {
    const brand: EmailBranding = { wordmarkUrl: null, logoUrl: LOGO, workspaceName: 'Acme' }
    const signIn = await render(
      withBranding(
        brand,
        NewSignInEmail({
          workspaceName: 'Acme',
          occurredAt: '29 Nov 2026, 10:00 UTC',
          ipAddress: '203.0.113.42',
          userAgent: 'Chrome on Windows',
        })
      )
    )
    const magic = await render(
      withBranding(
        brand,
        MagicLinkEmail({
          signInUrl: 'https://acme.example/s',
          code: '123456',
          workspaceName: 'Acme',
        })
      )
    )
    const reset = await render(
      withBranding(
        brand,
        PasswordResetEmail({ resetLink: 'https://acme.example/r', workspaceName: 'Acme' })
      )
    )
    expect(logoSrcs(signIn)).toEqual([LOGO])
    expect(logoSrcs(magic)).toEqual(logoSrcs(signIn))
    expect(logoSrcs(reset)).toEqual(logoSrcs(signIn))
  })
})
