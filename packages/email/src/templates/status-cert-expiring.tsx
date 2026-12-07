import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, TransactionalFooter } from './email-layout'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { BrandButton } from './brand'
import { typography } from './shared-styles'

export const STATUS_CERT_EXPIRING_MESSAGES = defineEmailMessages({
  subject: {
    id: 'email.statusCertExpiring.subject',
    defaultMessage: 'Certificate expiring: {name} (in {days, plural, one {# day} other {# days}})',
  },
  heading: {
    id: 'email.statusCertExpiring.heading',
    defaultMessage: 'The certificate for {name} expires soon',
  },
  body: {
    id: 'email.statusCertExpiring.body',
    defaultMessage:
      'It expires in {days, plural, one {# day} other {# days}}, on {date}. Renew it before then, or visitors and checks will fail.',
  },
  openMonitor: { id: 'email.statusCertExpiring.openMonitor', defaultMessage: 'Open monitor' },
  footer: {
    id: 'email.statusCertExpiring.footer',
    defaultMessage: "You're receiving this because you get Down alerts for {monitor}.",
  },
})
const M = STATUS_CERT_EXPIRING_MESSAGES

/** What the certificate expiry warning says. */
export interface StatusCertExpiring {
  /** The monitor's Friendly name. */
  name: string
  /** When the certificate expires, ISO. */
  expiresAt: string
  /** Whole days left when it was seen. */
  daysLeft: number
}

export interface StatusCertExpiringEmailProps extends StatusCertExpiring {
  /** The monitor page in the admin. */
  monitorUrl: string | null
  workspaceName?: string
  logoUrl?: string
  i18n?: EmailLocale
}

/** "15 Dec 2026" in the reader's language, in UTC. */
function certDate(iso: string, lang: string): string {
  return new Date(iso).toLocaleDateString(lang === 'en' ? 'en-GB' : lang, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function statusCertExpiringSubject(
  alert: StatusCertExpiring,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  return i18n.t(M.subject, { name: alert.name, days: alert.daysLeft })
}

/**
 * Sent to a monitor's Down alert recipients when its certificate crosses a
 * warning threshold (by default 14 and 3 days before it expires).
 */
export function StatusCertExpiringEmail({
  monitorUrl,
  workspaceName,
  logoUrl,
  i18n = ENGLISH_EMAIL,
  ...alert
}: StatusCertExpiringEmailProps) {
  const { t, lang } = i18n
  return (
    <EmailLayout
      preview={statusCertExpiringSubject(alert, i18n)}
      logoUrl={logoUrl}
      logoAlt={workspaceName}
      i18n={i18n}
    >
      <Heading style={typography.h1}>{t(M.heading, { name: alert.name })}</Heading>
      <Text style={typography.text}>
        {t(M.body, { days: alert.daysLeft, date: certDate(alert.expiresAt, lang) })}
      </Text>
      {monitorUrl ? (
        <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
          <BrandButton href={monitorUrl}>{t(M.openMonitor)}</BrandButton>
        </Section>
      ) : null}
      <TransactionalFooter>{t(M.footer, { monitor: alert.name })}</TransactionalFooter>
    </EmailLayout>
  )
}
