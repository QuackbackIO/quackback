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
  const name = typeof row.authorName === 'string' ? sanitize(row.authorName).trim() : ''
  return labelled('', [visibility, role, name].filter(Boolean).join(' · '))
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
      if (typeof row.createdAt === 'string')
        lines.push(labelled('Sent', sanitize(row.createdAt), 9))
      if (typeof row.editedAt === 'string')
        lines.push(labelled('Edited', sanitize(row.editedAt), 9))
      if (typeof row.id === 'string') lines.push(labelled('ID', sanitize(row.id), 9))
      if (files.length) {
        lines.push(
          'Files    ' + files.length + (files.length === 1 ? ' attachment' : ' attachments')
        )
        for (const file of files) {
          if (object(file) && typeof file.name === 'string')
            lines.push(labelled('', sanitize(file.name), 9))
        }
      }
      for (const raw of content.split(/\r\n?|\n/)) {
        const line = sanitize(raw.replace(/\t/g, '    '))
        const lead = /^ */.exec(line)![0]
        const prefix = '  | ' + lead
        // Preserve preformatted text without copying deep padding on each wrap.
        lines.push(prefix.length > 20 ? '  | ' + line : labelled(prefix, line.slice(lead.length)))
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
