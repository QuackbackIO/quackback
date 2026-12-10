/**
 * The portal gates for the widget.
 *
 * `isPortalOpenToRequest` is the portal's own rule, for the public help
 * center endpoints (`/api/widget/kb-*`) that the portal's help center calls
 * too. A private portal serves them nothing for a caller it turns away, as
 * its pages do.
 *
 * `isPortalOpenToWidgetRequest` is the rule for the widget's feedback: every
 * post, board, search and post translation read, and every post, vote,
 * comment and reaction write.
 */
import { resolvePortalAccessForRequest } from '@/lib/server/functions/portal-access'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'widget-portal-gate' })

export async function isPortalOpenToRequest(): Promise<boolean> {
  return (await resolvePortalAccessForRequest()).granted
}

/**
 * Whether a private portal lets this widget caller read and write feedback.
 *
 * Anyone the portal lets in is let in. Beyond that, a widget visitor the host
 * identified with a verified signed token counts as signed in: they are let in
 * whether or not widget sign-in is on, unless the portal is limited to listed
 * email domains or segments, in which case they must match one, as a signed-in
 * portal user must. Anonymous visitors, and widget sessions without a verified
 * identity, are refused. Every lookup fails closed.
 */
export async function isPortalOpenToWidgetRequest(): Promise<boolean> {
  const decision = await resolvePortalAccessForRequest()
  if (decision.granted) return true
  // 'unauthenticated' is an anonymous caller, or no session at all.
  if (decision.reason !== 'unauthorized') return false
  try {
    return await isVerifiedWidgetIdentity()
  } catch (err) {
    log.warn({ err }, 'widget identity lookup failed, failing closed')
    return false
  }
}

async function isVerifiedWidgetIdentity(): Promise<boolean> {
  const [{ getRequestSession }, { getPortalConfig }] = await Promise.all([
    import('@/lib/server/auth/request-session'),
    import('@/lib/server/domains/settings/settings.service'),
  ])
  // The widget's Bearer token, when sent, is the session judged here, as it
  // is for the write that follows. Identify can hand the widget a session of
  // either audience; its verified identify record is the proof either way.
  const session = await getRequestSession()
  if (!session?.session?.id) return false

  // A portal limited to listed domains or segments has already judged this
  // identity against them, and refused it.
  const access = (await getPortalConfig()).access
  if ((access?.allowedDomains?.length ?? 0) > 0 || (access?.allowedSegmentIds?.length ?? 0) > 0) {
    return false
  }

  const { db, eq, widgetIdentifiedSession } = await import('@/lib/server/db')
  const identified = await db.query.widgetIdentifiedSession.findFirst({
    where: eq(widgetIdentifiedSession.sessionId, session.session.id),
    columns: { hmacVerified: true },
  })
  return identified?.hmacVerified === true
}
