/**
 * The five rating links both rating emails share: the closing message and the
 * workflow's rating request draw the same row, each link says its word (the
 * face is decoration), each link is a tile big enough to tap, and the row is a
 * plain table that neither floats nor depends on CSS a mail app may drop.
 */
import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { ConversationClosedEmail } from '../templates/conversation-closed'
import { CsatRequestEmail } from '../templates/csat-request'
import { EmailBrandingProvider } from '../branding'

const RATING_URLS = [1, 2, 3, 4, 5].map(
  (n) => `https://acme.example/csat?token=t&rating=${n}`
) as unknown as readonly [string, string, string, string, string]

const LABELS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great'] as const
const FACES = ['😞', '🙁', '😐', '🙂', '😄'] as const

const closing = () =>
  ConversationClosedEmail({ workspaceName: 'Acme', variant: 'closed', ratingUrls: RATING_URLS })
const request = () =>
  CsatRequestEmail({ promptText: 'How was it?', ratingUrls: RATING_URLS, workspaceName: 'Acme' })

/** Each rating anchor's words (face removed) and the cell it sits in. */
function ratingCells(html: string) {
  return [
    ...html.matchAll(
      /<td\b([^>]*)>\s*(?:<div>)?\s*<a\b[^>]*href="([^"]*rating=\d)"([^>]*)>([\s\S]*?)<\/a>/g
    ),
  ].map((m) => ({
    td: m[1]!,
    href: m[2]!.replaceAll('&amp;', '&'),
    a: m[3]!,
    words: m[4]!
      // Text between the tags, with the screen-reader-hidden face left out.
      .split(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/)
      .join('')
      .split(/<[^>]*>/)
      .join('')
      .replace(/\s+/g, ' ')
      .trim(),
  }))
}

/** The `<table>` that holds the rating cells. */
function ratingTable(html: string): string {
  const first = html.search(/<a\b[^>]*rating=1/)
  const start = html.lastIndexOf('<table', first)
  return html.slice(start, html.indexOf('>', start) + 1)
}

describe.each([
  ['the closing message', closing],
  ['the rating request', request],
])('%s rating links', (_, email) => {
  it('each link says its word, with the face hidden from screen readers', async () => {
    const html = await render(email())
    const cells = ratingCells(html)
    expect(cells.map((c) => c.href)).toEqual([...RATING_URLS])
    expect(cells.map((c) => c.words)).toEqual([...LABELS])
    for (const face of FACES) {
      expect(html).toMatch(new RegExp(`<span[^>]*aria-hidden="true"[^>]*>${face}</span>`))
    }
  })

  it('each link is its own cell at least 44px tall, so a phone can tap it', async () => {
    const cells = ratingCells(await render(email()))
    expect(cells).toHaveLength(5)
    for (const cell of cells) {
      // Height on the cell itself: Outlook ignores padding and min-height on a link.
      const height = Number(cell.td.match(/\bheight="(\d+)"/)?.[1] ?? 0)
      expect(height).toBeGreaterThanOrEqual(44)
      // A fifth of the row each, so the five tiles share the width evenly.
      expect(cell.td).toMatch(/\bwidth="20%"/)
      // The whole tile is the link where the client honours block links.
      expect(cell.a).toMatch(/display:block/)
    }
  })

  it('every cell is top-aligned, for Outlook too, so the faces share one line', async () => {
    const cells = ratingCells(await render(email()))
    expect(cells).toHaveLength(5)
    for (const cell of cells) {
      expect(cell.td).toMatch(/\bvalign="top"/)
      expect(cell.td).toMatch(/vertical-align:top/)
    }
  })

  it('a short label stays on one line, and a long one may wrap', async () => {
    const html = await render(email())
    // "Very bad" fits a tile, so it never breaks into two lines.
    expect(html).toMatch(/<span[^>]*white-space:nowrap[^>]*>Very bad<\/span>/)
  })

  it('the row is a layout table that does not float', async () => {
    const table = ratingTable(await render(email()))
    expect(table).toMatch(/role="presentation"/)
    expect(table).not.toMatch(/\balign="(left|right)"/)
    expect(table).not.toMatch(/float:/)
  })

  it('the plain-text version puts each word next to its own link', async () => {
    const text = await render(email(), { plainText: true })
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('rating='))
    expect(lines).toEqual(LABELS.map((label, i) => `${FACES[i]} ${label} ${RATING_URLS[i]}`))
  })
})

describe('both rating emails draw the same row', () => {
  it('the closing message and the rating request share one rating table', async () => {
    const [a, b] = await Promise.all([render(closing()), render(request())])
    const strip = (html: string) => {
      const start = html.lastIndexOf('<table', html.search(/<a\b[^>]*rating=1/))
      const end = html.indexOf('</table>', html.search(/<a\b[^>]*rating=5/))
      return html.slice(start, end)
    }
    expect(strip(a)).toBe(strip(b))
  })
})

describe('the rating request email', () => {
  it('asks for a pick and says a comment comes next, not "click a face"', async () => {
    const text = await render(request(), { plainText: true })
    expect(text).toContain('Pick the one that fits. You can add a comment next.')
    expect(text).not.toContain('Click a face')
  })
})

describe('the rating words in the workspace brand', () => {
  it('take the brand link colour, and the default grey without a brand', async () => {
    const palette = {
      primary: '#123456',
      primaryInk: '#ffffff',
      link: '#0b5394',
      radiusPx: 6,
      buttonShape: 'rounded' as const,
    }
    const branded = await render(
      <EmailBrandingProvider value={{ palette } as never}>{request()}</EmailBrandingProvider>
    )
    for (const cell of ratingCells(branded)) expect(cell.a).toMatch(/color:#0b5394/)
    for (const cell of ratingCells(await render(request()))) {
      expect(cell.a).toMatch(/color:#344054/)
    }
  })
})
