/**
 * Server functions for the hostname each portal section is served at. Gated
 * on settings.custom_domain on Cloud and self-hosted alike; refusals come back
 * as values (`{ ok: false, code, message }`) for the page to show.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { PORTAL_SECTIONS } from '@/lib/shared/section-domains'
import type { PortalSection } from '@/lib/shared/custom-domains'

const sectionSchema = z.enum(PORTAL_SECTIONS as [PortalSection, ...PortalSection[]])

const setSectionDomainSchema = z
  .object({
    section: sectionSchema,
    hostname: z.string().trim().max(253).nullable(),
  })
  .strict()

const service = () => import('@/lib/server/domains/settings/section-domains.service')

export type { SectionDomainsView } from '@/lib/server/domains/settings/section-domains.service'

export const getSectionDomainsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
  const { getSectionDomainsView } = await service()
  return getSectionDomainsView()
})

export const setSectionDomainFn = createServerFn({ method: 'POST' })
  .validator(setSectionDomainSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
    const { setSectionDomain } = await service()
    const result = await setSectionDomain(data.section, data.hostname)
    if (result.ok) {
      const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
      await recordAdminChange(auth, {
        event: 'section_domain.changed',
        target: { type: 'section_domain', id: data.section },
        after: { hostname: result.sectionDomains[data.section]?.hostname ?? null },
      })
    }
    return result
  })

export const verifySectionDomainFn = createServerFn({ method: 'POST' })
  .validator(z.object({ section: sectionSchema }).strict())
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN })
    const { verifySectionDomain } = await service()
    const result = await verifySectionDomain(data.section)
    // A check can leave a hostname unverified or marked; only one that confirms it is recorded.
    const entry = result.ok ? result.sectionDomains[data.section] : undefined
    if (entry?.verifiedAt && !entry.unconfirmedSince) {
      const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
      await recordAdminChange(auth, {
        event: 'section_domain.verified',
        target: { type: 'section_domain', id: data.section },
        after: { hostname: entry.hostname },
      })
    }
    return result
  })
