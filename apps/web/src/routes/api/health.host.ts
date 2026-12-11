import { createFileRoute } from '@tanstack/react-router'
// Read from the environment rather than through `config`, as readiness does:
// a probe must not fail because some unrelated variable is missing.
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { fleetId } from '@/lib/server/workspaces/fleet-id'
import { requestWorkspaceHost } from '@/lib/server/workspaces/saas-edge-host'

/**
 * Names the answer on every response of this route, so a caller can tell this
 * route's 404 (`unsupported`) from a build that has no such route.
 */
export const HOST_HEALTH_HEADER = 'x-quackback-host-health'

/**
 * Set to `1` on `/api/health` answers by a process with a fleet id: this build
 * has the host route, so asking it opens no workspace. A build without it
 * resolves the path as a workspace route, so a caller asks the route only
 * where this is set.
 */
export const HOST_ROUTE_ADVERTISED_HEADER = 'x-quackback-host-route'

/** Whether this process answers the host route from a fleet directory. */
export function hostRouteAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return isPooledTenancy(env) && fleetId(env) !== null
}

/** A host this fleet may be about to serve (a pull is every 30 s). */
const RETRY_AFTER_SECONDS = '30'

type HostHealth = 'served' | 'not_served' | 'unsupported'

function answer(
  status: number,
  health: HostHealth,
  body: Record<string, string>,
  extra: Record<string, string> = {}
): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', [HOST_HEALTH_HEADER]: health, ...extra },
  })
}

function notServed(reason: string): Response {
  return answer(
    503,
    'not_served',
    { status: 'unavailable', reason },
    { 'retry-after': RETRY_AFTER_SECONDS }
  )
}

/**
 * Does this fleet serve the host the request was made on?
 *
 * Answered from the fleet directory alone: no registry read, no workspace pool,
 * no workspace scope (the path is a fleet path in `request-scope.ts`). So an
 * external check that reaches the wrong fleet, or a fleet that has not pulled
 * the workspace yet, gets 503 with Retry-After, where `/api/health` answers 200
 * on any fleet without looking at the host.
 *
 * - 200 `served`: the directory holds the host as a workspace (or a redirecting
 *   hostname of one) that this fleet serves.
 * - 503 `not_served`: the directory has not loaded, does not hold the host, or
 *   holds a record it would refuse (suspended, deleting, invalid).
 * - 404 `unsupported`: no fleet id, so there is no directory to ask. A caller
 *   falls back to `/api/health`.
 */
export async function handleHostHealthProbe(
  request: Request,
  env: NodeJS.ProcessEnv = process.env
): Promise<Response> {
  if (!hostRouteAvailable(env)) {
    return answer(404, 'unsupported', { status: 'unsupported' })
  }
  // Imported here so a process without a fleet id never loads the workspaces
  // stack (and `postgres`), as readiness does.
  const { normalizeHostHeader } = await import('@/lib/server/workspaces/registry')
  const { directoryFetchedAt, directoryHost } = await import('@/lib/server/workspaces/directory')
  const hostname = normalizeHostHeader(requestWorkspaceHost(request, env))
  if (hostname === null) return notServed('no_host')
  if (directoryFetchedAt() === null) return notServed('directory_not_loaded')
  const lookup = directoryHost(hostname)
  if (!lookup) return notServed('not_on_this_fleet')
  if (lookup.kind === 'ok' || lookup.kind === 'redirect') {
    return answer(200, 'served', { status: 'ok' })
  }
  return notServed(lookup.kind)
}

export const Route = createFileRoute('/api/health/host')({
  server: {
    handlers: {
      GET: ({ request }) => handleHostHealthProbe(request),
    },
  },
})
