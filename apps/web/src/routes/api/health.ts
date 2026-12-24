import { createFileRoute } from '@tanstack/react-router'
import { handleLivenessProbe } from './health.live'
import { SEEN_HOST_HEADER } from '@/lib/server/domains/domain-proof/seen-host'
import { requestWorkspaceHost } from '@/lib/server/workspaces/saas-edge-host'
import { HOST_ROUTE_ADVERTISED_HEADER, hostRouteAvailable } from './health.host'

/**
 * Liveness, naming the host it was asked on (`SEEN_HOST_HEADER`), so the
 * custom domain check can tell that this server sees the hostname it asked for,
 * and, with a fleet id, advertising the host route (`health.host.ts`).
 */
export function handleHealthProbe(
  request: Request,
  env: NodeJS.ProcessEnv = process.env
): Response {
  const res = handleLivenessProbe()
  const host = requestWorkspaceHost(request, env)
  if (host) res.headers.set(SEEN_HOST_HEADER, host)
  if (hostRouteAvailable(env)) res.headers.set(HOST_ROUTE_ADVERTISED_HEADER, '1')
  return res
}

// Legacy probe path; /api/health/live is the canonical liveness endpoint.
export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: ({ request }) => handleHealthProbe(request),
    },
  },
})
