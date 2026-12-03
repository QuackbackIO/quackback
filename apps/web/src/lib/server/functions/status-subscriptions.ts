/**
 * Server functions for the status page subscriber pipeline (Status Product
 * Spec §5, §7 decision 1): self-serve subscribe/unsubscribe and the caller's
 * own status lookup, mirroring `changelog-subscriptions.ts`, and subscribing
 * with just an email address (ask, then confirm from the emailed link).
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'
import { requireAuth, normalizePrincipalType } from './auth-helpers'
import {
  subscribe,
  unsubscribe,
  getMySubscription,
  getStatusPageSnapshot,
} from '@/lib/server/domains/status'
import {
  confirmEmailSubscription,
  previewConfirmLink,
  requestEmailSubscription,
  type EmailSubscriptionTarget,
} from '@/lib/server/domains/status/status.email-subscription'
import { ENDED_INCIDENT_STATUSES } from '@/lib/server/domains/status/status.subscription'
import { getPublicStatusIncident } from '@/lib/server/domains/status/status.public'
import { logger } from '@/lib/server/logger'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { resolveStatusPageGate, type StatusPageGateResult } from './status'

const log = logger.child({ component: 'status-subscriptions' })

/** The signed-in caller's own subscription status, for the Subscribe button.
 *  Mirrors `getMyChangelogSubscriptionFn`: a bare `requireAuth()` — a
 *  better-auth anonymous session still resolves to a principal here, and
 *  simply comes back `subscribed: false` since it never has a row. */
export const getMyStatusSubscriptionFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth()
  return getMySubscription(auth.principal.id)
})

const subscribeStatusSchema = z.object({
  scope: z.enum(['page', 'components']),
  componentIds: z.array(z.string()).optional(),
})

/**
 * Self-serve Subscribe action on the public status page. Requires a REAL
 * signed-in principal, not just any `requireAuth()`-passing session: a
 * better-auth anonymous session satisfies `requireAuth()` but must not be
 * able to create a durable subscription row, so it's rejected here with the
 * same `'Anonymous interaction is not enabled'` message the anonymous-vote/
 * comment/post gates already throw (public-posts.ts, comments.ts) — the
 * portal's mutation `onError` string-matches this message to open the auth
 * dialog instead of showing a generic error toast.
 */
export const subscribeStatusFn = createServerFn({ method: 'POST' })
  .validator(subscribeStatusSchema)
  .handler(async ({ data }) => {
    log.debug({ scope: data.scope }, 'status subscribe')
    const auth = await requireAuth()
    if (normalizePrincipalType(auth.principal.type) === 'anonymous') {
      throw new ForbiddenError('ANONYMOUS_NOT_ALLOWED', 'Anonymous interaction is not enabled')
    }
    // The page's own gate: someone it would turn away (private portal,
    // unpublished page, audience they are outside of) cannot follow it.
    const gate = await resolveStatusPageGate()
    if (!gate.available) {
      throw new NotFoundError('STATUS_PAGE_NOT_FOUND', 'Status page not found')
    }
    const componentIds =
      data.scope === 'components' ? await followableComponents(gate, data.componentIds ?? []) : []
    await subscribe(auth.principal.id, data.scope, componentIds, 'self_serve')
    return { subscribed: true }
  })

/**
 * The services a component subscription follows: at least one, each one the
 * caller can see on the page (live, in their audience, within the plan).
 * Anything else would store a subscription no incident can ever reach.
 */
async function followableComponents(
  gate: StatusPageGateResult,
  requested: string[]
): Promise<StatusComponentId[]> {
  const chosen = [...new Set(requested)]
  if (chosen.length === 0) {
    throw new ValidationError('INVALID_STATUS_COMPONENTS', 'Choose at least one service to follow')
  }
  const snapshot = await getStatusPageSnapshot(gate.actor, gate.settings)
  const visible = new Set(
    [...snapshot.ungroupedComponents, ...snapshot.groups.flatMap((g) => g.components)].map((c) =>
      String(c.id)
    )
  )
  if (!chosen.every((id) => visible.has(id))) {
    throw new ValidationError('INVALID_STATUS_COMPONENTS', 'Choose services shown on the page')
  }
  return chosen as StatusComponentId[]
}

/** Self-serve unsubscribe from the same button (toggle). */
export const unsubscribeStatusFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth()
  await unsubscribe(auth.principal.id)
  return { subscribed: false }
})

// ============================================================================
// Subscribing with just an email (double opt-in)
// ============================================================================

