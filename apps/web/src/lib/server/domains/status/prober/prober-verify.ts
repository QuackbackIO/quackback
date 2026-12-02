/**
 * The prober's side of the unattended post guard's fresh check
 * (`prober-fresh-check.ts`), run against a `ProberRuntime`'s loaded
 * workspaces.
 *
 * - `verifyNow`: one check of a monitor this runtime holds, through the
 *   runtime's own check path (host caps, retries, the lag guard). It counts
 *   for nothing: no verdict, no rollup. Null when the runtime does not hold
 *   the workspace's shard live, so the caller asks the prober that does.
 * - `FreshCheckResponder.poll`: read this source's open requests in each
 *   workspace where a monitor is not known to be Up (failing, Down, or not
 *   confirmed either way since this prober claimed it) and answer them. A
 *   request is only made for a Down, so a workspace where every monitor is
 *   Up is not read. `prober/index.ts` runs it every `FRESH_CHECK_POLL_MS`,
 *   one pass at a time.
 */
import { logger } from '@/lib/server/logger'
import type { ProberBackend } from './prober-backend'
import type { FreshCheckAnswer } from './prober-fresh-check'
import type { ProberRuntime } from './prober-runtime'

const log = logger.child({ component: 'status-prober' })

/**
 * One fresh check of a monitor. `not_checked` when the monitor is not loaded
 * at `configRevision`, the breaker is open, or the check could not run.
 */
export async function verifyNow(
  runtime: ProberRuntime,
  workspaceKey: string,
  componentId: string,
  configRevision: number
): Promise<FreshCheckAnswer | null> {
  const ws = runtime.workspaces.get(workspaceKey)
  if (!ws || !runtime.isLive(ws.shard)) return null
  const entry = ws.monitors.get(componentId)
  if (!entry || entry.retired || entry.assignment.configRevision !== configRevision) {
    return 'not_checked'
  }
  // A failure while the breaker is open may be our own network's.
  if (runtime.breaker.isOpen()) return 'not_checked'
  const run = runtime.probeWithRetries(entry)
  runtime.track(
    run.then(
      () => undefined,
      () => undefined
    )
  )
  const probed = await run
  if (!probed || !runtime.isLive(ws.shard) || runtime.breaker.isOpen()) return 'not_checked'
  return probed.result.outcome === 'down' ? 'down' : 'up'
}

/** Answers this source's open fresh check requests for one runtime. */
export class FreshCheckResponder {
  /** Requests being answered, so a slow one is not run twice. */
  private readonly answering = new Set<string>()
  private polling: Promise<void> | null = null

  constructor(
    private readonly runtime: ProberRuntime,
    private readonly backend: Pick<ProberBackend, 'freshChecks'>
  ) {}

  /** One pass over the workspaces, never two at once; the answers run on in the background. */
  poll(): Promise<void> {
    this.polling ??= this.pass().finally(() => {
      this.polling = null
    })
    return this.polling
  }

  private async pass(): Promise<void> {
    for (const ws of [...this.runtime.workspaces.values()]) {
      if (!this.runtime.isLive(ws.shard)) continue
      const maybeDown = [...ws.monitors.values()].some(
        (e) => e.threshold.verdict !== 'up' || e.threshold.failures > 0
      )
      if (!maybeDown) continue
      let requests
      try {
        requests = await this.backend.freshChecks.pending(ws.key)
      } catch (err) {
        log.warn({ err, workspaceKey: ws.key }, 'could not read fresh check requests')
        continue
      }
      for (const request of requests) {
        const key = `${ws.key}:${request.componentId}:${request.requestedAt.getTime()}`
        if (this.answering.has(key)) continue
        this.answering.add(key)
        void verifyNow(this.runtime, ws.key, request.componentId, request.configRevision)
          .then(async (outcome) => {
            // The shard moved on while it ran: its new owner answers.
            if (outcome !== null) await this.backend.freshChecks.answer(ws.key, request, outcome)
          })
          .catch((err) =>
            log.warn(
              { err, componentId: request.componentId },
              'could not answer a fresh check request'
            )
          )
          .finally(() => this.answering.delete(key))
      }
    }
  }
}
