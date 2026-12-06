import { Fragment } from 'react'
import { Text } from '@react-email/components'
import { useEmailBranding } from '../branding'
import { typography } from './shared-styles'

/**
 * The workspace's footer text (Settings > Email > Sender), as plain escaped
 * text with its line breaks kept. Draws nothing when the workspace has none, so
 * an email without a footer is exactly what it was. Placed above the
 * unsubscribe and preference lines and the Powered by line, never instead of
 * them.
 *
 * Lines are separated with `<br>` and the block is `pre-line`: a client that
 * ignores one still breaks the lines.
 */
export function WorkspaceFooterText({ style }: { style?: React.CSSProperties }) {
  const lines = footerLines(useEmailBranding().footerText)
  if (!lines) return null
  return (
    <Text style={{ ...typography.footer, whiteSpace: 'pre-line', ...style }}>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {line}
        </Fragment>
      ))}
    </Text>
  )
}

/** The footer's lines, or null when there is nothing to show. */
function footerLines(text: string | null | undefined): string[] | null {
  const trimmed = text?.replace(/\r\n?/g, '\n').trim()
  return trimmed ? trimmed.split('\n') : null
}
