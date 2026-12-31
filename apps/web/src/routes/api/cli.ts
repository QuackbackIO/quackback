import { createFileRoute } from '@tanstack/react-router'

async function handle({ request }: { request: Request }) {
  const { cliEndpoint } = await import('@/lib/server/domains/api-keys/cli-login')
  return cliEndpoint(request)
}

// This is a credential bootstrap protocol, outside the key-authenticated v1 API.
export const Route = createFileRoute('/api/cli')({
  server: { handlers: { GET: handle, POST: handle } },
})
