import type { z } from 'zod'
import type { IdentityProviderId, DomainId } from '@quackback/ids'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { SSO_VERIFY_RECORD_HOST, ssoVerifyRecordValue } from '@/lib/shared/domain-proof'
import { oidcCallbackPath } from '@/lib/shared/oidc-redirect'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { parseTypeId } from './validation'
import { teamGrantPermissions } from './team-grants'
import type * as contract from './identity-admin-contract'
import {
  getAuthConfig,
  getPublicAuthConfig,
  getWorkspaceSettings,
  removeVerifiedDomain,
} from '../settings/settings.service'
import { changeSignInMethods } from '../settings/sign-in-management'
import {
  listIdentityProviders,
  type IdentityProvider,
} from '../settings/identity-providers.service'
import { countProviderAccounts } from '../settings/identity-provider-accounts'
import type { VerifiedDomain } from '../settings/settings.types'
import * as management from '../settings/sso-management'

const providerId = (id: string) =>
  parseTypeId<IdentityProviderId>(id, 'idp', 'identity provider ID')
const domainId = (id: string) => parseTypeId<DomainId>(id, 'domain', 'domain ID')
function actor(auth: ApiAuthContext, headers: Headers) {
  return {
    headers,
    actor: apiKeyAuditActor(auth),
    permissions: teamGrantPermissions(auth),
    principal: { id: auth.scopePrincipalId ?? auth.principalId, role: auth.role },
  }
}

export async function methods() {
  const [stored, effective] = await Promise.all([getAuthConfig('fresh'), getPublicAuthConfig()])
  return {
    openSignup: stored.openSignup ?? true,
    twoFactor: { required: stored.twoFactor?.required ?? false },
    oauth: stored.oauth ?? {},
    available: effective.oauth,
  }
}
export async function updateMethods(
  auth: ApiAuthContext,
  data: z.infer<typeof contract.signInChanges>,
  headers: Headers
) {
  await changeSignInMethods(actor(auth, headers), data)
  return methods()
}

function domain(d: VerifiedDomain) {
  return {
    id: d.id,
    providerId: d.providerId ?? null,
    name: d.name,
    verifiedAt: d.verifiedAt,
    enforced: d.enforced,
    record: d.verifiedAt
      ? null
      : {
          host: SSO_VERIFY_RECORD_HOST + '.' + d.name,
          value: ssoVerifyRecordValue(d.verificationToken),
        },
  }
}

// Use an allowlist for every response, including writes. A provider may
// contain a test sign-in capture with a real person's identity and claims.
function provider(p: IdentityProvider) {
  return {
    id: p.id,
    registrationId: p.registrationId,
    label: p.label,
    kind: p.kind,
    enabled: p.enabled,
    configured: p.configured,
    clientId: p.clientId,
    discoveryUrl: p.discoveryUrl,
    authorizationUrl: p.authorizationUrl,
    tokenUrl: p.tokenUrl,
    userInfoUrl: p.userInfoUrl,
    jwksUri: p.jwksUri,
    issuer: p.issuer,
    scopes: p.scopes,
    prompt: p.prompt,
    tokenEndpointAuthMethod: p.tokenEndpointAuthMethod,
    idTokenNonce: p.idTokenNonce,
    autoCreateUsers: p.autoCreateUsers,
    autoProvisionRole: p.autoProvisionRole,
    showButton: p.showButton,
    claimMapping: p.claimMapping,
    redirectStyle: p.redirectStyle,
    callbackPath: oidcCallbackPath(p.registrationId, p.redirectStyle),
    domains: p.domains.map(domain),
    detailsChangedAt: p.detailsChangedAt,
    lastSuccessfulTestAt: p.lastSuccessfulTestAt,
    visibility: p.visibility,
    createdAt: p.createdAt,
    logoUrl: p.logoUrl,
  }
}
async function existingProvider(id: string) {
  const target = providerId(id)
  const row = (await listIdentityProviders()).find((p) => p.id === target)
  if (!row) throw new NotFoundError('IDP_NOT_FOUND', 'Identity provider not found.')
  return row
}
export async function providers() {
  return (await listIdentityProviders()).map(provider)
}
export async function getProvider(id: string) {
  const row = await existingProvider(id)
  return { ...provider(row), linkedIdentities: await countProviderAccounts(row.id) }
}
export async function saveProvider(
  auth: ApiAuthContext,
  data: z.infer<typeof contract.providerChanges>,
  headers: Headers
) {
  if (data.id) {
    const prior = await existingProvider(data.id)
    if (prior.registrationId !== data.registrationId)
      throw new ConflictError('PROVIDER_CHANGED', 'The provider registration ID cannot be changed.')
  }
  return provider(await management.manageUpsertIdentityProvider(actor(auth, headers), data))
}
export async function setSecret(
  auth: ApiAuthContext,
  id: string,
  data: z.infer<typeof contract.credentialChanges>,
  headers: Headers
) {
  return management.manageSetProviderCredentials(actor(auth, headers), {
    ...data,
    id: providerId(id),
  })
}
export async function mapping(
  auth: ApiAuthContext,
  id: string,
  data: z.infer<typeof contract.mappingChanges>,
  headers: Headers
) {
  return provider(
    await management.manageSaveIdentityProviderClaimMapping(actor(auth, headers), {
      ...data,
      id: providerId(id),
    })
  )
}
export async function redirectStyle(
  auth: ApiAuthContext,
  id: string,
  data: z.infer<typeof contract.redirectChanges>,
  headers: Headers
) {
  return provider(
    await management.manageSetIdentityProviderRedirectStyle(actor(auth, headers), {
      ...data,
      id: providerId(id),
    })
  )
}
export async function deleteProvider(auth: ApiAuthContext, id: string, headers: Headers) {
  return management.manageDeleteIdentityProvider(actor(auth, headers), { id: providerId(id) })
}
export async function domains() {
  return (await getWorkspaceSettings())?.verifiedDomains.map(domain) ?? []
}
export async function addDomain(
  auth: ApiAuthContext,
  id: string,
  data: z.infer<typeof contract.signInDomain>,
  headers: Headers
) {
  const row = await existingProvider(id)
  const saved = await management.manageAddProviderDomain(actor(auth, headers), {
    ...data,
    providerId: row.id,
  })
  if (saved.providerId !== row.id)
    throw new ConflictError(
      'DOMAIN_IN_USE',
      'This domain belongs to a different identity provider.'
    )
  return domain(saved)
}
export async function verifyDomain(
  auth: ApiAuthContext,
  id: string,
  target: string,
  headers: Headers
) {
  return management.manageVerifyProviderDomain(actor(auth, headers), {
    providerId: providerId(id),
    id: domainId(target),
  })
}
export async function enforceDomain(
  auth: ApiAuthContext,
  id: string,
  data: z.infer<typeof contract.enforceChanges>,
  headers: Headers
) {
  return domain(
    await management.manageSetDomainEnforced(actor(auth, headers), { ...data, id: domainId(id) })
  )
}
export async function removeDomain(auth: ApiAuthContext, id: string, headers: Headers) {
  await removeVerifiedDomain(domainId(id), { actor: apiKeyAuditActor(auth), headers })
  return { success: true }
}
