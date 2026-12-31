import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, TransactionalFooter } from './email-layout'
import { typography } from './shared-styles'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { BrandButton } from './brand'

export const STATUS_SUBSCRIBE_CONFIRM_MESSAGES = defineEmailMessages({
  subject: {
    id: 'email.statusSubscribeConfirm.subject',
    defaultMessage: 'Confirm your {workspace} status updates',
  },
  heading: {
    id: 'email.statusSubscribeConfirm.heading',
    defaultMessage: 'Confirm your subscription',
  },
  bodyPage: {
    id: 'email.statusSubscribeConfirm.bodyPage',
    defaultMessage:
      'Confirm to get an email when {workspace} posts an incident or scheduled maintenance.',
  },
  bodyComponents: {
    id: 'email.statusSubscribeConfirm.bodyComponents',
    defaultMessage:
      'Confirm to get an email when {workspace} posts an incident or scheduled maintenance for: {services}.',
  },
  bodyIncident: {
    id: 'email.statusSubscribeConfirm.bodyIncident',
    defaultMessage: 'Confirm to get an email for each update {workspace} posts about: {incident}.',
  },
  button: { id: 'email.statusSubscribeConfirm.button', defaultMessage: 'Confirm subscription' },
  expires: {
    id: 'email.statusSubscribeConfirm.expires',
    defaultMessage: 'This link expires in 24 hours.',
  },
  ignore: {
    id: 'email.statusSubscribeConfirm.ignore',
    defaultMessage:
      "If you didn't ask for this, ignore this email. You won't be subscribed unless you confirm.",
  },
})
const M = STATUS_SUBSCRIBE_CONFIRM_MESSAGES

/** What the person asked to follow: the whole page, chosen services, or one incident. */
export type StatusSubscribeConfirmScope =
  { kind: 'page' } | { kind: 'components'; names: string[] } | { kind: 'incident'; title: string }

interface StatusSubscribeConfirmEmailProps {
  workspaceName: string
  scope: StatusSubscribeConfirmScope
  confirmUrl: string
  logoUrl?: string
  i18n?: EmailLocale
}

/** The body line that says what confirming subscribes the reader to. */
export function statusSubscribeConfirmBody(
  workspace: string,
  scope: StatusSubscribeConfirmScope,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  if (scope.kind === 'components') {
    return i18n.t(M.bodyComponents, { workspace, services: scope.names.join(', ') })
  }
  if (scope.kind === 'incident') return i18n.t(M.bodyIncident, { workspace, incident: scope.title })
  return i18n.t(M.bodyPage, { workspace })
}

/**
 * The double opt-in email for a status subscription made with just an
 * address. Nothing is subscribed until the reader opens the link and confirms
 * there, so it carries no unsubscribe link: there is nothing to leave yet.
 */
export function StatusSubscribeConfirmEmail({
  workspaceName,
  scope,
  confirmUrl,
  logoUrl,
  i18n = ENGLISH_EMAIL,
}: StatusSubscribeConfirmEmailProps) {
  const { t } = i18n
  return (
    <EmailLayout
      preview={t(M.subject, { workspace: workspaceName })}
      logoUrl={logoUrl}
      logoAlt={workspaceName}
      i18n={i18n}
    >
      <Heading style={typography.h1}>{t(M.heading)}</Heading>
      <Text style={typography.text}>{statusSubscribeConfirmBody(workspaceName, scope, i18n)}</Text>
      <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
        <BrandButton href={confirmUrl}>{t(M.button)}</BrandButton>
      </Section>
      <Text style={typography.textSmall}>{t(M.expires)}</Text>
      <TransactionalFooter>{t(M.ignore)}</TransactionalFooter>
    </EmailLayout>
  )
}
