/**
 * The last parts of emails in the workspace brand: mail apps in dark mode are
 * asked to keep the light brand colours, and the closing message's rating
 * links carry words and not only faces. (Every email taking the same square
 * logo is guarded in the app: hooks-new-device-notification.test.ts and
 * EML-BRAND-7.)
 */
import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { TEMPLATE_SAMPLES } from './template-fixtures'
import { ConversationClosedEmail } from '../templates/conversation-closed'
import type { EmailLocale } from '../i18n'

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
      // Text between the tags, with the screen-reader-hidden face left out.
      .split(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/)
      .join('')
      .split(/<[^>]*>/)
      .join('')
      .replace(/\s+/g, ' ')
      .trim(),
  }))
}

describe('the closing message rating links', () => {
  it('the row of ratings sits above the reply line instead of floating beside it', async () => {
    const html = await render(closing())
    // A table with align="left" floats, so the text after it wraps beside the faces.
    const table = html.match(/<table\b[^>]*max-width:360px[^>]*>/)?.[0] ?? ''
    expect(table).not.toBe('')
    expect(table).not.toMatch(/\balign="(left|right)"/)
  })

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
    for (const label of LABELS) expect(html).not.toContain(`>${label}<`)
  })
})
