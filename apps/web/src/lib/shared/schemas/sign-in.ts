import { z } from 'zod'

export const updateAuthConfigSchema = z.object({
  oauth: z.record(z.string(), z.boolean().optional()).optional(),
  openSignup: z.boolean().optional(),
  ssoOidc: z
    .object({
      enabled: z.boolean().optional(),
      discoveryUrl: z.string().url().optional(),
      clientId: z.string().min(1).optional(),
      autoCreateUsers: z.boolean().optional(),
      autoProvisionRole: z.enum(['admin', 'member', 'user']).optional(),
      // Server-owned timestamps. `updateAuthConfig` stamps
      // `detailsChangedAt` itself when discoveryUrl/clientId change and
      // the SSO test callback stamps `lastSuccessfulTestAt`. They stay
      // in the schema (rather than `.strict()` rejecting them) so reads
      // that round-trip the whole config back through updateAuthConfig
      // — the config-file reconciler, the admin UI's draft save — don't
      // strip the values. UI callers never set them directly.
      detailsChangedAt: z.string().optional(),
      lastSuccessfulTestAt: z.string().optional(),
      attributeMapping: z
        .object({
          claimPath: z.string().min(1),
          rules: z.array(
            z.object({
              whenContains: z.string().min(1),
              role: z.enum(['admin', 'member', 'user']),
            })
          ),
          defaultRole: z.enum(['admin', 'member', 'user']),
          syncOnEverySignIn: z.boolean().optional(),
        })
        .optional(),
      // Per-domain SSO enforcement is server-owned via
      // setVerifiedDomainEnforcedFn (writes sso_verified_domain.enforced).
      // The legacy workspace-wide `ssoOidc.enforced` and `ssoOidc.domain`
      // keys are no longer part of the auth-config shape.
    })
    .strict()
    .optional(),
  twoFactor: z
    .object({
      required: z.boolean().optional(),
    })
    .strict()
    .optional(),
})

export type UpdateAuthConfigActionInput = z.infer<typeof updateAuthConfigSchema>
