import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, NotificationFooter } from './email-layout'
import { typography, colors } from './shared-styles'
import { withLineBreaks } from './line-breaks'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { BrandButton } from './brand'
import { STATUS_EMAIL_MESSAGES, type IncidentImpact } from './status-incident-published'

export const STATUS_UPDATE_EMAIL_MESSAGES = defineEmailMessages({
  updateSubject: { id: 'email.status.updateSubject', defaultMessage: 'Update: {title}' },
  updateHeading: { id: 'email.status.updateHeading', defaultMessage: 'Status update' },
  updateBody: {
    id: 'email.status.updateBody',
    defaultMessage: '{workspace} posted an update on its status page.',
  },
  resolvedSubject: { id: 'email.status.resolvedSubject', defaultMessage: 'Resolved: {title}' },
  resolvedHeading: { id: 'email.status.resolvedHeading', defaultMessage: 'Incident resolved' },
  resolvedBody: {
    id: 'email.status.resolvedBody',
    defaultMessage: '{workspace} has resolved this incident.',
  },
  impactMaintenance: { id: 'portal.status.impact.maintenance', defaultMessage: 'Maintenance' },
})
const M = STATUS_UPDATE_EMAIL_MESSAGES
const S = STATUS_EMAIL_MESSAGES

/** Which copy an update email carries: the incident resolving, or any other update. */
export type StatusUpdateEmailKind = 'resolved' | 'update'

export type StatusUpdateImpact = IncidentImpact | 'maintenance'

interface StatusIncidentUpdateEmailProps {
  kind: StatusUpdateEmailKind
  workspaceName: string
  incidentTitle: string
  impact: StatusUpdateImpact
  /** Humanized status the update moved the incident to, e.g. "Resolved". */
  statusLabel: string
  /** Plain text of the update. Its line breaks are kept. */
  body: string
  /** Each affected service with its status as it stands. */
  affectedComponents: Array<{ name: string; status: string }>
  /** The incident's page; null when the status page no longer shows it. */
  incidentUrl: string | null
  unsubscribeUrl: string
  preferencesUrl?: string
  logoUrl?: string
  i18n?: EmailLocale
}

const impactColors: Record<StatusUpdateImpact, string> = {
  none: '#94a3b8',
  minor: '#f59e0b',
  major: '#f97316',
  critical: '#ef4444',
  maintenance: '#2563eb',
}
const RESOLVED_COLOR = '#15803d'

const impactLabels = {
  none: S.impactNone,
  minor: S.impactMinor,
  major: S.impactMajor,
  critical: S.impactCritical,
  maintenance: M.impactMaintenance,
} as const

/** The subject line of an update email. */
export function statusUpdateEmailSubject(
  kind: StatusUpdateEmailKind,
  title: string,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  return i18n.t(kind === 'resolved' ? M.resolvedSubject : M.updateSubject, { title })
}

export function StatusIncidentUpdateEmail({
  kind,
  workspaceName,
  incidentTitle,
  impact,
  statusLabel,
  body,
  affectedComponents,
  incidentUrl,
  unsubscribeUrl,
  preferencesUrl,
  logoUrl,
  i18n = ENGLISH_EMAIL,
}: StatusIncidentUpdateEmailProps) {
  const { t } = i18n
  const resolved = kind === 'resolved'

  return (
    <EmailLayout
      preview={`${incidentTitle} (${statusLabel})`}
      logoUrl={logoUrl}
      logoAlt={workspaceName}
      i18n={i18n}
    >
      <Heading style={typography.h1}>{t(resolved ? M.resolvedHeading : M.updateHeading)}</Heading>
      {/* An update to an incident the page no longer shows was not posted on it. */}
      {(resolved || incidentUrl) && (
        <Text style={typography.text}>
          {t(resolved ? M.resolvedBody : M.updateBody, { workspace: workspaceName })}
        </Text>
      )}

      {/* Status bar */}
      <Section
        style={{
          backgroundColor: resolved ? RESOLVED_COLOR : impactColors[impact],
          borderRadius: '8px 8px 0 0',
          padding: '10px 20px',
        }}
      >
        <Text
          style={{
            color: '#ffffff',
            fontSize: '13px',
            fontWeight: '700',
            letterSpacing: '0.05em',
            textTransform: 'uppercase',
            marginTop: '0',
            marginBottom: '0',
          }}
        >
          {resolved ? (
            statusLabel
          ) : (
            <>
              {t(impactLabels[impact])} &middot; {statusLabel}
            </>
          )}
        </Text>
      </Section>

      {/* Update */}
      <Section
        style={{
          backgroundColor: colors.surfaceMuted,
          borderRadius: '0 0 8px 8px',
          padding: '16px 20px',
          marginBottom: '24px',
        }}
      >
        <Text
          style={{
            ...typography.text,
            marginTop: '0',
            marginBottom: body ? '8px' : '0',
            fontWeight: '600',
          }}
        >
          {incidentTitle}
        </Text>
        {body && (
          <Text style={{ ...typography.textSmall, marginTop: '0', marginBottom: '0' }}>
            {withLineBreaks(body)}
          </Text>
        )}
      </Section>

      {/* Affected services */}
      {affectedComponents.length > 0 && (
        <Section style={{ marginBottom: '24px' }}>
          <Text
            style={{
              ...typography.textSmall,
              color: colors.heading,
              fontWeight: '600',
              marginTop: '0',
              marginBottom: '8px',
            }}
          >
            {t(S.affected)}
          </Text>
          {affectedComponents.map((component) => (
            <Text
              key={component.name}
              style={{ ...typography.textSmall, marginTop: '0', marginBottom: '4px' }}
            >
              <strong>{component.name}:</strong> {component.status}
            </Text>
          ))}
        </Section>
      )}

      {incidentUrl && (
        <Section style={{ textAlign: 'center', marginTop: '32px', marginBottom: '32px' }}>
          <BrandButton href={incidentUrl}>{t(S.viewLive)}</BrandButton>
        </Section>
      )}

      <NotificationFooter
        reason={t(S.reason)}
        unsubscribeUrl={unsubscribeUrl}
        unsubscribeLabel={t(S.unsubscribe)}
        preferencesUrl={preferencesUrl}
        i18n={i18n}
      />
    </EmailLayout>
  )
}
