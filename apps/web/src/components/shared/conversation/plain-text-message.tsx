import { memo, type ReactNode } from 'react'
import { cn } from '@/lib/shared/utils'
import { sanitizeUrl } from '@/lib/shared/utils/sanitize'

/** A bare web address: `http(s)://` up to the next space, quote or angle bracket. */
const WEB_ADDRESS_RE = /https?:\/\/[^\s<>"']+/gi

/** Punctuation that ends a sentence or a bracket around an address, not the
 *  address. `*`, `_` and `~` are here on purpose: people wrap an address in
 *  them for emphasis (`*https://a.test/x*`), and the link should be the address
 *  inside. The cost is that an address really ending in one of them links
 *  without it; the text itself is always shown in full. */
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '*', '_', '~', ')', ']', '}'])

const CLOSER_TO_OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The address without the punctuation that follows it in the sentence. A
 *  closing bracket stays while the address holds an opening one to match it. */
function trimAddress(candidate: string): string {
  // Brackets the address opened and has not closed yet, counted in one pass so
  // a long run of closing brackets costs no more than its length.
  const unmatched: Record<string, number> = { '(': 0, '[': 0, '{': 0 }
  const surplus: Record<string, number> = { ')': 0, ']': 0, '}': 0 }
  for (const char of candidate) {
    if (char in unmatched) unmatched[char]++
    else if (char in surplus) {
      const opener = CLOSER_TO_OPENER[char]
      if (unmatched[opener] > 0) unmatched[opener]--
      else surplus[char]++
    }
  }
  let end = candidate.length
  while (end > 0) {
    const last = candidate[end - 1]
    if (!TRAILING_PUNCTUATION.has(last)) break
    if (last in surplus) {
      if (surplus[last] === 0) break
      surplus[last]--
    }
    end--
  }
  return candidate.slice(0, end)
}

/** Text with its bare web addresses as links and every other character as it is. */
function linkAddresses(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(WEB_ADDRESS_RE)) {
    const address = trimAddress(match[0])
    const href = sanitizeUrl(address)
    if (!href) continue
    if (match.index > last) parts.push(text.slice(last, match.index))
    parts.push(
      <a
        key={match.index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {address}
      </a>
    )
    last = match.index + address.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/**
 * A message that was sent as plain text (a text-only email), shown as the
 * characters the sender typed. Nothing is read as markup, so `*`, `_`, `#`,
 * `>`, `|`, brackets and backslashes stay visible and every line break and
 * indent is kept; bare web addresses become links. The whole text is one block
 * of text nodes, so its cost grows with its length alone.
 */
export const PlainTextMessage = memo(function PlainTextMessage({
  text,
  className,
}: {
  text: string
  className?: string
}) {
  return (
    <div
      data-plain-text-message=""
      className={cn(
        'min-w-0 max-w-full whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]',
        className
      )}
    >
      {linkAddresses(text)}
    </div>
  )
})
