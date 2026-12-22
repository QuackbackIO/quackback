import type { z } from 'zod'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { normalizeDomain } from '@/lib/server/auth/normalize-domain'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { shownProofSource } from '@/lib/shared/domain-proof'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { ensureDomain, checkDomainOwnership, removeDomain } from '../domain-proof/domains.service'
import {
  getDomainDetail,
  listAddedDomainSummaries,
  listSendingDomainSummaries,
  listSignInDomainSummaries,
} from '../domain-proof/domains-overview'
import {
  getSectionDomainsView,
  setSectionDomain,
  verifySectionDomain,
} from '../settings/section-domains.service'
import { type ApiAuthContext, apiKeyAuditActor, apiScopeHeld } from './auth'
import { domainName, type sectionInput, type sectionHost } from './domains-contract'

export const addedDomains = listAddedDomainSummaries
export const sendingDomains = listSendingDomainSummaries
export const sections = getSectionDomainsView

// A settings-only key may see that a zone is proven, without identifying
// the workspace's sign-in provider as the source of that proof.
function visibleProofs(auth: ApiAuthContext) {
  return [...auth.permissions].filter(
    (p) => p !== PERMISSIONS.AUTH_MANAGE || apiScopeHeld(auth, 'read:access')
  )
}

export const signInDomains = (auth: ApiAuthContext) =>
  listSignInDomainSummaries(visibleProofs(auth))

function canonical(name: string) {
  const value = normalizeDomain(name)
  if (!value)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Choose a public domain name without a path or scheme.'
    )
  return value
}

export async function domainDetail(auth: ApiAuthContext, url: URL) {
  const parsed = domainName.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success) throw new ValidationError('VALIDATION_ERROR', 'Provide one domain name.')
  return getDomainDetail(canonical(parsed.data.name), visibleProofs(auth))
}
type Named = z.infer<typeof domainName>
export async function add(auth: ApiAuthContext, input: Named, headers: Headers) {
  const result = await ensureDomain(input.name)
  if (!result) throw new ValidationError('VALIDATION_ERROR', 'Use a public domain name.')
  const {
    domain: { name },
    created,
  } = result
  if (created)
    await recordAuditEvent({
      event: 'domain.added',
      actor: apiKeyAuditActor(auth),
      headers,
      target: { type: 'domain', id: name },
    })
  return getDomainDetail(name, visibleProofs(auth))
}

export async function verify(auth: ApiAuthContext, input: Named, headers: Headers) {
  const name = canonical(input.name)
  const result = await checkDomainOwnership(name)
  if (!result.ok) return { name, verified: false, reason: result.reason }
  if (result.via === 'dns')
    await recordAuditEvent({
      event: 'domain.verified',
      actor: apiKeyAuditActor(auth),
      headers,
      target: { type: 'domain', id: name },
    })
  return {
    name,
    verified: true,
    via: result.via === 'dns' ? result.via : shownProofSource(result.via, visibleProofs(auth)),
  }
}

export async function remove(auth: ApiAuthContext, input: Named, headers: Headers) {
  const name = canonical(input.name)
  await removeDomain(name)
  await recordAuditEvent({
    event: 'domain.removed',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'domain', id: name },
  })
  return { name, deleted: true }
}
export async function setSection(
  auth: ApiAuthContext,
  { section, hostname }: z.infer<typeof sectionHost>,
  headers: Headers
) {
  const result = await setSectionDomain(section, hostname)
  if (!result.ok) throw new ConflictError(result.code, result.message)
  const host = result.sectionDomains[section]?.hostname ?? null
  await recordAuditEvent({
    event: 'section_domain.changed',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'section_domain', id: section },
    metadata: { hostname: host },
  })
  return { section, hostname: host, sectionDomains: result.sectionDomains }
}
export async function verifySection(
  auth: ApiAuthContext,
  { section }: z.infer<typeof sectionInput>,
  headers: Headers
) {
  const result = await verifySectionDomain(section)
  if (!result.ok) throw new ConflictError(result.code, result.message)
  const entry = result.sectionDomains[section]
  const verified = !!entry?.verifiedAt && !entry.unconfirmedSince
  if (entry && verified)
    await recordAuditEvent({
      event: 'section_domain.verified',
      actor: apiKeyAuditActor(auth),
      headers,
      target: { type: 'section_domain', id: section },
      metadata: { hostname: entry.hostname },
    })
  return { section, verified, status: result.status, sectionDomains: result.sectionDomains }
}
