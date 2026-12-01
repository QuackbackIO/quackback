/**
 * The closing message's rating links carry words, not only faces: each link
 * reads as its word in the HTML (the face is hidden from screen readers) and
 * in the plain-text part, and the email asks dark-mode mail apps to keep its
 * light colours. A conversation already rated gets no rating words at all.
 *
 * Journeys: EML-BRAND-6, EML-BRAND-9.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  apiAs,
  conversationForMessage,
  conversationTypeId,
  mailText,
  personalKeyFor,
  sendColdMail,
  setConversationStatus,
  waitForMailMatching,
} from '../../support/email-journeys'
import { colourSchemeMetas, ratingLinks } from '../../product/email-brand'

const RESOLVED = 'marked this conversation as resolved'
const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']
const FACES = ['😞', '🙁', '😐', '🙂', '😄']

async function coldThread(request: APIRequestContext, from: string, marker: string) {
  const sent = await sendColdMail(request, {
    from,
    subject: `Closing words ${marker}`,
    text: `Help please ${marker}`,
  })
  expect(sent.http).toBe(200)
  const row = await conversationForMessage(sent.messageId)
  return { row, id: conversationTypeId(row.id) }
}

test(
  'EML-BRAND-6 the closing message has rating links that say what they mean, in HTML and plain text',
  { tag: '@core' },
  async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
    const thread = await coldThread(request, customerEmail, marker)
    const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
    try {
      await setConversationStatus(api, thread.id, 'closed')
    } finally {
      await api.dispose()
    }
    const mail = await waitForMailMatching({ to: customerEmail, body: RESOLVED })

    expect(ratingLinks(mail.HTML)).toEqual(
      WORDS.map((words, i) => ({ rating: String(i + 1), words }))
    )
    // The faces are still there, as decoration.
    for (const face of FACES) {
      expect(mail.HTML).toMatch(new RegExp(`<span[^>]*aria-hidden="true"[^>]*>${face}</span>`))
    }

    // Plain text: each word on its own line beside its own link.
    const lines = mail.Text.split('\n').filter((line) => line.includes('/csat?token='))
    expect(lines).toHaveLength(5)
    lines.forEach((line, i) => {
      expect(line.trim()).toMatch(
        new RegExp(`^${FACES[i]} ${WORDS[i]} https?://\\S+rating=${i + 1}$`)
      )
    })

    expect(colourSchemeMetas(mail.HTML)).toEqual({
      'color-scheme': 'light',
      'supported-color-schemes': 'light',
    })
  }
)

test(
  'EML-BRAND-9 a conversation already rated gets a closing message with no rating words',
  { tag: '@nightly' },
  async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
    const thread = await coldThread(request, customerEmail, marker)
    await supportDb()`
      UPDATE conversations SET csat_rating = 4, csat_submitted_at = now() WHERE id = ${thread.row.id}`
    const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
    try {
      await setConversationStatus(api, thread.id, 'closed')
    } finally {
      await api.dispose()
    }
    const mail = await waitForMailMatching({ to: customerEmail, body: RESOLVED })

    expect(ratingLinks(mail.HTML)).toEqual([])
    const text = mailText(mail)
    for (const words of ['Very bad', 'Great']) expect(text).not.toContain(words)
    expect(text).toContain('Not sorted? Just reply to this email')
  }
)
