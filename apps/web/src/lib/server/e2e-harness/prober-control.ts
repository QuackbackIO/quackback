/**
 * The e2e prober switch: stop or start this process's prober, or its ingest
 * liveness stamps, so a test can see what the product does while monitor
 * checks are not running (a Down confirmed before a stop, the circuit breaker
 * across a restart) or while heartbeat pings are not being accepted.
 *
 * Reached only through `/api/e2e/prober`, behind the harness gate
 * (`./gate.ts`). Workspace-wide: only a spec that runs with no other test
 * (`*.serial.spec.ts`) may use it, and it starts what it stopped.
 */
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'e2e-prober-control' })

const ACTIONS = {
  'prober-stop': async () => {
    const { stopProber } = await import('@/lib/server/domains/status/prober')
    await stopProber()
  },
  'prober-start': async () => {
    const { startProber } = await import('@/lib/server/domains/status/prober')
    startProber()
  },
  'ingest-stop': async () => {
    const { stopIngestLivenessStamps } =
      await import('@/lib/server/domains/status/status.ingest-liveness')
    stopIngestLivenessStamps()
  },
  'ingest-start': async () => {
    const { startIngestLivenessStamps } =
      await import('@/lib/server/domains/status/status.ingest-liveness')
    startIngestLivenessStamps()
  },
} as const

export type E2eProberAction = keyof typeof ACTIONS

export const E2E_PROBER_ACTIONS: readonly string[] = Object.keys(ACTIONS)

export type E2eProberResult = { ok: true; action: E2eProberAction } | { ok: false; error: string }

/** Validate a request body and run the action it names. */
export async function runE2eProberControl(body: unknown): Promise<E2eProberResult> {
  const action = (body as { action?: unknown } | null)?.action
  if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) {
    return { ok: false, error: `Unknown action. Known: ${E2E_PROBER_ACTIONS.join(', ')}` }
  }
  const name = action as E2eProberAction
  log.info({ action: name }, 'e2e prober control')
  await ACTIONS[name]()
  return { ok: true, action: name }
}
