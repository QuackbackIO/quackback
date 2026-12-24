import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { db, settings } from '@/lib/server/db'
import { requireAuth } from './auth-helpers'
import { parseIdentityProjection } from '@/lib/server/domains/settings/cloud/identity-projection'
import { verifyIdentityProjectionToken } from '@/lib/server/domains/settings/cloud/identity-projection.signature'
import { writeIdentityProjection } from '@/lib/server/domains/settings/cloud/identity-projection.write'
import { finishIdentityOnboarding, mutateSetupStateAtomic } from '@/lib/server/setup-state'
import { applyOnboardingGoals, setupGoals } from '@/lib/server/onboarding-board'
import { friendlyPlatformLabel, platformLabelFromHostname } from '@/lib/shared/platform-label'
import { shownProofSource, type ShownProofSource } from '@/lib/shared/domain-proof'
import { provenZoneProofsAccepted } from '@/lib/server/control-plane/proven-zone-proofs'
import type { CustomDomainInstruction } from '@/lib/server/control-plane/client'
import { logger } from '@/lib/server/logger'
import { usedForLabel, type PortalSection } from '@/lib/shared/custom-domains'

export { platformLabelFromHostname }

const cloudIdentityInputSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    platformLabel: z.string().trim().min(1).max(63).optional(),
  })
  .strict()
  .refine((input) => input.displayName !== undefined || input.platformLabel !== undefined, {
    message: 'At least one workspace detail is required',
  })

async function currentCloudIdentity() {
  const [row] = await db.select({ cloudIdentity: settings.cloudIdentity }).from(settings).limit(1)
  return parseIdentityProjection(row?.cloudIdentity)
}

export const getCloudIdentityFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  return currentCloudIdentity()
})

export const markCloudWorkspaceDetailsSeenFn = createServerFn({ method: 'POST' }).handler(
  async () => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const identity = await currentCloudIdentity()
    if (!identity) throw new Error('Cloud workspace identity is not enabled')
    if (!friendlyPlatformLabel(identity.platformHostname)) {
      throw new ValidationError(
        'WORKSPACE_URL_REQUIRED',
        'Choose a Workspace URL before continuing'
      )
    }
    const { state } = await mutateSetupStateAtomic(async (current, row, tx) => {
      // Finishing here stamps the starting point, so Home's own pass never
      // runs: every chosen goal is applied now.
      const goals = setupGoals(current)
      if (!current.steps.startingPoint || current.steps.startingPoint.source === 'managed') {
        await applyOnboardingGoals(tx, row, current)
      }
      return {
        state: finishIdentityOnboarding({ ...current, goals }, goals[0]),
        value: undefined,
      }
    })
    return { workspaceDetailsSeenAt: state.workspaceDetailsSeenAt! }
  }
)

const customDomainInputSchema = z
  .object({
    action: z.enum(['add', 'refresh', 'makePrimary', 'remove']),
    hostname: z.string().trim().min(1).max(253),
  })
  .strict()

const log = logger.child({ component: 'web-addresses' })

/**
 * A web address as the Domains page shows it. `provenBy` is set when the
 * operator accepted a zone this workspace already proved in place of the
 * challenge record, named only when the viewer may see what proved it.
 */
export type WebAddress = CustomDomainInstruction & { provenBy: ShownProofSource | null }

export const getCloudCustomDomainsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<WebAddress[]> => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
    const identity = await currentCloudIdentity()
    if (!identity) throw new Error('Cloud workspace identity is not enabled')
    const { fetchWorkspaceCustomDomains } = await import('@/lib/server/control-plane/client')
    const domains = await fetchWorkspaceCustomDomains()
    return domains.map((domain) => {
      const source = domain.ownership === 'proven-zone' ? domain.ownershipSource : undefined
      return { ...domain, provenBy: source ? shownProofSource(source, auth.permissions) : null }
    })
  }
)

async function hostnameProofReader() {
  const { readHostnameProofs } = await import('@/lib/server/domains/domain-proof/hostname-proof')
  return readHostnameProofs()
}

export const hasCustomDomainEntitlementFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
  const { hasEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
  return hasEntitlement('customDomain')
})

/** A change to a custom domain refused, with words written for the page. */
export interface CustomDomainRefusal {
  ok: false
  code: 'CUSTOM_DOMAIN_USED_BY_SECTION'
  /** The section using the domain, for the page to name. */
  section: PortalSection
  message: string
}

/**
 * The section whose hostname `hostname` is, if any, ready or not. Making it
 * the primary domain would make the primary domain that section's host too.
 */
