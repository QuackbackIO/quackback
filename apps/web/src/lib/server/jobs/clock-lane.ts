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
 * the lane down. The order is random, so that processes do not follow each other
 * through the fleet and one that is restarted often does not reach the same few
 * every time.
 *
 * The price is that work due before its workspace's turn waits for that turn. A
 * job-wake starts the loop at once, and a request that counts as use starts it on
 * the next refresh pass, as they do for any parked workspace.
 */
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'clock-lane' })

export const ASK_REST_FACTOR = 2
export const ASK_REST_MIN_MS = 500
export const ASK_REST_MAX_MS = 30_000

export interface ClockLaneDeps {
  /** Parked, with no loop. Any other workspace has no need to be asked. */
  isParked: (workspaceKey: string) => boolean
  /**
   * Ask the workspace when its next clock-driven work is due, and see that it wakes
   * for it. Must end: the lane waits for it.
   */
  ask: (workspaceKey: string) => Promise<void>
  /** A workspace is no longer waiting. */
  onAnswered?: () => void
}

export interface ClockLane {
  /** This workspace was parked without being asked. */
  add(workspaceKey: string): void
  /** True until the workspace has answered. */
  isWaiting(workspaceKey: string): boolean
  /** Ask no more. A question in flight is not waited for. */
  stop(): void
}

export function createClockLane(deps: ClockLaneDeps): ClockLane {
  const queue = new Set<string>()
  let asking: string | null = null
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const arm = (restMs: number): void => {
    if (stopped || asking !== null || timer || queue.size === 0) return
    timer = setTimeout(() => void askNext(), restMs)
    timer.unref?.()
  }

  const askNext = async (): Promise<void> => {
    timer = null
    for (const key of queue) if (!deps.isParked(key)) queue.delete(key)
    const waiting = [...queue]
    const workspaceKey = waiting[Math.floor(Math.random() * waiting.length)]
    if (stopped || workspaceKey === undefined) return

    queue.delete(workspaceKey)
    asking = workspaceKey
    const startedAt = Date.now()
    try {
      await deps.ask(workspaceKey)
    } catch (err) {
      log.warn({ err, workspace_key: workspaceKey }, 'could not record when a workspace is due')
    }
    asking = null
    if (stopped) return
    const rest = ASK_REST_FACTOR * (Date.now() - startedAt)
    arm(Math.min(Math.max(rest, ASK_REST_MIN_MS), ASK_REST_MAX_MS))
    deps.onAnswered?.()
  }

  return {
    add(workspaceKey) {
      if (stopped) return
      queue.add(workspaceKey)
      arm(0)
    },
    isWaiting(workspaceKey) {
      return asking === workspaceKey || queue.has(workspaceKey)
    },
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
      queue.clear()
    },
  }
}