/**
 * The status page as a visitor without an account sees it, when email
 * subscribers can follow it: the page is published, open to everyone, on a
 * portal that is not private, and its subscriber emails are on. Judged as an
 * anonymous visitor whoever asks, since the subscription it makes is held by
 * a contact with no account, and delivery gates it the same way.
 */
async function emailSubscribableGate(): Promise<StatusPageGateResult> {
  const gate = await resolveStatusPageGate(null)
  const notFound = () => new NotFoundError('STATUS_PAGE_NOT_FOUND', 'Status page not found')
  if (!gate.available) throw notFound()
  const { getPortalConfig } = await import('@/lib/server/domains/settings/settings.service')
  const portal = await getPortalConfig().catch((err: unknown) => {
    if (err instanceof NotFoundError) return null
    throw err
  })
  if (portal?.access?.visibility === 'private') throw notFound()
  const { isEmailPurposeOn } = await import('@/lib/server/domains/settings/settings.email-switches')
  if (gate.settings.emailsDisabled || !(await isEmailPurposeOn('status.incident_or_maintenance'))) {
    throw new ForbiddenError(
      'STATUS_EMAIL_UPDATES_OFF',
      "This status page isn't sending email updates right now."
    )
  }
  return gate
}

const requestEmailSubscriptionSchema = z.object({
  email: z.string().trim().email().max(320),
  scope: z.enum(['page', 'components', 'incident']),
  componentIds: z.array(z.string()).max(500).optional(),
  incidentId: z.string().max(100).optional(),
})

/**
 * Subscribe with just an email address: emails a link that confirms it. The
 * answer is the same whether or not the address is already known or
 * subscribed. Visitors pick from the services everyone can see; "Get updates
 * for this incident" follows one incident that is still open.
 */
export const requestStatusEmailSubscriptionFn = createServerFn({ method: 'POST' })
  .validator(requestEmailSubscriptionSchema)
  .handler(async ({ data }) => {
    log.debug({ scope: data.scope }, 'status email subscribe request')
    const gate = await emailSubscribableGate()
    let target: EmailSubscriptionTarget
    if (data.scope === 'components') {
      target = {
        scope: 'components',
        componentIds: await followableComponents(gate, data.componentIds ?? []),
      }
    } else if (data.scope === 'incident') {
      const incidentId = (data.incidentId ?? '') as StatusIncidentId
      const incident = await getPublicStatusIncident(gate.actor, incidentId)
      // Maintenance windows are followed through the page's own subscription.
      if (!incident || incident.kind !== 'incident') {
        throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', 'Status incident not found')
      }
      if ((ENDED_INCIDENT_STATUSES as readonly string[]).includes(incident.status)) {
        throw new ValidationError('STATUS_INCIDENT_ENDED', 'This incident has already ended')
      }
      target = { scope: 'incident', incidentId }
    } else {
      target = { scope: 'page' }
    }
    const headers = getRequestHeaders()
    const { getClientIp } = await import('@/lib/server/domains/api/rate-limit')
    await requestEmailSubscription({
      email: data.email,
      target,
      ip: getClientIp(headers),
      acceptLanguage: headers.get('accept-language'),
    })
    return { requested: true as const }
  })

const confirmTokenSchema = z.object({ token: z.string().min(16).max(128) })

/** What an emailed confirmation link would subscribe to. Changes nothing:
 *  mail scanners open every link in a message. */
export const previewStatusSubscriptionConfirmFn = createServerFn({ method: 'GET' })
  .validator(confirmTokenSchema)
  .handler(async ({ data }) => previewConfirmLink(data.token))

/** Confirm an email subscription from its emailed link (the button on the page it opens). */
export const confirmStatusSubscriptionFn = createServerFn({ method: 'POST' })
  .validator(confirmTokenSchema)
  .handler(async ({ data }) => {
    const gate = await resolveStatusPageGate(null)
    if (!gate.available) return { state: 'unavailable' as const }
    const result = await confirmEmailSubscription(data.token)
    if (result.state !== 'confirmed') return { state: result.state }
    // The record of consent: when, from where, and to what.
    const { recordAuditEvent } = await import('@/lib/server/audit/log')
    await recordAuditEvent({
      event: 'status.subscriber.confirmed',
      actor: { type: 'anonymous' },
      headers: getRequestHeaders(),
      target: { type: 'principal', id: result.principalId },
      metadata: {
        scope: result.scope,
        incident_id: result.incidentId,
        component_count: result.componentCount,
        request_id: result.requestId,
      },
    })
    return { state: 'confirmed' as const, scope: result.scope }
  })
