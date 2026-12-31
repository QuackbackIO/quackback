import { BellIcon } from '@heroicons/react/24/solid'
import { useIntl } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import { isRtlLocale } from '@/lib/shared/i18n'
import {
  alertRecipientsSummary,
  AlertRecipientsField,
  useAlertTeammates,
} from './monitor-alert-recipients'
import { MonitorDisclosure } from './monitor-disclosure'
import {
  alertRecipientsToStored,
  DEFAULT_CERT_WARN_DAYS,
  readsCertificate,
  type AlertRecipients,
} from './monitor-model'
import type { MonitorFields } from './monitor-form-types'

export function TeamAlerts({
  values,
  set,
  fieldError,
  errorFor,
  linked,
  onLink,
  warningDays,
}: MonitorFields & {
  linked: boolean
  onLink: (v: boolean) => void
  warningDays?: number[] | null
}) {
  const intl = useIntl()
  const teammates = useAlertTeammates()
  const downLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.downAlerts',
    defaultMessage: 'Down alerts',
  })
  const upLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.upAlerts',
    defaultMessage: 'Up alerts',
  })
  const summarize = (recipients: AlertRecipients) =>
    recipients.mode === 'chosen' && !recipients.ids.length
      ? intl.formatMessage({
          id: 'admin.status.monitors.alerts.chosen',
          defaultMessage: 'Chosen teammates',
        })
      : alertRecipientsSummary(intl, alertRecipientsToStored(recipients), teammates)
  const arrow = isRtlLocale(intl.locale) ? ' ← ' : ' → '
  const summary = linked
    ? [
        summarize(values.downAlerts),
        intl.formatMessage({
          id: 'admin.status.monitors.form.both',
          defaultMessage: 'Failure and recovery',
        }),
      ]
    : [
        downLabel + arrow + summarize(values.downAlerts),
        upLabel + arrow + summarize(values.upAlerts),
      ]
  const recipientsOff = values.downAlerts.mode === 'off'
  const certificate = readsCertificate(values) && !recipientsOff
  const days = warningDays?.length ? warningDays : DEFAULT_CERT_WARN_DAYS
  const when = intl.formatMessage(
    { id: 'admin.status.monitors.page.certWarns', defaultMessage: 'Warns {days} days ahead' },
    { days: intl.formatList(days.map((n) => intl.formatNumber(n))) }
  )
  if (certificate) {
    const cert = intl.formatMessage({
      id: 'admin.status.monitors.page.certificate',
      defaultMessage: 'Certificate',
    })
    summary.push(
      cert +
        ' · ' +
        (values.certWarn
          ? when
          : intl.formatMessage({ id: 'admin.status.monitors.alerts.off', defaultMessage: 'Off' }))
    )
  }
  return (
    <section className="min-w-0 rounded-lg border border-border/60 bg-card">
      <MonitorDisclosure
        title={intl.formatMessage({
          id: 'admin.status.monitors.form.teamAlerts',
          defaultMessage: 'Team alerts',
        })}
        summary={<bdi>{summary.join(' · ')}</bdi>}
        icon={<BellIcon className="size-4" />}
        invalid={!!(errorFor('downAlerts') || errorFor('upAlerts'))}
      >
        <AlertRecipientsField
          id="down-alerts"
          label={downLabel}
          value={values.downAlerts}
          onChange={(next) => set('downAlerts', next)}
          teammates={teammates}
          invalid={!!errorFor('downAlerts')}
          error={fieldError('downAlerts')}
        />
        <div className="flex items-center gap-2 text-sm sm:ms-[9.75rem]">
          <Checkbox
            checked={linked}
            id="monitor-link-recovery"
            onCheckedChange={(c) => onLink(c === true)}
          />
          <label htmlFor="monitor-link-recovery">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.linkRecovery',
              defaultMessage: 'Same recipients for recovery',
            })}
          </label>
        </div>
        {!linked && (
          <AlertRecipientsField
            id="up-alerts"
            label={upLabel}
            value={values.upAlerts}
            onChange={(next) => set('upAlerts', next)}
            teammates={teammates}
            invalid={!!errorFor('upAlerts')}
            error={fieldError('upAlerts')}
          />
        )}
        {certificate && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm sm:ms-[9.75rem]">
            <Checkbox
              checked={values.certWarn}
              id="monitor-cert"
              onCheckedChange={(c) => set('certWarn', c === true)}
            />
            <label htmlFor="monitor-cert">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.certWarn',
                defaultMessage: 'Certificate expiry warning',
              })}
            </label>
            <span className="text-xs text-muted-foreground">{when}</span>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.status.monitors.form.alertsAside',
            defaultMessage: 'Team only, never public',
          })}
        </p>
      </MonitorDisclosure>
      {recipientsOff && (
        <p
          role="status"
          className="border-t border-border/50 px-3 py-2 text-xs text-warning sm:px-4"
        >
          {values.visibility === 'hidden'
            ? intl.formatMessage({
                id: 'admin.status.monitors.form.alertsSilent',
                defaultMessage: 'No teammate will be alerted when this check fails.',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.form.alertsSilentPublic',
                defaultMessage: 'Failure alerts are off. Incidents can still be published.',
              })}
        </p>
      )}
    </section>
  )
}
