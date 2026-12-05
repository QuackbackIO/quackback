import { createIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
import ar from '@/locales/ar.json'
import de from '@/locales/de.json'
import es from '@/locales/es.json'
import fr from '@/locales/fr.json'
import nl from '@/locales/nl.json'
import pl from '@/locales/pl.json'
import ptBr from '@/locales/pt-br.json'
import ru from '@/locales/ru.json'
import uk from '@/locales/uk.json'

/**
 * The subscribers view fills `{time}` with a whole relative phrase from
 * <TimeAgo> ("vor 2 Stunden", "il y a 2 heures"), so a "since" word in front
 * of it doubles up ("seit vor 2 Stunden"). Each language's since word, as
 * the catalogue would write it.
 */
const SINCE: [string, Record<string, string>, RegExp][] = [
  ['de', de, /\bseit\b/i],
  ['fr', fr, /\bdepuis\b/i],
  ['es', es, /\bdesde\b/i],
  ['ar', ar, /منذ/],
  ['ru', ru, /(^|\s)с(\s|$)/i],
  ['pt-br', ptBr, /\bdesde\b/i],
  ['nl', nl, /\bsinds\b/i],
  ['pl', pl, /(^|\s)od(\s|$)/i],
  ['uk', uk, /(^|\s)з(\s|$)/i],
]

const TIMED_KEYS = [
  'admin.status.subscribersView.following',
  'admin.status.subscribersView.linkSent',
]

describe('subscriber times', () => {
  for (const [locale, messages, since] of SINCE) {
    it(`reads as one phrase around a relative time in ${locale}`, () => {
      const intl = createIntl({ locale, messages, onError: () => {} })
      const ago = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-2, 'hour')
      for (const id of TIMED_KEYS) {
        expect(messages[id], `${locale} ${id}`).toBeTruthy()
        const text = intl.formatMessage({ id }, { time: ago })
        expect(text).toContain(ago)
        expect(text.replace(ago, ''), `${locale} ${id}: ${text}`).not.toMatch(since)
      }
    })
  }
})
