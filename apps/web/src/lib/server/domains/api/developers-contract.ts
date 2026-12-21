import { z } from 'zod'
import { httpsUrl } from '@/lib/shared/schemas/auth'

export const developerPatch = z
  .strictObject({
    mcpEnabled: z.boolean().optional(),
    oauthDynamicClientRegistrationEnabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
export const personalKeyPolicy = z.strictObject({ enabled: z.boolean() })

export const socialProvider = z.strictObject({
  provider: z.enum([
    'apple',
    'discord',
    'facebook',
    'github',
    'gitlab',
    'google',
    'linkedin',
    'microsoft',
    'reddit',
    'twitter',
  ]),
})
const field = z.string().trim().min(1).max(8192)
export const socialCredentials = socialProvider.extend({
  credentials: z.strictObject({
    clientId: field,
    clientSecret: field,
    appBundleIdentifier: field.optional(),
    tenantId: field.optional(),
    issuer: httpsUrl.optional(),
  }),
})
