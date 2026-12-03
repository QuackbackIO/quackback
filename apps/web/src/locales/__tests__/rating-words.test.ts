// @vitest-environment node
/**
 * The rating page and the Messenger name the same five words as the rating
 * links in the email, in every language: a customer who clicked "Gaat wel"
 * must not land on a page, or see faces in the Messenger, that say "Oké".
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const DIR = fileURLToPath(new URL('..', import.meta.url))
const PAIRS = [
  ['widget.csat.rating.veryBad', 'email.csat.ratingVeryBad'],
  ['widget.csat.rating.bad', 'email.csat.ratingBad'],
  ['widget.csat.rating.okay', 'email.csat.ratingOkay'],
  ['widget.csat.rating.good', 'email.csat.ratingGood'],
  ['widget.csat.rating.great', 'email.csat.ratingGreat'],
] as const

describe('rating words', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'))

  it.each(files)('%s: the page and the email use the same words', (file) => {
    const catalog = JSON.parse(readFileSync(`${DIR}/${file}`, 'utf8')) as Record<string, string>
    for (const [page, email] of PAIRS) {
      expect(catalog[page], page).toBeDefined()
      expect(catalog[page], page).toBe(catalog[email])
    }
  })
})
