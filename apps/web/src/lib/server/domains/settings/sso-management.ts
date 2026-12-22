/** Shared, transport-independent SSO changes. Both entry points check auth.manage. */
import type { z } from 'zod'
import type { PrincipalId } from '@quackback/ids'
import type { Role } from '@/lib/shared/roles'
import type { PermissionKey } from '@/lib/shared/permissions'
import { withAuditEvent, type AuditActor } from '@/lib/server/audit/log'
import type {
  upsertIdentityProviderInput,
  saveClaimMappingInput,
  deleteIdentityProviderInput,
  setRedirectStyleInput,
  setProviderCredentialsInput,
  addProviderDomainInput,
  verifyProviderDomainInput,
  setDomainEnforcedInput,
} from '@/lib/shared/schemas/identity-provider'
import type { RemovalCheck } from '@/lib/server/domains/settings/identity-providers.service'
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { shownProofSource, type ShownProofSource } from '@/lib/shared/domain-proof'
import { diffProviderAudit } from '@/lib/server/auth/idp-audit-diff'
import { applyClaimMappingEdits } from '@/lib/shared/sso-claim-mapping-edit'

interface SsoActor {
  actor: AuditActor
  headers: Headers
  principal: { id: PrincipalId; role: Role }
  permissions: readonly PermissionKey[]
}
/**
 * Per-domain rate-limit (set-if-absent, 10s window). Throws when
 * throttled. Keyed on workspace+domain so admins can verify multiple
 * pending domains in parallel without throttling each other.
 */
async function assertVerifyDomainRateLimit(workspaceKey: string, domainId: string): Promise<void> {
  const { kvSetNx } = await import('@/lib/server/kv/pg-kv')
  const took = await kvSetNx(`verify-domain:${workspaceKey}:${domainId}`, 1, 10)
  if (!took) {
    throw new ConflictError(
      'VERIFY_RATE_LIMITED',
      'Slow down — wait a few seconds before retrying.'
    )
  }
}
export type VerifyDomainResult =
  | { verified: true; verifiedAt: string; via: 'dns' | ShownProofSource }
  | { verified: false; reason: 'no-record' | 'lookup-failed' | 'mismatch' | 'no-pending-domain' }

