import { z } from 'zod'
import type { IdentityProviderId } from '@quackback/ids'
import { httpsUrl } from '@/lib/shared/schemas/auth'
import { PROFILE_FIELDS, isRoleRuleRoleId } from '@/lib/shared/oidc-claim-mapping'
import { OIDC_REDIRECT_STYLES } from '@/lib/shared/oidc-redirect'

const verifiedDomainId = z.string().regex(/^domain_/) as z.ZodType<`domain_${string}`>

export const removeVerifiedDomainInput = z.object({ id: verifiedDomainId })

/** TypeID validator for an identity-provider row id. */
export const identityProviderId = z.string().regex(/^idp_/) as z.ZodType<IdentityProviderId>

const idpRole = z.enum(['admin', 'member', 'user'])

/** A role rule. `roleId` grants a workspace role and rides the member tier only;
 *  whether the saver may grant it is checked in the service. */
const roleRuleFields = {
  whenContains: z.string(),
  role: idpRole,
  roleId: z.string().refine(isRoleRuleRoleId, { message: 'Invalid role id.' }).optional(),
}
const customRoleOnMemberTier = {
  check: (rule: { role: string; roleId?: string }) =>
    rule.roleId === undefined || rule.role === 'member',
  message: 'A workspace role can only be granted on the member tier.',
}
const roleRuleSchema = z
  .object(roleRuleFields)
  .refine(customRoleOnMemberTier.check, { message: customRoleOnMemberTier.message })

/** Mirror of `IdentityProviderClaimMapping`, section by section. */
const claimRoleSchema = z.object({
  claimPath: z.string(),
  rules: z.array(
    z
      .object(roleRuleFields)
      .passthrough()
      .refine(customRoleOnMemberTier.check, { message: customRoleOnMemberTier.message })
  ),
  syncOnEverySignIn: z.boolean().optional(),
})

