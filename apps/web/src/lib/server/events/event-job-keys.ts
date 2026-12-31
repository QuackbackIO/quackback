import crypto from 'crypto'
import type { HookTarget } from './hook-types'

function targetKey(target: HookTarget): string {
  return crypto
    .createHash('sha256')
    .update(target.deliveryKey ?? JSON.stringify(target.target ?? null))
    .digest('hex')
    .slice(0, 24)
}

/** Shared by the workflow turn check when a second visitor message
 * arrives before the previous outbox delivery finishes. */
export function eventHookJobId(eventId: string, target: HookTarget) {
  return `${eventId}:${target.type}:${targetKey(target)}`
}

/** The idempotency handle for one event's dispatch. */
export function workflowDispatchDedupeKey(eventId: string): string {
  return `workflow-dispatch:${eventId}`
}