export async function manageUpsertIdentityProvider(
  auth: SsoActor,
  data: z.infer<typeof upsertIdentityProviderInput>
) {
  const { listIdentityProviders, upsertIdentityProvider } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { roleRuleGrantCheck } = await import('@/lib/server/domains/roles/role.rule-grants')
  const existing = await listIdentityProviders()
  const prior = data.id
    ? existing.find((p) => p.id === data.id)
    : existing.find((p) => p.registrationId === data.registrationId)

  // Plan gate. The carve-out is exactly one shape — taking a currently-enabled
  // provider out of service — so a workspace that loses the entitlement can
  // still switch SSO off. It deliberately mirrors the early lockout check below
  // rather than the looser `data.enabled !== false`: that form also let a
  // caller CREATE a provider, persisting a full set of connection details and
  // an idp.created audit event, merely by sending `enabled: false`. Editing an
  // already-disabled provider is a reconfiguration, not a take-out-of-service,
  // and needs the entitlement like any other write.
  //
  // No-op on any install without a cloud config.
  const isTakingProviderOutOfService = data.enabled === false && prior?.enabled === true
  if (!isTakingProviderOutOfService) {
    const { requireEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
    await requireEntitlement('sso')
  }

  // Refuse to disable the workspace's only working sign-in method (lockout).
  // Only a true→false transition on a currently-usable provider can do it.
  // The early refusal below reads the provider as it was before any lock. The
  // save judges the same rule again on the locked provider row, under the
  // settings row lock, and that check is armed for every disable: another
  // save may turn the provider on and a third turn the password off before
  // this one commits, so a provider that reads as off here proves nothing.
  let assertCanTakeOutOfService: RemovalCheck | undefined
  if (data.enabled === false) {
    const { checkIsOnlyWorkingSignInMethod, identityProviderRemovalGuard } =
      await import('@/lib/server/auth/sign-in-method-availability')
    if (
      prior?.enabled &&
      prior.configured &&
      (await checkIsOnlyWorkingSignInMethod(prior.id, existing))
    ) {
      throw new ConflictError(
        'LAST_SIGN_IN_METHOD',
        'Cannot disable the only enabled sign-in method. Enable another method first.'
      )
    }
    assertCanTakeOutOfService = await identityProviderRemovalGuard('disable')
  }

  // Field-level diff over the whole DTO. Recording only label + enabled left
  // every field that decides identity resolution — the endpoints, clientId,
  // scopes, the attribute mapping — with no trace, so repointing a claim and
  // then repointing it back produced two identical rows.
  const { before, after } = diffProviderAudit(prior ?? null, data)

  return withAuditEvent(
    {
      event: prior ? 'idp.updated' : 'idp.created',
      actor: auth.actor,
      target: { type: 'identity_provider', id: prior?.id ?? data.registrationId },
      before,
      after,
      headers: auth.headers,
    },
    async () =>
      upsertIdentityProvider({
        ...data,
        checkRoleGrants: roleRuleGrantCheck(auth.permissions, auth.principal.role),
        assertCanTakeOutOfService,
      })
  )
}

export async function manageSaveIdentityProviderClaimMapping(
  auth: SsoActor,
  data: z.infer<typeof saveClaimMappingInput>
) {
  const { requireEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
  await requireEntitlement('sso')

  const { listIdentityProviders, saveIdentityProviderClaimMapping } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { roleRuleGrantCheck } = await import('@/lib/server/domains/roles/role.rule-grants')
  const existing = await listIdentityProviders()
  const prior = existing.find((p) => p.id === data.id)
  if (!prior) {
    throw new ValidationError('IDP_NOT_FOUND', 'Identity provider not found.')
  }

  const nextMapping = applyClaimMappingEdits(prior.claimMapping, data.operations)
  const { before, after } = diffProviderAudit(prior, {
    ...prior,
    claimMapping: nextMapping as typeof prior.claimMapping,
  })

  return withAuditEvent(
    {
      event: 'idp.updated',
      actor: auth.actor,
      target: { type: 'identity_provider', id: data.id },
      before,
      after,
      headers: auth.headers,
    },
    async () =>
      saveIdentityProviderClaimMapping(data.id, {
        expectedClaimMapping: data.expectedClaimMapping,
        operations: data.operations,
        acknowledgeIdentifierChange: data.acknowledgeIdentifierChange,
        acknowledgeAdminRules: data.acknowledgeAdminRules,
        checkRoleGrants: roleRuleGrantCheck(auth.permissions, auth.principal.role),
      })
  )
}

export async function manageDeleteIdentityProvider(
  auth: SsoActor,
  data: z.infer<typeof deleteIdentityProviderInput>
) {
  // Refuse to remove the workspace's only working sign-in method — doing so
  // would lock everyone out. Mirrors the UI's disabled Remove button. This
  // refuses early; the delete judges the same rule again under the settings
  // row lock, so a save turning another method off at the same moment
  // cannot leave none.
  const { checkIsOnlyWorkingSignInMethod, identityProviderRemovalGuard } =
    await import('@/lib/server/auth/sign-in-method-availability')
  if (await checkIsOnlyWorkingSignInMethod(data.id)) {
    throw new ConflictError(
      'LAST_SIGN_IN_METHOD',
      'Cannot remove the only enabled sign-in method. Enable another method first.'
    )
  }
  const assertCanRemove = await identityProviderRemovalGuard('remove')

  return withAuditEvent(
    {
      event: 'idp.deleted',
      actor: auth.actor,
      target: { type: 'identity_provider', id: data.id },
      headers: auth.headers,
    },
    async () => {
      const { deleteIdentityProvider } =
        await import('@/lib/server/domains/settings/identity-providers.service')
      await deleteIdentityProvider(data.id, { assertCanRemove })
      return { success: true }
    }
  )
}

export async function manageSetIdentityProviderRedirectStyle(
  auth: SsoActor,
  data: z.infer<typeof setRedirectStyleInput>
) {
  const { listIdentityProviders, setIdentityProviderRedirectStyle } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const prior = (await listIdentityProviders()).find((p) => p.id === data.id)
  if (!prior) {
    throw new ValidationError('IDP_NOT_FOUND', 'Identity provider not found.')
  }

  return withAuditEvent(
    {
      event: 'idp.updated',
      actor: auth.actor,
      target: { type: 'identity_provider', id: prior.id },
      before: { redirectStyle: prior.redirectStyle },
      after: { redirectStyle: data.style },
      headers: auth.headers,
    },
    async () => {
      const saved = await setIdentityProviderRedirectStyle(prior.id, data.style)
      if (!saved) throw new ValidationError('IDP_NOT_FOUND', 'Identity provider not found.')
      return saved
    }
  )
}

export async function manageSetProviderCredentials(
  auth: SsoActor,
  data: z.infer<typeof setProviderCredentialsInput>
) {
  const { listIdentityProviders, stampDetailsChanged } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const provider = (await listIdentityProviders()).find((p) => p.id === data.id)
  if (!provider) {
    throw new ValidationError('IDP_NOT_FOUND', 'Identity provider not found.')
  }

  return withAuditEvent(
    {
      event: 'idp.credentials.changed',
      actor: auth.actor,
      target: { type: 'identity_provider', id: provider.id },
      metadata: { field: 'clientSecret', action: 'set' },
      headers: auth.headers,
    },
    async () => {
      const { savePlatformCredentials } =
        await import('@/lib/server/domains/platform-credentials/platform-credential.service')
      const { AUTH_CREDENTIAL_PREFIX } = await import('@/lib/server/auth/auth-providers')
      await savePlatformCredentials({
        integrationType: `${AUTH_CREDENTIAL_PREFIX}${provider.registrationId}`,
        credentials: { clientSecret: data.clientSecret.trim() },
        principalId: auth.principal.id,
      })
      await stampDetailsChanged(provider.id)
      return { success: true }
    }
  )
}

export async function manageAddProviderDomain(
  _auth: SsoActor,
  data: z.infer<typeof addProviderDomainInput>
) {
  const { domainRefusal, verifiableDomain } = await import('@/lib/server/auth/normalize-domain')
  const parsed = verifiableDomain.safeParse(data.name)
  if (!parsed.success) {
    const { code, message } = domainRefusal(parsed.error.issues)
    throw new ValidationError(code, message)
  }

  const { insertVerifiedDomain } = await import('@/lib/server/domains/settings/settings.service')
  return insertVerifiedDomain(parsed.data, data.providerId)
}

export async function manageVerifyProviderDomain(
  auth: SsoActor,
  data: z.infer<typeof verifyProviderDomainInput>
): Promise<VerifyDomainResult> {
  const { getWorkspaceSettings, stampVerifiedDomain } =
    await import('@/lib/server/domains/settings/settings.service')
  const workspace = await getWorkspaceSettings()
  if (!workspace?.settings?.id) {
    return { verified: false, reason: 'no-pending-domain' }
  }
  const dom = workspace.verifiedDomains.find(
    (d) => d.id === data.id && d.providerId === data.providerId
  )
  if (!dom) {
    return { verified: false, reason: 'no-pending-domain' }
  }
  await assertVerifyDomainRateLimit(workspace.settings.id, dom.id)

  const { checkSsoDomainOwnership } =
    await import('@/lib/server/domains/domain-proof/sso-domain-check')
  const check = await checkSsoDomainOwnership(dom)
  if (!check.ok) {
    return { verified: false, reason: check.reason }
  }

  const verifiedAt = new Date().toISOString()
  try {
    await stampVerifiedDomain({
      id: dom.id,
      expectedToken: dom.verificationToken,
      verifiedAt,
    })
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'STALE_VERIFICATION_TOKEN') {
      return { verified: false, reason: 'lookup-failed' }
    }
    throw err
  }
  return {
    verified: true,
    verifiedAt,
    via: check.via === 'dns' ? 'dns' : shownProofSource(check.via, auth.permissions),
  }
}

export async function manageSetDomainEnforced(
  auth: SsoActor,
  data: z.infer<typeof setDomainEnforcedInput>
) {
  const { listIdentityProviders } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { setVerifiedDomainEnforced } =
    await import('@/lib/server/domains/settings/settings.service')

  // Load providers for the owning provider's freshness gate + the audit
  // before-snapshot.
  const providers = await listIdentityProviders()

  let owningProvider: (typeof providers)[number] | undefined
  let dom: (typeof providers)[number]['domains'][number] | undefined
  for (const p of providers) {
    const match = p.domains.find((d) => d.id === data.id)
    if (match) {
      owningProvider = p
      dom = match
      break
    }
  }

  return withAuditEvent(
    {
      event: data.enforced ? 'idp.domain.enforced' : 'idp.domain.unenforced',
      actor: auth.actor,
      target: { type: 'sso_verified_domain', id: data.id },
      before: dom ? { enforced: dom.enforced } : null,
      after: { enforced: data.enforced },
      metadata: owningProvider ? { providerId: owningProvider.id } : undefined,
      headers: auth.headers,
    },
    async () => {
      if (data.enforced) {
        if (!owningProvider) {
          throw new ValidationError(
            'VERIFIED_DOMAIN_NOT_FOUND',
            'Domain is not linked to an identity provider.'
          )
        }
        const { isSsoEnforcementUnlocked } = await import('@/lib/server/auth/sso-gates')
        // Pass null (no team-wide sign-in fallback): enforcement requires a
        // successful TEST through THIS provider. `principal.lastSsoSignInAt`
        // is provider-independent, so accepting it would let a sign-in via
        // provider B unlock never-validated provider A.
        if (!isSsoEnforcementUnlocked(owningProvider, null)) {
          throw new ForbiddenError(
            'SSO_TEST_REQUIRED',
            'Run a successful test sign-in before enabling enforcement.'
          )
        }

        const { assertBreakGlassAvailable } =
          await import('@/lib/server/auth/sign-in-method-availability')
        await assertBreakGlassAvailable()
      }

      return setVerifiedDomainEnforced(data.id, data.enforced)
    }
  )
}
