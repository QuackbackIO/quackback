import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, NotificationFooter, LAYOUT_MESSAGES } from './email-layout'
import { MENTION_MESSAGES as M } from './note-mention'
import { BrandButton } from './brand'
import { typography } from './shared-styles'
import { ENGLISH_EMAIL, type EmailLocale } from '../i18n'

export interface WorkflowNotificationProps {
  workflowName: string
  message: string
  workspaceName: string
  logoUrl?: string
  inboxUrl: string
  preferencesUrl: string
  i18n?: EmailLocale
}

export function WorkflowNotificationEmail({
  workflowName,
  message,
  workspaceName,
  logoUrl,
  inboxUrl,
  preferencesUrl,
  i18n = ENGLISH_EMAIL,
}: WorkflowNotificationProps) {
  return (
    <EmailLayout preview={i18n.t(M.workflow)} logoAlt={workspaceName} logoUrl={logoUrl} i18n={i18n}>
      <Heading style={typography.h1}>{workflowName}</Heading>
      <Text style={{ ...typography.text, whiteSpace: 'pre-wrap' }}>{message}</Text>
      <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
        <BrandButton href={inboxUrl}>{i18n.t(M.openInbox)}</BrandButton>
      </Section>
      <NotificationFooter
        reason={i18n.t(M.workflow)}
        unsubscribeUrl={preferencesUrl}
        unsubscribeLabel={i18n.t(LAYOUT_MESSAGES.preferences)}
        i18n={i18n}
      />
    </EmailLayout>
  )
}
