import { Section, Text } from '@react-email/components'
import { EmailLayout } from './email-layout'
import { BrandLink } from './brand'
import { ENGLISH_EMAIL, type EmailLocale } from '../i18n'
import { CSAT_MESSAGES as M, RatingLinks } from './rating-links'
import { WorkspaceFooterText } from './footer-text'

export interface ConversationClosedEmailProps {
  workspaceName: string
  variant: 'closed' | 'auto_closed'
  viewUrl?: string
  csatPrompt?: string
  ratingUrls?: readonly [string, string, string, string, string]
  /** Workspace logo; absent = the branding the send point provides. */
  logoUrl?: string
  i18n?: EmailLocale
}

const muted: React.CSSProperties = {
  color: '#667085',
  fontSize: '13px',
  lineHeight: '1.55',
}

export function ConversationClosedEmail({
  workspaceName,
  variant,
  viewUrl,
  csatPrompt,
  ratingUrls,
  logoUrl,
  i18n = ENGLISH_EMAIL,
}: ConversationClosedEmailProps) {
  const { t } = i18n
  const intro =
    variant === 'auto_closed' ? t(M.autoClosed) : t(M.closed, { workspace: workspaceName })
  const followUp = t(variant === 'auto_closed' ? M.followUpAutoClosed : M.followUpClosed)

  return (
    <EmailLayout preview={intro} logoUrl={logoUrl} logoAlt={workspaceName} i18n={i18n}>
      <Text style={{ margin: '0 0 13px', color: '#1d2939', fontSize: '15px', lineHeight: '1.65' }}>
        {intro}
      </Text>
      {ratingUrls ? (
        <>
          <Text style={{ margin: '20px 0 8px', color: '#1d2939', fontSize: '15px' }}>
            {csatPrompt || t(M.heading)}
          </Text>
          <Section style={{ margin: '0 0 16px' }}>
            <RatingLinks ratingUrls={ratingUrls} i18n={i18n} />
          </Section>
        </>
      ) : null}
      <WorkspaceFooterText
        style={{ ...muted, marginTop: '16px', marginBottom: '0', textAlign: 'start' }}
      />
      <Text style={muted}>{followUp}</Text>
      {viewUrl ? (
        <Text style={muted}>
          <BrandLink as="a" href={viewUrl} style={{ color: '#667085' }}>
            {t(M.viewOnline)}
          </BrandLink>
        </Text>
      ) : null}
    </EmailLayout>
  )
}
