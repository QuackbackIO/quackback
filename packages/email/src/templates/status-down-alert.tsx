import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, TransactionalFooter } from './email-layout'
import { colors, typography } from './shared-styles'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { BrandButton } from './brand'

export const STATUS_DOWN_ALERT_MESSAGES = defineEmailMessages({
  subjectDeadline: {
    id: 'email.statusDownAlert.subjectDeadline',
    defaultMessage: 'Down: {name} (not posted, posts at {time})',
  },
  subjectNotPosted: {
    id: 'email.statusDownAlert.subjectNotPosted',
    defaultMessage: 'Down: {name} (not posted)',
  },
  subjectPosted: {
    id: 'email.statusDownAlert.subjectPosted',
    defaultMessage: 'Down: {name} (posted at {time})',
  },
  subjectHidden: {
    id: 'email.statusDownAlert.subjectHidden',
    defaultMessage: 'Down: {name} (hidden)',
  },
  heading: { id: 'email.statusDownAlert.heading', defaultMessage: '{name} is down' },
  deadline: {
    id: 'email.statusDownAlert.deadline',
    defaultMessage: 'Not posted. Posts in {minutes} min, at {time}, unless someone acts.',
  },
  neverUp: {
    id: 'email.statusDownAlert.neverUp',
    defaultMessage: 'Not posted. Down since it was set up; check its settings.',
  },
  notPosted: { id: 'email.statusDownAlert.notPosted', defaultMessage: 'Not posted.' },
  posted: { id: 'email.statusDownAlert.posted', defaultMessage: 'Posted at {time}.' },
  hidden: {
    id: 'email.statusDownAlert.hidden',
    defaultMessage: 'Hidden: alerts only, never on the status page.',
  },
  downSince: { id: 'email.statusDownAlert.downSince', defaultMessage: 'Down since' },
  rootCause: { id: 'email.statusDownAlert.rootCause', defaultMessage: 'Root cause' },
  statusPageShows: {
    id: 'email.statusDownAlert.statusPageShows',
    defaultMessage: 'Status page shows',
  },
  ifPosted: { id: 'email.statusDownAlert.ifPosted', defaultMessage: 'If posted' },
  reviewAndPost: { id: 'email.statusDownAlert.reviewAndPost', defaultMessage: 'Review and post' },
  openIncident: { id: 'email.statusDownAlert.openIncident', defaultMessage: 'Open incident' },
  footer: {
    id: 'email.statusDownAlert.footer',
    defaultMessage: "You're receiving this because you get Down alerts for {monitor}.",
  },
  operational: { id: 'portal.status.componentStatus.operational', defaultMessage: 'Operational' },
  degradedPerformance: {
    id: 'portal.status.componentStatus.degradedPerformance',
    defaultMessage: 'Degraded performance',
  },
  partialOutage: {
    id: 'portal.status.componentStatus.partialOutage',
    defaultMessage: 'Partial outage',
  },
  majorOutage: { id: 'portal.status.componentStatus.majorOutage', defaultMessage: 'Major outage' },
  underMaintenance: {
    id: 'portal.status.componentStatus.underMaintenance',
    defaultMessage: 'Under maintenance',
  },
})
const M = STATUS_DOWN_ALERT_MESSAGES

export type StatusDownAlertComponentStatus =
  'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage' | 'under_maintenance'

const STATUS_LABEL = {
  operational: M.operational,
  degraded_performance: M.degradedPerformance,
  partial_outage: M.partialOutage,
  major_outage: M.majorOutage,
  under_maintenance: M.underMaintenance,
} as const satisfies Record<StatusDownAlertComponentStatus, unknown>

/** What the Down alert email says. Times are ISO; the email gives them in UTC. */
export interface StatusDownAlert {
  /** The Friendly name, or the public title once posted. */
  name: string
  /** The monitor's Friendly name, for the footer. */
  monitorName: string
  posted: boolean
  hidden: boolean
  /** Not Up once since it was set up: it never posts without a person. */
  neverUp: boolean
  startedAt: string | null
  /** When it posts with no person; null when nothing will. */
  postAt: string | null
  postedAt: string | null
  rootCause: string | null
  /** What visitors see now; null when hidden. */
  statusPageShows: StatusDownAlertComponentStatus | null
  /** What visitors would read once posted; null when hidden or posted. */
  ifPosted: { status: StatusDownAlertComponentStatus; title: string } | null
}

