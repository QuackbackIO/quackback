/**
 * Upper bound on how many lines of an incoming message reach the rich
 * document parser.
 *
 * An email body is converted to markdown and the markdown is parsed into the
 * rich document. The number of lines in a message is chosen by whoever sends
 * it, so the parser reads a bounded number of them: a message with more keeps
 * its start as rich content and loses the rest. The plain-text part, when the
 * message has one, is not affected.
 *
 * What counts is a line that carries content of its own: a paragraph, a list
 * item, a table row, one line of a quoted or line-broken block. Blank lines
 * are not counted. Neither are the lines of a fenced code block, which the
 * parser reads as one node whatever its length, so a long pasted log or
 * listing is kept whole. The cut falls at the start of a line, never inside
 * one.
 */

/** Most counted markdown lines parsed from one message. */
export const MAX_INBOUND_MARKDOWN_LINES = 2500

export interface CappedEmailMarkdown {
  markdown: string
  /** Counted lines in the input. */
  lines: number
  /** True when the input had more counted lines than the limit and `markdown` is a prefix of it. */
  truncated: boolean
}

const SPACE = 0x20
const TAB = 0x09
const CARRIAGE_RETURN = 0x0d
const BACKTICK = 0x60
const TILDE = 0x7e

interface Fence {
  char: number
  length: number
}

function isBlankLine(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    if (code !== SPACE && code !== TAB && code !== CARRIAGE_RETURN) return false
  }
  return true
}

/**
 * The run of fence characters a line starts with, after at most three spaces:
 * three or more backticks or tildes. Null when the line starts with anything
 * else. `rest` is where the run ends.
 */
function fenceRun(text: string, start: number, end: number): (Fence & { rest: number }) | null {
  let i = start
  while (i < end && i - start < 3 && text.charCodeAt(i) === SPACE) i++
  const char = text.charCodeAt(i)
  if (char !== BACKTICK && char !== TILDE) return null
  const runStart = i
  while (i < end && text.charCodeAt(i) === char) i++
  const length = i - runStart
  return length >= 3 ? { char, length, rest: i } : null
}

/** Does this line open a fenced code block? A backtick fence carries no backtick after its run. */
function openingFence(text: string, start: number, end: number): Fence | null {
  const run = fenceRun(text, start, end)
  if (!run) return null
  if (run.char === BACKTICK) {
    for (let i = run.rest; i < end; i++) if (text.charCodeAt(i) === BACKTICK) return null
  }
  return { char: run.char, length: run.length }
}

/** Does this line close `fence`? Same character, at least as long, nothing after it. */
function closesFence(text: string, start: number, end: number, fence: Fence): boolean {
  const run = fenceRun(text, start, end)
  if (!run || run.char !== fence.char || run.length < fence.length) return false
  return isBlankLine(text, run.rest, end)
}

/**
 * Bound markdown to `limit` counted lines. Shorter input is returned as is.
 */
export function capEmailMarkdown(
  markdown: string,
  limit: number = MAX_INBOUND_MARKDOWN_LINES
): CappedEmailMarkdown {
  let lines = 0
  let cut = -1
  let fence: Fence | null = null
  let start = 0
  while (start < markdown.length) {
    const newline = markdown.indexOf('\n', start)
    const end = newline === -1 ? markdown.length : newline
    if (fence) {
      if (closesFence(markdown, start, end, fence)) fence = null
    } else if (!isBlankLine(markdown, start, end)) {
      // The opening line of a fence is counted, so each code block costs one.
      lines++
      if (lines === limit + 1) cut = start
      fence = openingFence(markdown, start, end)
    }
    start = end + 1
  }
  if (cut === -1) return { markdown, lines, truncated: false }
  return { markdown: markdown.slice(0, cut), lines, truncated: true }
}
