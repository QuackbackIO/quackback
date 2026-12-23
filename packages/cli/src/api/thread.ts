import { eastAsianWidth } from 'get-east-asian-width'
import { labelled, object, sanitize, type RecordData } from '../result'
import { isId } from './types'

function heading(row: RecordData) {
  const role =
    row.senderType === 'visitor'
      ? 'Customer'
      : row.senderType === 'agent'
        ? 'Agent'
        : row.senderType === 'system'
          ? 'System'
          : 'Unknown sender'
  const visibility =
    row.isInternal === true
      ? row.senderType === 'system'
        ? 'Internal event'
        : 'Internal note'
      : row.isInternal === false
        ? 'Message'
        : 'Visibility unknown'
  return labelled('', visibility + ' · ' + role)
}

let characters: Intl.Segmenter | undefined

// Keep graphemes together. Count each visible part of a joined emoji so
// the line also fits terminals that display the parts separately. Assume
// one column for ambiguous letters such as Cyrillic, as most terminals do.
function columns(segment: string) {
  if (segment.length === 1 && segment.charCodeAt(0) < 128) return 1
  let width = 0
  let previous = 0
  for (const part of segment) {
    // A variation selector or enclosing keycap widens the preceding
    // character. A spacing mark after it still needs its own column.
    if (part === '\uFE0F' || part === '\u20E3') {
      if (previous !== 2) width++
      previous = 2
      continue
    }
    if (/[\p{Mn}\p{Me}\u200c\u200d]/u.test(part)) continue
    // Some terminals also draw the circled numbers 10 to 80 as wide.
    previous = /[\u3248-\u324f\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Co}\p{Cn}]/u.test(
      part
    )
      ? 2
      : eastAsianWidth(part.codePointAt(0)!)
    width += previous
  }
  return Math.max(1, width)
}

// Walk the line once. Remember the width up to the last space so we can
// carry the next word onto a new line without measuring the suffix again.
function wrap(lines: string[], prefix: string, value: string) {
  const text = sanitize(value).replace(/[\u2028\u2029]/g, ' ')
  const limit = Math.max(24, process.stdout.columns || 80) - prefix.length
  const padding = ' '.repeat(prefix.length)
  let from = 0
  let used = 0
  let space = -1
  let throughSpace = 0
  const emit = (end: number) => lines.push((from ? padding : prefix) + text.slice(from, end))

  // ASCII needs no grapheme segmentation, even for a large thread.
  const parts = /[^\x20-\x7e]/.test(text)
    ? (characters ??= new Intl.Segmenter('en', { granularity: 'grapheme' })).segment(text)
    : text
  let next = 0
  for (const part of parts) {
    const segment = typeof part === 'string' ? part : part.segment
    const index = next
    next += segment.length
    const width = columns(segment)
    used += width
    if (segment === ' ' && index > from) {
      space = index
      throughSpace = used
    }
    if (used <= limit || index === from) continue
    if (space > from) {
      emit(space)
      from = space + 1
      used -= throughSpace
      space = -1
      if (used <= limit || index === from) continue
    }
    // No break fits, even after moving the last word. Split the word.
    emit(index)
    from = index
    used = width
  }
  if (from < text.length || !text) emit(text.length)
}

// Each message is a block. Keep line breaks and indent every body line so a
// quoted message or a pasted heading cannot be confused with the next author.
export function thread(
  rows: RecordData[],
  key: 'before' | 'cursor',
  cursor: string | null | undefined,
  named: boolean
) {
  const messages = rows
    .map((row) => {
      const content = typeof row.content === 'string' ? row.content : ''
      const files = Array.isArray(row.attachments) ? row.attachments : []
      const lines = [heading(row)]
      const name = typeof row.authorName === 'string' ? sanitize(row.authorName).trim() : ''
      if (name) wrap(lines, '  Name   ', name)
      if (typeof row.createdAt === 'string') wrap(lines, 'Sent     ', row.createdAt)
      if (typeof row.editedAt === 'string') wrap(lines, 'Edited   ', row.editedAt)
      if (typeof row.id === 'string') lines.push(labelled('ID', sanitize(row.id), 9))
      if (files.length) {
        lines.push(
          'Files    ' + files.length + (files.length === 1 ? ' attachment' : ' attachments')
        )
        for (const file of files) {
          if (object(file) && typeof file.name === 'string') wrap(lines, '         ', file.name)
        }
      }
      const maxIndent = Math.min(16, Math.floor((process.stdout.columns || 80) / 3))
      for (const raw of content.split(/\r\n?|\n/)) {
        const line = raw.replace(/\t/g, '    ')
        const lead = /^ */.exec(line)![0]
        // Preserve preformatted text without repeating deep padding on each wrap.
        if (lead.length > maxIndent) wrap(lines, '  | ', line)
        else wrap(lines, '  | ' + lead, line.slice(lead.length))
      }
      return lines.join('\n')
    })
    .join('\n\n')
  if (!cursor) return messages
  const how = !isId(cursor, 'conversation_msg')
    ? 'Use the cursor in the JSON response.'
    : named
      ? 'Continue with --' + key + ' ' + cursor
      : 'Use "' + key + '":"' + cursor + '" in --query.'
  return messages + '\n\nOlder messages are available.\n' + how
}
