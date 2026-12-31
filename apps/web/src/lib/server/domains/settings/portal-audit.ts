import { recordAuditEvent, type AuditActor } from '@/lib/server/audit/log'
import type { PortalAccessConfig, PortalConfig } from './settings.types'

export async function auditPortalAccess(
  before: PortalConfig,
  data: PortalAccessConfig,
  actor: AuditActor,
  headers: Headers
) {
  const { allowedDomains: normalizedDomains, allowedSegmentIds: nextSegmentIds } = data
  const prevVisibility = before.access?.visibility ?? 'public'
  if (prevVisibility !== data.visibility) {
    await recordAuditEvent({
      event: 'portal.visibility.changed',
      actor,
      headers,
      target: { type: 'settings', id: 'portal-config' },
      before: { visibility: prevVisibility },
      after: { visibility: data.visibility },
    })
  }

  const prevDomains = (before.access?.allowedDomains ?? []).slice().sort()
  const nextDomains = normalizedDomains.slice().sort()
  const domainsChanged =
    prevDomains.length !== nextDomains.length || prevDomains.some((d, i) => d !== nextDomains[i])

  if (data.allowedDomains !== undefined && domainsChanged) {
    await recordAuditEvent({
      event: 'portal.allowed_domains.changed',
      actor,
      headers,
      target: { type: 'settings', id: 'portal-config' },
      before: { allowedDomains: prevDomains },
      after: { allowedDomains: nextDomains },
    })
  }

  const prevWidgetSignIn = before.access?.widgetSignIn ?? false
  if (data.widgetSignIn !== undefined && prevWidgetSignIn !== data.widgetSignIn) {
    await recordAuditEvent({
      event: 'portal.widget_signin.changed',
      actor,
      headers,
      target: { type: 'settings', id: 'portal-config' },
      before: { widgetSignIn: prevWidgetSignIn },
      after: { widgetSignIn: data.widgetSignIn },
    })
  }

  const prevSegmentIds = before.access?.allowedSegmentIds ?? []
  const segmentsChanged =
    JSON.stringify([...prevSegmentIds].sort()) !== JSON.stringify([...nextSegmentIds].sort())
  if (segmentsChanged) {
    await recordAuditEvent({
      event: 'portal.allowed_segments.changed',
      outcome: 'success',
      actor,
      headers,
      before: { allowedSegmentIds: prevSegmentIds },
      after: { allowedSegmentIds: nextSegmentIds },
    })
  }
}
