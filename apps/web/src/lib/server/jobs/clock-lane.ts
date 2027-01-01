/**
 * The clock lane: asking workspaces that were parked unopened when their next
 * clock-driven work is due.
 *
 * A worker that starts finds every idle workspace without a loop. Each has to be
 * asked once, in its own database, whether it has work a clock will create
 * (`worker.ts` `recordClockWork`). Asked back to back, that opens every idle
 * database in the fleet within minutes of each start, and workspaces in use wait
 * behind the ones that are not.
 *
 * So the refresh pass parks an idle workspace it has no loop for as it is, and
 * this lane asks it afterwards: one workspace at a time per process, with a rest
 * of {@link ASK_REST_FACTOR} times the last question, between
 * {@link ASK_REST_MIN_MS} and {@link ASK_REST_MAX_MS}, so a slow database slows
 * the lane down. A question that takes longer than {@link ASK_LIMIT_MS} is left
 * to finish on its own while the lane goes on to the next workspace.
 *
 * The price is that work which fell due while no worker ran can wait for its
 * workspace's turn. A request or a job-wake starts the loop at once, as it does
 * for any parked workspace.
 */
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'clock-lane' })

export const ASK_REST_FACTOR = 2
export const ASK_REST_MIN_MS = 500
export const ASK_REST_MAX_MS = 30_000
export const ASK_LIMIT_MS = 60_000

export interface ClockLaneDeps {
  /** Parked, with no loop. Any other workspace has no need to be asked. */
  isParked: (workspaceKey: string) => boolean
  /** Ask the workspace when its next clock-driven work is due, and see that it wakes for it. */
  ask: (workspaceKey: string) => Promise<void>
}

export interface ClockLane {
  /** This workspace was parked without being asked. */
  add(workspaceKey: string): void
  /** True until the workspace has answered. */
  isWaiting(workspaceKey: string): boolean
  /** Ask no more, and wait for the questions in flight. */
  stop(): Promise<void>
}

export function createClockLane(deps: ClockLaneDeps): ClockLane {
  /** Not asked yet, in the order they were parked. */
  const queue = new Set<string>()
  const inFlight = new Map<string, Promise<void>>()
  let stopped = false
  let busy = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const next = (): string | null => {
    for (const key of queue) {
      // One whose last question never ended keeps its place until it does.
      if (inFlight.has(key)) continue
      queue.delete(key)
      if (deps.isParked(key)) return key
    }
    return null
  }

  const arm = (restMs: number): void => {
    if (stopped || busy || timer) return
    timer = setTimeout(start, restMs)
    timer.unref?.()
  }

  const start = (): void => {
    timer = null
    if (stopped) return
    const workspaceKey = next()
    if (workspaceKey === null) return

    busy = true
    let mine = true
    const startedAt = Date.now()
    const moveOn = (): void => {
      if (!mine) return
      mine = false
      busy = false
      clearTimeout(limit)
      const rest = ASK_REST_FACTOR * (Date.now() - startedAt)
      arm(Math.min(Math.max(rest, ASK_REST_MIN_MS), ASK_REST_MAX_MS))
    }
    const limit = setTimeout(() => {
      log.warn(
        { workspace_key: workspaceKey, limit_ms: ASK_LIMIT_MS },
        'a parked workspace is slow to say when its next work is due; asking the others meanwhile'
      )
      moveOn()
    }, ASK_LIMIT_MS)
    limit.unref?.()

    const question = async (): Promise<void> => {
      try {
        await deps.ask(workspaceKey)
      } catch (err) {
        log.warn({ err, workspace_key: workspaceKey }, 'could not record when a workspace is due')
      }
      inFlight.delete(workspaceKey)
      moveOn()
    }
    inFlight.set(workspaceKey, question())
  }

  return {
    add(workspaceKey) {
      if (stopped) return
      queue.add(workspaceKey)
      arm(0)
    },
    isWaiting(workspaceKey) {
      return queue.has(workspaceKey) || inFlight.has(workspaceKey)
    },
    async stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      queue.clear()
      await Promise.all(inFlight.values())
    },
  }
}
