import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import type { IdentityProviderId } from '@quackback/ids'
import {
  upsertIdentityProviderInput,
  saveClaimMappingInput,
  setRedirectStyleInput,
  setProviderCredentialsInput,
  addProviderDomainInput,
  setDomainEnforcedInput,
} from '@/lib/shared/schemas/identity-provider'

// The old ssoOidc tree contains server-owned state. Provision each provider
// through its own service, and keep the sign-in switches an explicit list.
const toggle = z.boolean().optional()
const oauth = z
  .strictObject({
    password: toggle,
    magicLink: toggle,
    apple: toggle,
    discord: toggle,
    facebook: toggle,
    github: toggle,
    gitlab: toggle,
    google: toggle,
    linkedin: toggle,
    microsoft: toggle,
    reddit: toggle,
    twitter: toggle,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Choose at least one sign-in method.' })
export const signInChanges = z
  .strictObject({
    openSignup: toggle,
    oauth: oauth.optional(),
    twoFactor: z.strictObject({ required: z.boolean() }).optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
export const providerChanges = upsertIdentityProviderInput.strict().extend({
  id: (
    z.string().refine((id) => isValidTypeId(id, 'idp')) as z.ZodType<IdentityProviderId>
  ).optional(),
})
export const mappingChanges = saveClaimMappingInput
  .omit({ id: true })
  .strict()
  .extend({
    operations: saveClaimMappingInput.shape.operations.min(1).max(250),
    expectedClaimMapping: z.record(z.string(), z.unknown()).nullable(),
  })
export const credentialChanges = setProviderCredentialsInput.omit({ id: true }).strict()
export const redirectChanges = setRedirectStyleInput.omit({ id: true }).strict()
export const signInDomain = addProviderDomainInput.omit({ providerId: true }).strict()
export const enforceChanges = setDomainEnforcedInput.omit({ id: true }).strict()
