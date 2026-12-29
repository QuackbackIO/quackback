import { createFileRoute } from '@tanstack/react-router'

/** Who this workspace is, for MCP authorization servers that look clients up by URL. */
export const Route = createFileRoute('/oauth/connector/client-metadata.json')({
  server: {
    handlers: {
      GET: async () => {
        const { connectorClientMetadataDocument } =
          await import('@/lib/server/domains/assistant/connectors/oauth-provider')
        return Response.json(connectorClientMetadataDocument(), {
          headers: { 'Cache-Control': 'public, max-age=3600', Vary: 'Host' },
        })
      },
    },
  },
})
