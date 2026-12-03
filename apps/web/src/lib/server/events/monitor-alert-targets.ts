/**
 * Who hears about a monitor event, in the app and by email: the monitor's
 * Down alert or Up alert recipients (status.monitor-alert.ts). Every monitor
 * event rings the bell; a confirmed Down sends the Down alert email, and a
 * certificate crossing a warning threshold the certificate expiry email.
 *
 * The alert is read once here and carried on each target, so the bell and the
 * email word the same moment. The bell respects each person's in-app
 * preference for monitor alerts (the notification hook filters it), the
 * email their email preference and the workspace's Down alert switch.
 */
import type { PrincipalId } from '@quackback/ids'
import {
  isAlerting,
  loadMonitorAlert,
  monitorAlertRecipients,
} from '@/lib/server/domains/status/status.monitor-alert'
import { isMonitorAlertEvent } from '@/lib/shared/status-monitor-alert'
import { emailTarget, resolveEligibleRecipients } from './targets'
import type { HookContext } from './hook-context'
import type { HookTarget } from './hook-types'
import type { EventData } from './types'

/** The notification type (and preference key) every monitor alert rings under. */
export const MONITOR_ALERT_NOTIFICATION = 'status_monitor_alert'

export async function getMonitorAlertTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (!isMonitorAlertEvent(event.type)) return []
  const alert = await loadMonitorAlert(event)
  if (!alert || !isAlerting(alert)) return []
  const recipients = await monitorAlertRecipients(alert)
  if (recipients.length === 0) return []
  const principalIds = recipients.map((r) => r.principalId)

  const targets: HookTarget[] = [
    { type: 'notification', target: { principalIds }, config: { monitorAlert: alert } },
  ]
  if (alert.kind !== 'down' && alert.kind !== 'cert_expiring') return targets

  const { recipients: emailable, emailMap } = await resolveEligibleRecipients(
    principalIds,
    MONITOR_ALERT_NOTIFICATION
  )
  const base = context.portalBaseUrl.replace(/\/$/, '')
  for (const id of emailable) {
    targets.push(
      emailTarget({ principalId: id as PrincipalId, email: emailMap.get(id)! }, '', {
        monitorAlert: alert,
        // The incident page for a Down, the monitor page for a certificate.
        incidentUrl: base ? `${base}${alert.path}` : null,
        workspaceName: context.workspaceName,
        logoUrl: context.logoUrl ?? undefined,
      })
    )
  }
  return targets
}
