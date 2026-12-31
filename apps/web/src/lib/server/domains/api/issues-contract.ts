import { z } from 'zod'
import { providerName as provider } from './integration-sync-contract'

export const issueReference = z.strictObject({
  provider,
  reference: z.string().trim().min(1).max(500),
})
export const issueProvider = z.strictObject({ provider })
export const issueSearch = issueProvider.extend({ query: z.string().trim().min(1).max(160) })
const message = z.enum(['omit', 'include'])
export const issuePreview = issueProvider.extend({ message: message.default('omit') })
export const issueCreate = issueProvider.extend({
  message,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
