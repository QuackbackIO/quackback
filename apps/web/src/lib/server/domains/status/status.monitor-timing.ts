/**
 * When a monitor's Not posted incident posts with no person, alone or as
 * part of its group's shared incident. Pure.
 */
import type { StatusPublishMode, statusComponents } from '@/lib/server/db'

type MonitorRow = typeof statusComponents.$inferSelect

const MINUTE_MS = 60_000
/** The least time the team gets between a confirmed Down and an unattended post. */
export const MIN_HOLD_MS = 5 * MINUTE_MS
/**
 * A Not posted downtime that recovered less than this long ago resumes when
 * the monitor goes Down again, so a service down 4 minutes in every 6 still
 * posts. A group's Not posted draft takes new Downs as long.
 */
export const RESUME_WINDOW_MS = 10 * MINUTE_MS
/**
 * A new Down this soon after the monitor's incident resolved on its own
 * reopens that incident when it posts, instead of opening another.
 */
export const REOPEN_WINDOW_MS = 30 * MINUTE_MS

type PostTiming = Pick<MonitorRow, 'publishMode' | 'escalationMinutes'>

/**
 * When an unattended Not posted downtime posts: the later of `started_at` plus
 * the escalation window and `confirmed_at` plus the minimum hold. Customers
 * usually hear within the window, and the team always gets the hold, even
 * after a slow confirmation.
 */
export function computePostAt(startedAt: Date, confirmedAt: Date, escalationMinutes: number): Date {
  return new Date(
    Math.max(
      startedAt.getTime() + escalationMinutes * MINUTE_MS,
      confirmedAt.getTime() + MIN_HOLD_MS
    )
  )
}

/**
 * When a new downtime posts with no person: at confirmation for Post
 * automatically (the sweep's next tick, through the unattended post guard),
 * after the escalation window and minimum hold for Confirm first.
 */
export function initialPostAt(monitor: PostTiming, startedAt: Date, confirmedAt: Date): Date {
  return monitor.publishMode === 'post_automatically'
    ? confirmedAt
    : computePostAt(startedAt, confirmedAt, monitor.escalationMinutes)
}

/** The strictest of the monitors' publish modes: Confirm first when any of them is. */
export function strictestMode(
  monitors: ReadonlyArray<Pick<MonitorRow, 'publishMode'>>
): StatusPublishMode {
  return monitors.some((m) => m.publishMode !== 'post_automatically')
    ? 'confirm_first'
    : 'post_automatically'
}

/**
 * When a group's shared incident posts with no person: the earliest of its
 * monitors' posting times, each worked out under the strictest publish mode
 * among them, so a Post automatically monitor never hurries a group that
 * waits for a person.
 */
export function groupPostAt(
  members: ReadonlyArray<{ monitor: PostTiming; startedAt: Date; confirmedAt: Date | null }>
): Date | null {
  if (members.length === 0) return null
  const publishMode = strictestMode(members.map((m) => m.monitor))
  return new Date(
    Math.min(
      ...members.map((m) =>
        initialPostAt(
          { publishMode, escalationMinutes: m.monitor.escalationMinutes },
          m.startedAt,
          m.confirmedAt ?? m.startedAt
        ).getTime()
      )
    )
  )
}
