import measure from 'fast-string-truncated-width'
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

// Wrap long words as well as sentences. A terminal would otherwise put
// the overflow in the first column, where message headings start.
function wrap(lines: string[], prefix: string, value: string) {
  const text = sanitize(value).replace(/[\u2028\u2029]/g, ' ')
  const limit = Math.max(24, process.stdout.columns || 80) - prefix.length
  const padding = ' '.repeat(prefix.length)
  let segments: Intl.Segments | undefined
  let from = 0
  do {
    const rest = text.slice(from)
    const { index, truncated } = measure(rest, { limit })
    const start = from ? padding : prefix
    if (!truncated) {
      lines.push(start + rest)
      return
    }
    const space = rest.lastIndexOf(' ', index)
    if (space > 0) {
      lines.push(start + rest.slice(0, space))
      from += space + 1
    } else {
      // Keep a character together even if the width estimate falls inside it.
      segments ??= new Intl.Segmenter().segment(text)
      const next = segments.containing(from + index)
      const end = !next ? text.length : next.index > from ? next.index : from + next.segment.length
      lines.push(start + text.slice(from, end))
      from = end
    }
  } while (from < text.length)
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
