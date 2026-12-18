import { createFileRoute } from '@tanstack/react-router'
import { harnessNotFound, isE2eHarnessEnabled } from '@/lib/server/e2e-harness/gate'

/**
 * Test-only: stop or start this process's prober or its ingest liveness
 * stamps. Body: `{ "action": "prober-stop" | "prober-start" | "ingest-stop" |
 * "ingest-start" }`. 404 unless the e2e harness gate is open (see
 * lib/server/e2e-harness/gate.ts).
 */
export async function handleE2eProber(request: Request): Promise<Response> {
  if (!isE2eHarnessEnabled()) return harnessNotFound()
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Body must be JSON' }, { status: 400 })
  }
  const { runE2eProberControl } = await import('@/lib/server/e2e-harness/prober-control')
  const outcome = await runE2eProberControl(body)
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: 400 })
  return Response.json(outcome)
}

export const Route = createFileRoute('/api/e2e/prober')({
  server: {
    handlers: {
      POST: ({ request }) => handleE2eProber(request),
    },
  },
})
