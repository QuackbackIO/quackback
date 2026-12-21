/**
 * The preformatted text of an email as HTML, with its addresses linked.
 *
 * The text is stored as it was written, so the links are made when it is
 * shown. A web address that starts with `http://` or `https://` and an email
 * address become links; nothing else does. What is written is the text,
 * escaped, and around each address a link of one fixed shape whose target has
 * been through `sanitizeUrl`: none of the text is ever written as markup.
 *
 * The text is read once, one run of characters between white space at a
 * time. A run longer than `MAX_PRE_LINK_CHARS` is not looked at, and no more
 * than `MAX_PRE_LINKS` links are written for a whole document, however many
 * blocks of text it holds, so the time taken follows the length of the text
 * and the page stays a size a browser can show.
 */
import { escapeHtmlAttr, sanitizeUrl } from '@/lib/shared/utils/sanitize'

/** The most links written for one document, across all its preformatted text. */
export const MAX_PRE_LINKS = 2_000
/** The longest run of characters that is looked at for an address. */
export const MAX_PRE_LINK_CHARS = 2_048

const SCHEME = /https?:\/\//i
const MAILTO = 'mailto:'

function isSpace(code: number): boolean {
  return code <= 0x20 || code === 0xa0
}

function isLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

/** A character of the name before the `@`: a letter, a digit or one of `._%+-`. */
function isNameChar(code: number): boolean {
  return (
    isLetter(code) ||
    isDigit(code) ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x25 ||
    code === 0x2b ||
    code === 0x2d
  )
}

/** A character of the domain after the `@`: a letter, a digit, a dot or a hyphen. */
function isDomainChar(code: number): boolean {
  return isLetter(code) || isDigit(code) || code === 0x2e || code === 0x2d
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Where an address is in a run of characters, and what it links to. */
interface Found {
  start: number
  end: number
  href: string
}

/** The characters that end a sentence or a quotation, which are not part of an address they follow. */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', "'", '"', ']', '}', '*'])

/** The web address in `run`, when it holds one. */
function webAddress(run: string): Found | null {
  const scheme = SCHEME.exec(run)
  if (!scheme) return null
  const start = scheme.index
  let end = run.length
  let opened = 0
  let closed = 0
  for (let i = start; i < end; i++) {
    const char = run[i]
    if (char === '<' || char === '>' || char === '"') end = i
    else if (char === '(') opened++
    else if (char === ')') closed++
  }
  // A closing bracket belongs to the address only when its opening bracket is inside it.
  while (end > start) {
    const last = run[end - 1]
    if (last === ')' && closed > opened) closed--
    else if (!TRAILING.has(last)) break
    end--
  }
  if (end <= start + scheme[0].length) return null
  const href = sanitizeUrl(run.slice(start, end))
  return href ? { start, end, href } : null
}

/** The email address in `run`, when it holds one. */
function emailAddress(run: string): Found | null {
  const at = run.indexOf('@')
  if (at <= 0) return null
  let start = at
  while (start > 0 && isNameChar(run.charCodeAt(start - 1))) start--
  while (start < at && run.charCodeAt(start) === 0x2e) start++
  let end = at + 1
  while (end < run.length && isDomainChar(run.charCodeAt(end))) end++
  while (end > at + 1 && !isLetter(run.charCodeAt(end - 1))) end--
  if (start === at || end === at + 1) return null
  // The domain ends with a dot and two letters or more.
  let ending = end
  while (ending > at + 1 && isLetter(run.charCodeAt(ending - 1))) ending--
  if (end - ending < 2 || ending - 1 <= at + 1 || run.charCodeAt(ending - 1) !== 0x2e) return null
  if (run.charCodeAt(at + 1) === 0x2e || run.includes('..', at)) return null
  const href = sanitizeUrl(MAILTO + run.slice(start, end))
  if (!href) return null
  // The link takes in a `mailto:` written before the address.
  const before = start - MAILTO.length
  if (before >= 0 && run.slice(before, start).toLowerCase() === MAILTO) start = before
  return { start, end, href }
}

/** How many more links may be written. One is shared by all the text of a document. */
export interface PreLinkBudget {
  left: number
}

/**
 * Call `visit` for each address in `text`, in order, with where it is and what
 * it links to, until `visit` returns false.
 */
function eachAddress(
  text: string,
  visit: (start: number, end: number, href: string) => boolean
): void {
  const length = text.length
  let at = 0
  while (at < length) {
    while (at < length && isSpace(text.charCodeAt(at))) at++
    const runStart = at
    while (at < length && !isSpace(text.charCodeAt(at))) at++
    if (at === runStart || at - runStart > MAX_PRE_LINK_CHARS) continue
    const run = text.slice(runStart, at)
    const found = webAddress(run) ?? emailAddress(run)
    if (found && !visit(runStart + found.start, runStart + found.end, found.href)) return
  }
}

/** What the addresses in `text` link to: the first `MAX_PRE_LINKS` of them. */
export function preTextLinks(text: string): string[] {
  const hrefs: string[] = []
  eachAddress(text, (_start, _end, href) => hrefs.push(href) < MAX_PRE_LINKS)
  return hrefs
}

/**
 * `text` as HTML: escaped, with each web and email address in it a link while
 * `budget` has links left. Each link written takes one from it.
 */
export function preTextHtml(text: string, budget: PreLinkBudget = { left: MAX_PRE_LINKS }): string {
  const out: string[] = []
  /** Where the text not yet written starts. */
  let written = 0
  if (budget.left > 0) {
    eachAddress(text, (start, end, href) => {
      out.push(
        escapeText(text.slice(written, start)),
        `<a href="${escapeHtmlAttr(href)}" class="text-primary underline" target="_blank" rel="noopener noreferrer">`,
        escapeText(text.slice(start, end)),
        '</a>'
      )
      written = end
      return --budget.left > 0
    })
  }
  out.push(escapeText(text.slice(written)))
  return out.join('')
}
