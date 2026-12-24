import { Section, Text } from '@react-email/components'
import { typography, colors } from './shared-styles'
import { BrandLink } from './brand'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'

export const FILE_LINKS_MESSAGES = defineEmailMessages({
  heading: { id: 'email.fileLinks.heading', defaultMessage: 'Attachments' },
})

/** The most files one email lists; a post or a comment carries no more. */
export const MAX_EMAIL_FILE_LINKS = 10

/**
 * A file on a post or a comment, as an email names it. `url` is the file's
 * stable link, absolute: each request for it is checked against the reader's
 * right to see the post or comment, so it carries no storage link or token.
 */
export interface EmailFileLink {
  name: string
  /** The size, formatted ("184 KB"). */
  sizeLabel: string
  url: string
}

/**
 * A name on one line, read as written: a line break, a control character or a
 * bidi control (which could show "txt.exe" as "exe.txt") reads as a space.
 */
export function oneLine(name: string): string {
  let out = ''
  for (const ch of name) {
    const code = ch.codePointAt(0)!
    const control =
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    out += control ? ' ' : ch
  }
  return out.replace(/ {2,}/g, ' ').trim()
}

/**
 * The files a post or a comment carries, under its body: each name linked,
 * with its size. Names are rendered as text, never as markup, and never as
 * images inline. Nothing when there are none.
 */
export function FileLinks({
  files,
  i18n = ENGLISH_EMAIL,
}: {
  files?: readonly EmailFileLink[]
  i18n?: EmailLocale
}) {
  const shown = (files ?? []).slice(0, MAX_EMAIL_FILE_LINKS)
  if (shown.length === 0) return null
  return (
    <Section style={{ marginBottom: '16px' }}>
      <Text style={{ ...typography.textSmall, marginBottom: '4px', color: colors.textMuted }}>
        {i18n.t(FILE_LINKS_MESSAGES.heading)}
      </Text>
      {shown.map((file) => (
        <Text
          key={file.url}
          style={{ ...typography.textSmall, marginTop: '0', marginBottom: '2px' }}
        >
          <BrandLink href={file.url}>{oneLine(file.name)}</BrandLink>
          {file.sizeLabel ? ` (${file.sizeLabel})` : null}
        </Text>
      ))}
    </Section>
  )
}
