import { z } from 'zod'
import { providerName } from './integration-sync-contract'

const secret = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[^\r\n\x00]+$/)
const https = z
  .string()
  .url()
  .max(4096)
  .startsWith('https://')
  .refine((input) => {
    try {
      const url = new URL(input)
      return !url.username && !url.password && !url.hash
    } catch {
      return false
    }
  }, 'Use an HTTPS endpoint without embedded user credentials or fragments.')
const revision = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional()
const webhook = { webhookUrl: https, sendTest: z.literal(true), revision }
export const directConnection = z
  .discriminatedUnion('provider', [
    z.strictObject({
      provider: z.literal('freshdesk'),
      apiKey: secret,
      subdomain: z
        .string()
        .max(63)
        .regex(/^[a-z0-9][a-z0-9-]*$/),
      revision,
    }),
    z.strictObject({
      provider: z.literal('stripe'),
      apiKey: secret.regex(/^(?:sk|rk)_/),
      revision,
    }),
    z.strictObject({ provider: z.literal('shortcut'), apiToken: secret, revision }),
    z.strictObject({
      provider: z.literal('azure_devops'),
      organizationUrl: https,
      pat: secret,
      revision,
    }),
    z.strictObject({ provider: z.literal('make'), ...webhook }),
    z.strictObject({ provider: z.literal('n8n'), ...webhook }),
    z.strictObject({ provider: z.literal('zapier'), ...webhook }),
    z.strictObject({
      provider: z.literal('ntfy'),
      url: https,
      token: secret.optional(),
      sendTest: z.literal(true),
      revision,
    }),
    z.strictObject({
      provider: z.literal('segment'),
      incomingSecret: secret.min(16).max(512),
      writeKey: secret.max(512).optional(),
      outgoingEnabled: z.boolean().default(false),
      revision,
    }),
  ])
  .refine(
    (data) => data.provider !== 'segment' || !data.outgoingEnabled || !!data.writeKey,
    'Provide a writeKey for outgoing Segment data.'
  )
export const providerRequest = z.strictObject({ provider: providerName })
export const appCredentials = providerRequest.extend({
  credentials: z.record(z.string().max(100), z.string().max(16384)),
})