async function sectionUsing(hostname: string): Promise<PortalSection | null> {
  const [{ getSectionDomains }, { sectionOfHost }] = await Promise.all([
    import('@/lib/server/domains/settings/section-domains.service'),
    import('@/lib/shared/section-domains'),
  ])
  return sectionOfHost(hostname, await getSectionDomains('fresh'))
}

export const mutateCloudCustomDomainFn = createServerFn({ method: 'POST' })
  .validator(customDomainInputSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
    const current = await currentCloudIdentity()
    if (!current) throw new Error('Cloud workspace identity is not enabled')
    const { requireEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
    if (data.action === 'add') await requireEntitlement('customDomain')

    if (data.action === 'makePrimary') {
      const section = await sectionUsing(data.hostname)
      if (section) {
        const refusal: CustomDomainRefusal = {
          ok: false,
          code: 'CUSTOM_DOMAIN_USED_BY_SECTION',
          section,
          message: `${usedForLabel(section)} uses this domain. Remove it there first.`,
        }
        return refusal
      }
    }

    const mightChangeOrigin = data.action === 'makePrimary' || data.action === 'remove'
    let transferToken: string | null = null
    if (mightChangeOrigin) {
      const { auth } = await import('@/lib/server/auth')
      const generated = await auth.api.generateOneTimeToken({ headers: getRequestHeaders() })
      transferToken = generated.token
      if (!transferToken) throw new Error('Could not prepare a secure session transfer')
    }

    // A zone this workspace already proved goes with the hostname, so the
    // operator can accept it without a challenge record of its own.
    const sendsProof =
      (data.action === 'add' || data.action === 'refresh') && provenZoneProofsAccepted()
    const proof = sendsProof ? (await hostnameProofReader())(data.hostname) : null
    if (proof) {
      log.info({ hostname: data.hostname, zone: proof.zone, source: proof.source }, 'proven zone')
    }

    const { requestWorkspaceIdentityMutation } = await import('@/lib/server/control-plane/client')
    const response = await requestWorkspaceIdentityMutation({
      customDomain: proof ? { ...data, proof } : data,
    })
    const verified = await verifyIdentityProjectionToken(response.projectionToken)
    await writeIdentityProjection(verified.workspaceKey, verified.projection)
    if (data.action === 'add') {
      // The same domain on Settings > Domains, made in this one step; never a
      // reason to report the operator's accepted add as failed.
      const { ensureDomainForCustomDomain } =
        await import('@/lib/server/domains/domain-proof/ensure-domain')
      await ensureDomainForCustomDomain(data.hostname)
    }

    const originChanged = verified.projection.canonicalOrigin !== current.canonicalOrigin
    if (originChanged && !transferToken) {
      throw new ConflictError(
        'WORKSPACE_URL_CHANGED',
        'Workspace URL changed concurrently. Reload and try again.'
      )
    }
    return {
      ok: true as const,
      projection: verified.projection,
      transferToken: originChanged ? transferToken : null,
    }
  })

export const updateCloudIdentityFn = createServerFn({ method: 'POST' })
  .validator(cloudIdentityInputSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const current = await currentCloudIdentity()
    if (!current) throw new Error('Cloud workspace identity is not enabled')

    const requestedLabel = data.platformLabel?.trim().toLowerCase()
    const mightChangeOrigin =
      requestedLabel !== undefined &&
      requestedLabel !==
        (current.platformHostname ? platformLabelFromHostname(current.platformHostname) : null)

    // Mint before the control plane changes routing: after a second friendly
    // rename, this request's host becomes redirect-only immediately.
    let transferToken: string | null = null
    if (mightChangeOrigin) {
      const { auth } = await import('@/lib/server/auth')
      const generated = await auth.api.generateOneTimeToken({ headers: getRequestHeaders() })
      transferToken = generated.token
      if (!transferToken) throw new Error('Could not prepare a secure session transfer')
    }

    const { requestWorkspaceIdentityMutation } = await import('@/lib/server/control-plane/client')
    const response = await requestWorkspaceIdentityMutation(data)
    const verified = await verifyIdentityProjectionToken(response.projectionToken)
    await writeIdentityProjection(verified.workspaceKey, verified.projection)

    const originChanged = verified.projection.canonicalOrigin !== current.canonicalOrigin
    if (originChanged && !transferToken) {
      // This can only happen if another writer moved the origin between our
      // read and mutation. Refuse to strand the browser without a session.
      throw new ConflictError(
        'WORKSPACE_URL_CHANGED',
        'Workspace URL changed concurrently. Reload and try again.'
      )
    }
    return {
      projection: verified.projection,
      transferToken: originChanged ? transferToken : null,
    }
  })
