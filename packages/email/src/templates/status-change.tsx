import { Column, Heading, Row, Section, Text } from '@react-email/components'
import { EmailLayout, NotificationFooter, feedbackFooterReason } from './email-layout'
import { typography, colors } from './shared-styles'
import { withLineBreaks } from './line-breaks'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { AccentColumn, BrandButton } from './brand'
import { FileLinks, type EmailFileLink } from './file-links'

export const STATUS_CHANGE_MESSAGES = defineEmailMessages({
  headlineAuthor: {
    id: 'email.statusChange.headlineAuthor',
    defaultMessage: 'Your feedback is now {status}',
  },
  headlineFollower: {
    id: 'email.statusChange.headlineFollower',
    defaultMessage: 'A post you follow is now {status}',
  },
  bodyAuthor: {
    id: 'email.statusChange.bodyAuthor',
    defaultMessage: 'The status of your feedback has been updated on {workspace}.',
  },
  bodyFollower: {
    id: 'email.statusChange.bodyFollower',
    defaultMessage: 'The status of a post you follow has been updated on {workspace}.',
  },
  cta: { id: 'email.statusChange.cta', defaultMessage: 'View feedback' },
  commentBy: { id: 'email.statusChange.commentBy', defaultMessage: '{name} wrote:' },
})
const M = STATUS_CHANGE_MESSAGES

/** The heading, which is also the subject line; the status name stays as the team wrote it. */
export function statusChangeHeadline(
  status: string,
  isPostAuthor: boolean,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  return i18n.t(isPostAuthor ? M.headlineAuthor : M.headlineFollower, { status })
}

interface StatusChangeEmailProps {
  postTitle: string
  postUrl: string
  previousStatus: string
  newStatus: string
  organizationName: string
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  /** The reader wrote the post. Everyone else follows it (voted, commented or subscribed). */
  isPostAuthor?: boolean
  /** The comment the teammate posted with the change, as plain text. */
  comment?: StatusChangeComment
  i18n?: EmailLocale
}

export interface StatusChangeComment {
  authorName: string
  text: string
  /** The comment's files, linked by their stable links. */
  attachments?: readonly EmailFileLink[]
}

function capitalizeStatus(status: string): string {
  return status
    .split(/[_\s]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

export function StatusChangeEmail({
  postTitle,
  postUrl,
  previousStatus,
  newStatus,
  organizationName,
  unsubscribeUrl,
  preferencesUrl,
  logoUrl,
  isPostAuthor = false,
  comment,
  i18n = ENGLISH_EMAIL,
}: StatusChangeEmailProps) {
  const { t } = i18n
  const formattedNewStatus = capitalizeStatus(newStatus)
  const formattedPreviousStatus = capitalizeStatus(previousStatus)
  const headline = statusChangeHeadline(formattedNewStatus, isPostAuthor, i18n)

  return (
    <EmailLayout preview={headline} logoUrl={logoUrl} logoAlt={organizationName} i18n={i18n}>
      {/* Content */}
      <Heading style={typography.h1}>{headline}</Heading>
      <Text style={typography.text}>
        {t(isPostAuthor ? M.bodyAuthor : M.bodyFollower, { workspace: organizationName })}
      </Text>

      {/* Post Title */}
      <Section
        style={{
          backgroundColor: colors.surfaceMuted,
          borderRadius: '8px',
          padding: '16px 20px',
          marginBottom: '24px',
        }}
      >
        <Text style={{ ...typography.text, marginTop: '0', marginBottom: '0', fontWeight: '600' }}>
          {postTitle}
        </Text>
      </Section>

      {/* Status Change */}
      <Text style={typography.text}>
        {formattedPreviousStatus}
        {' \u2192 '}
        <strong>{formattedNewStatus}</strong>
      </Text>

      {/* The team's comment on the change, when there is one: its text, its
          files, or both. Row/Column, not border-left, for Outlook. The text is
          plain, so it renders as text. */}
      {comment && (comment.text.trim() || comment.attachments?.length) ? (
        <Row style={{ marginBottom: '24px' }}>
          <AccentColumn />
          <Column style={{ paddingLeft: '16px' }}>
            <Text
              style={{
                ...typography.textSmall,
                marginTop: '0',
                marginBottom: '4px',
                color: colors.textMuted,
              }}
            >
              {t(M.commentBy, { name: comment.authorName })}
            </Text>
            {comment.text.trim() ? (
              <Text style={{ ...typography.text, marginTop: '0', marginBottom: '0' }}>
                {withLineBreaks(comment.text.trim())}
              </Text>
            ) : null}
            <FileLinks files={comment.attachments} i18n={i18n} />
          </Column>
        </Row>
      ) : null}

      {/* CTA Button */}
      <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
        <BrandButton href={postUrl}>{t(M.cta)}</BrandButton>
      </Section>

      {/* Footer */}
      <NotificationFooter
        reason={feedbackFooterReason(isPostAuthor, i18n)}
        unsubscribeUrl={unsubscribeUrl}
        preferencesUrl={preferencesUrl}
        i18n={i18n}
      />
    </EmailLayout>
  )
}