export interface StatusDownAlertEmailProps extends StatusDownAlert {
  /** The incident page in the admin; never a link that acts. */
  incidentUrl: string | null
  /** The moment "posts in N min" counts from, ISO; now without one. */
  now?: string
  workspaceName?: string
  logoUrl?: string
  i18n?: EmailLocale
}

/** "09:51 UTC" in the reader's language, on the 24-hour clock. */
export function downAlertClock(iso: string, lang: string): string {
  return new Date(iso).toLocaleTimeString(lang === 'en' ? 'en-GB' : lang, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
    timeZoneName: 'short',
  })
}

/** The subject: the whole story in one line. */
export function statusDownAlertSubject(
  alert: StatusDownAlert,
  i18n: EmailLocale = ENGLISH_EMAIL,
  now: Date = new Date()
): string {
  const { t, lang } = i18n
  const name = alert.name
  if (alert.posted && alert.postedAt) {
    return t(M.subjectPosted, { name, time: downAlertClock(alert.postedAt, lang) })
  }
  if (alert.hidden) return t(M.subjectHidden, { name })
  if (alert.postAt && Date.parse(alert.postAt) > now.getTime()) {
    return t(M.subjectDeadline, { name, time: downAlertClock(alert.postAt, lang) })
  }
  return t(M.subjectNotPosted, { name })
}

/** Where the incident stands, as one sentence (the deadline line while it will post). */
export function statusDownAlertState(
  alert: StatusDownAlert,
  now: Date,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  const { t, lang } = i18n
  if (alert.hidden) return t(M.hidden)
  if (alert.posted && alert.postedAt) {
    return t(M.posted, { time: downAlertClock(alert.postedAt, lang) })
  }
  if (alert.neverUp) return t(M.neverUp)
  if (alert.postAt && Date.parse(alert.postAt) > now.getTime()) {
    const minutes = Math.max(1, Math.ceil((Date.parse(alert.postAt) - now.getTime()) / 60_000))
    return t(M.deadline, { minutes, time: downAlertClock(alert.postAt, lang) })
  }
  return t(M.notPosted)
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Text style={{ ...typography.textSmall, marginTop: '0', marginBottom: '4px' }}>
      <strong style={{ color: colors.heading }}>{label}:</strong> {value}
    </Text>
  )
}

/**
 * Sent to a monitor's Down alert recipients when it is confirmed Down. Its
 * one action opens the incident page; posting, snoozing and dismissing stay
 * in the app, since mail scanners follow links.
 */
export function StatusDownAlertEmail({
  incidentUrl,
  now,
  workspaceName,
  logoUrl,
  i18n = ENGLISH_EMAIL,
  ...alert
}: StatusDownAlertEmailProps) {
  const { t, lang } = i18n
  const heading = t(M.heading, { name: alert.name })
  const at = now ? new Date(now) : new Date()
  const status = (s: StatusDownAlertComponentStatus) => t(STATUS_LABEL[s])
  return (
    <EmailLayout
      preview={statusDownAlertSubject(alert, i18n, at)}
      logoUrl={logoUrl}
      logoAlt={workspaceName}
      i18n={i18n}
    >
      <Heading style={typography.h1}>{heading}</Heading>
      <Text style={typography.text}>{statusDownAlertState(alert, at, i18n)}</Text>
      <Section
        style={{
          backgroundColor: colors.surfaceMuted,
          borderRadius: '8px',
          padding: '16px 20px',
          marginBottom: '24px',
        }}
      >
        {alert.startedAt ? (
          <Row label={t(M.downSince)} value={downAlertClock(alert.startedAt, lang)} />
        ) : null}
        {alert.rootCause ? <Row label={t(M.rootCause)} value={alert.rootCause} /> : null}
        {alert.statusPageShows ? (
          <Row label={t(M.statusPageShows)} value={status(alert.statusPageShows)} />
        ) : null}
        {alert.ifPosted ? (
          <Row
            label={t(M.ifPosted)}
            value={`${status(alert.ifPosted.status)} · ${alert.ifPosted.title}`}
          />
        ) : null}
      </Section>
      {incidentUrl ? (
        <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
          <BrandButton href={incidentUrl}>
            {alert.posted || alert.hidden ? t(M.openIncident) : t(M.reviewAndPost)}
          </BrandButton>
        </Section>
      ) : null}
      <TransactionalFooter>{t(M.footer, { monitor: alert.monitorName })}</TransactionalFooter>
    </EmailLayout>
  )
}
