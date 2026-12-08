/**
 * Domains added by name on Settings > Domains.
 *
 * Only `settings.manage` adds, checks or removes a domain. Every holder of a
 * Domains page permission reads them, so the page shows each viewer the
 * domain's ownership whichever of its uses they manage.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { DOMAINS_PAGE_PERMISSIONS } from '@/lib/shared/domains-permissions'
import {
  shownProofSource,
  type DomainRecordCheck,
  type ShownProofSource,
} from '@/lib/shared/domain-proof'
import { assertAnyPermission, requireAuth } from './auth-helpers'
import type {
  AddedDomainSummary,
  DomainDetail,
} from '@/lib/server/domains/domain-proof/domains-overview'

export type { AddedDomainSummary, DomainDetail }

export type DomainOwnershipResult = DomainRecordCheck<ShownProofSource>

const nameInput = z.object({ name: z.string().max(253) })

/** Add a domain by its name. Idempotent: an added name returns as it was. */
export const addDomainFn = createServerFn({ method: 'POST' })
  .validator(nameInput)
  .handler(async ({ data }): Promise<{ name: string }> => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { addDomain, getDomain } =
      await import('@/lib/server/domains/domain-proof/domains.service')
    // Adding a name twice returns the row already there, which is no change.
    const existed = (await getDomain(data.name)) !== null
    const row = await addDomain(data.name)
    if (!existed) {
      const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
      await recordAdminChange(auth, {
        event: 'domain.added',
        target: { type: 'domain', id: row.name },
      })
    }
    return { name: row.name }
  })

/** Look for an added domain's ownership record now. */
export const checkDomainOwnershipFn = createServerFn({ method: 'POST' })
  .validator(nameInput)
  .handler(async ({ data }): Promise<DomainOwnershipResult> => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { checkDomainOwnership } =
      await import('@/lib/server/domains/domain-proof/domains.service')
    const result = await checkDomainOwnership(data.name)
    // Only a check that found the domain's own record writes anything. One that
    // finds nothing, or rests on an already-proven zone, changes nothing.
    if (result.ok && result.via === 'dns') {
      const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
      await recordAdminChange(auth, {
        event: 'domain.verified',
        target: { type: 'domain', id: data.name },
      })
    }
    if (!result.ok || result.via === 'dns') return result
    return { ok: true, via: shownProofSource(result.via, auth.permissions) }
  })

/** Remove an added domain. Refused while any use still holds its name. */
export const removeDomainFn = createServerFn({ method: 'POST' })
  .validator(nameInput)
  .handler(async ({ data }): Promise<{ name: string }> => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { removeDomain } = await import('@/lib/server/domains/domain-proof/domains.service')
    await removeDomain(data.name)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'domain.removed',
      target: { type: 'domain', id: data.name },
    })
    return { name: data.name }
  })

/** One domain as its own page shows it. */
export const getDomainFn = createServerFn({ method: 'GET' })
  .validator(nameInput)
  .handler(async ({ data }): Promise<DomainDetail> => {
    const auth = await requireAuth()
    assertAnyPermission(auth, DOMAINS_PAGE_PERMISSIONS)
    const { getDomainDetail } = await import('@/lib/server/domains/domain-proof/domains-overview')
    return getDomainDetail(data.name, auth.permissions)
  })

/** The domains added by name, for the Domains list. */
export const listDomainsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<AddedDomainSummary[]> => {
    assertAnyPermission(await requireAuth(), DOMAINS_PAGE_PERMISSIONS)
    const { listAddedDomainSummaries } =
      await import('@/lib/server/domains/domain-proof/domains-overview')
    return listAddedDomainSummaries()
  }
)
