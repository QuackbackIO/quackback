import { resource } from './resource'
import { directConnection, providerRequest, appCredentials } from '../provider-access-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string(),
  result = z.object({ provider: text, configured: z.boolean(), fields: z.array(text) })

resource('/integrations/connect', 'Integrations', {
  post: {
    summary: 'Verify credentials and connect a provider',
    description:
      'For Make, n8n, Zapier and ntfy include sendTest=true. These providers receive a test message. Replacing a connection requires its current revision. Segment requires people.manage and segment.manage.',
    body: directConnection,
    data: z.object({ id, provider: text, connected: z.boolean() }),
  },
})
resource('/integrations/credentials', 'Integrations', {
  get: {
    summary: 'Describe OAuth app fields and delegated management without credential values',
    query: providerRequest,
    data: z.object({
      provider: text,
      configured: z.boolean(),
      managed: z.boolean(),
      fields: z.array(
        z.object({
          key: text,
          label: text,
          sensitive: z.boolean(),
          required: z.boolean(),
          url: z.boolean(),
        })
      ),
    }),
  },
  put: {
    summary: 'Replace the OAuth app credentials for a self-managed provider',
    body: appCredentials,
    data: result,
  },
  delete: {
    summary: "Remove a self-managed integration's OAuth app credentials",
    body: providerRequest,
    data: result,
  },
})