const claimMappingSchema = z
  .object({
    profile: z
      .object({
        sources: z.array(z.enum(['idToken', 'userinfo', 'accessTokenJwt'])).optional(),
        claims: z
          .object({
            id: z.string().optional(),
            email: z.string().optional(),
            name: z.string().optional(),
            username: z.string().optional(),
            image: z.string().optional(),
          })
          .passthrough()
          .optional(),
        allowMissingEmail: z.boolean().optional(),
        syncOnSignIn: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    role: claimRoleSchema.passthrough().optional(),
    attributes: z
      .object({
        map: z
          .array(z.object({ claimPath: z.string(), attributeKey: z.string() }).passthrough())
          .optional(),
        overrideExisting: z.boolean().optional(),
        syncOnSignIn: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

/**
 * Identity-provider registrationIds are restricted to the generated `oidc_`
 * namespace plus the two legacy ids (`sso` / `custom-oidc`). This blocks
 * registering a provider under a built-in method id such as `credential`,
 * `magic-link`, or a social id like `google`: a registered OIDC provider is
 * allowed by `isAuthMethodAllowed` BEFORE the built-in toggles are consulted,
 * so a provider named `credential` would let password sign-ins bypass
 * `authConfig.oauth.password === false`.
 */
export function isAllowedRegistrationId(id: string): boolean {
  return id === 'sso' || id === 'custom-oidc' || /^oidc_[a-z0-9]+$/i.test(id)
}

export const upsertIdentityProviderInput = z.object({
  // Present when editing; absent on create (matched by registrationId).
  id: identityProviderId.optional(),
  registrationId: z.string().min(1).max(64).refine(isAllowedRegistrationId, {
    message: 'registrationId must be a generated oidc_ id (or the legacy sso / custom-oidc).',
  }),
  label: z.string().min(1).max(120),
  // IdP family from the setup shortcut — purely drives which editor controls
  // and label render; does not affect Better-Auth registration.
  kind: z.enum(['okta', 'auth0', 'keycloak', 'entra', 'google', 'other']).nullable().optional(),
  clientId: z.string().min(1).max(512),
  discoveryUrl: httpsUrl.nullable().optional(),
  authorizationUrl: httpsUrl.nullable().optional(),
  tokenUrl: httpsUrl.nullable().optional(),
  userInfoUrl: httpsUrl.nullable().optional(),
  jwksUri: httpsUrl.nullable().optional(),
  issuer: httpsUrl.nullable().optional(),
  scopes: z.string().max(512).nullable().optional(),
  prompt: z.string().max(64).nullable().optional(),
  tokenEndpointAuthMethod: z.string().max(32).nullable().optional(),
  idTokenNonce: z.string().max(16).nullable().optional(),
  enabled: z.boolean().optional(),
  autoCreateUsers: z.boolean().optional(),
  autoProvisionRole: idpRole.nullable().optional(),
  claimMapping: claimMappingSchema.nullable().optional(),
  showButton: z.boolean().optional(),
  acknowledgeIdentifierChange: z.boolean().optional(),
  acknowledgeAdminRules: z.boolean().optional(),
})

const profileField = z.enum(PROFILE_FIELDS)

const claimMappingOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('setProfileClaim'),
    field: profileField,
    path: z.string(),
  }),
  z.object({ op: z.literal('resetProfileClaim'), field: profileField }),
  z.object({ op: z.literal('setProfileSync'), syncOnSignIn: z.boolean() }),
  z.object({
    op: z.literal('setSources'),
    sources: z.array(z.enum(['idToken', 'userinfo', 'accessTokenJwt'])),
  }),
  z.object({ op: z.literal('resetSources') }),
  z.object({ op: z.literal('setAllowMissingEmail'), allow: z.boolean() }),
  z.object({ op: z.literal('setRolePath'), claimPath: z.string() }),
  z.object({
    op: z.literal('insertRoleRule'),
    index: z.number().int().nonnegative(),
    rule: roleRuleSchema,
  }),
  z.object({
    op: z.literal('editRoleRule'),
    index: z.number().int().nonnegative(),
    rule: roleRuleSchema,
  }),
  z.object({ op: z.literal('removeRoleRule'), index: z.number().int().nonnegative() }),
  z.object({
    op: z.literal('reorderRoleRule'),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal('setRoleSync'), syncOnEverySignIn: z.boolean() }),
  z.object({ op: z.literal('removeRole') }),
  z.object({
    op: z.literal('insertPeopleMapping'),
    index: z.number().int().nonnegative(),
    entry: z.object({ claimPath: z.string(), attributeKey: z.string() }),
  }),
  z.object({
    op: z.literal('editPeopleMapping'),
    index: z.number().int().nonnegative(),
    entry: z.object({ claimPath: z.string(), attributeKey: z.string() }),
  }),
  z.object({ op: z.literal('removePeopleMapping'), index: z.number().int().nonnegative() }),
  z.object({
    op: z.literal('setPeopleFlags'),
    overrideExisting: z.boolean().optional(),
    syncOnSignIn: z.boolean().optional(),
  }),
])

export const saveClaimMappingInput = z.object({
  id: identityProviderId,
  expectedClaimMapping: z.unknown(),
  operations: z.array(claimMappingOperationSchema),
  acknowledgeIdentifierChange: z.boolean().optional(),
  acknowledgeAdminRules: z.boolean().optional(),
})

export const deleteIdentityProviderInput = z.object({ id: identityProviderId })

export const setRedirectStyleInput = z.object({
  id: identityProviderId,
  style: z.enum(OIDC_REDIRECT_STYLES),
})

export const setProviderCredentialsInput = z.object({
  id: identityProviderId,
  // Trim BEFORE min(1) so a whitespace-only secret is rejected, not saved as an
  // empty credential that still reads as `configured`.
  clientSecret: z.string().trim().min(1).max(2048),
})

export const addProviderDomainInput = z.object({
  providerId: identityProviderId,
  name: z.string().min(1).max(253),
})

export const verifyProviderDomainInput = z.object({
  providerId: identityProviderId,
  id: verifiedDomainId,
})

export const setDomainEnforcedInput = z.object({
  id: verifiedDomainId,
  enforced: z.boolean(),
})
