/**
 * After-commit workspace signaling.
 *
 * A job inserted on the caller's transaction is not visible to another
 * connection until that transaction commits. Signaling the scheduler
 * before commit can inspect an empty queue and go back to sleep — or
 * fire for a row that then rolls back.
 *
 * `db.transaction` is wrapped so every outer commit flushes the workspace
 * keys recorded during that transaction. Rollback discards them. Nested
 * `db.transaction` calls are savepoints: an inner throw restores the
 * pending set to the snapshot taken on entry.
 *
 * Enqueue outside a wrapped transaction is already committed, so it
 * delivers immediately.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'after-commit' })

/** Sentinel used when a single-workspace install has no ambient scope. */
export const SINGLE_WORKSPACE_KEY = '__single__'

export interface DurableWork {
  workspaceKey: string
  /** Job ids inserted in this commit. Empty when the note was a wake-only signal. */
  jobIds: string[]
}

interface AfterCommitFrame {
  depth: number
  /** workspaceKey → job ids (empty set = nudge only). */
  pending: Map<string, Set<string>>
  /** Work to run once the outer transaction commits (see {@link afterCommit}). */
  callbacks: Array<() => unknown>
}

const frames = new AsyncLocalStorage<AfterCommitFrame>()

type DurableWorkSink = (work: DurableWork) => void

const sinks: DurableWorkSink[] = []

/** Test seam. */
export function __resetAfterCommitForTests(): void {
  sinks.length = 0
}

/**
 * Called after a durable job (or equivalent) is visible.
 *
 * The job worker registers here so an after-commit flush rings the in-process
 * scheduler (`claimById` + nudge). Cloud `ROLE=web` registers an HTTP publisher
 * instead. There is no LISTEN doorbell on the pooled worker.
 */
export function onDurableWorkCommitted(sink: DurableWorkSink): () => void {
  sinks.push(sink)
  return () => {
    const i = sinks.indexOf(sink)
    if (i >= 0) sinks.splice(i, 1)
  }
}

/** A region of code whose durable work does not ring the scheduler. */
interface SignalHold {
  open: boolean
}

const holds = new AsyncLocalStorage<SignalHold>()

/**
 * Run `fn` without ringing the scheduler for the durable work it writes.
 *
 * For a caller that runs the rows itself as soon as `fn` returns: a visit to a
 * parked workspace (`jobs/parked-visits.ts`), where the signal would start the
 * job loop the visit exists to avoid. The rows are ordinary rows, so a loop
 * that starts anyway finds them on its poll.
 *
 * The hold ends when `fn` settles. Work that `fn` started and did not wait for
 * keeps this async context, so the hold is closed rather than left to go out
 * of scope: what such work writes later signals as usual.
 */
export async function withWorkSignalHeld<T>(fn: () => Promise<T>): Promise<T> {
  const hold: SignalHold = { open: true }
  try {
    return await holds.run(hold, fn)
  } finally {
    hold.open = false
  }
}

export function noteDurableWork(
  workspaceKey: string | null | undefined,
  opts?: { committed?: boolean; jobId?: string }
): void {
  if (!workspaceKey) return
  if (holds.getStore()?.open) return
  const frame = frames.getStore()
  if (frame && frame.depth > 0) {
    let ids = frame.pending.get(workspaceKey)
    if (!ids) {
      ids = new Set()
      frame.pending.set(workspaceKey, ids)
    }
    if (opts?.jobId) ids.add(opts.jobId)
    return
  }
  if (opts?.committed === false) return
  deliver({ workspaceKey, jobIds: opts?.jobId ? [opts.jobId] : [] })
}

function clonePending(pending: Map<string, Set<string>>): Map<string, Set<string>> {
  const copy = new Map<string, Set<string>>()
  for (const [key, ids] of pending) copy.set(key, new Set(ids))
  return copy
}

function deliver(work: DurableWork): void {
  for (const sink of sinks) {
    try {
      sink(work)
    } catch (err) {
      log.error({ err, workspaceKey: work.workspaceKey }, 'after-commit sink threw')
    }
  }
}

function flushPending(pending: Map<string, Set<string>>): void {
  const entries = [...pending.entries()]
  pending.clear()
  for (const [workspaceKey, ids] of entries) {
    deliver({ workspaceKey, jobIds: [...ids] })
  }
}

/**
 * Run `fn` as one after-commit frame. The real `db.transaction` wrapper
 * calls this; tests can call it directly.
 */
export async function runInAfterCommitFrame<T>(fn: () => Promise<T>): Promise<T> {
  const parent = frames.getStore()
  // Only an open transaction is a parent. Work started at a commit (a job
  // the commit woke, say) inherits that transaction's closed frame; its own
  // transaction must get a frame of its own, or it would flush nothing and
  // make every sibling sharing the old frame look as if it were inside it.
  if (parent && parent.depth > 0) {
    const snapshot = clonePending(parent.pending)
    const callbackCount = parent.callbacks.length
    parent.depth += 1
    try {
      return await fn()
    } catch (err) {
      parent.pending.clear()
      for (const [key, ids] of snapshot) parent.pending.set(key, ids)
      parent.callbacks.length = callbackCount
      throw err
    } finally {
      parent.depth -= 1
    }
  }

  const frame: AfterCommitFrame = { depth: 1, pending: new Map(), callbacks: [] }
  const result = await frames.run(frame, async () => {
    try {
      const value = await fn()
      flushPending(frame.pending)
      return value
    } catch (err) {
      frame.pending.clear()
      frame.callbacks.length = 0
      throw err
    } finally {
      // Work started inside the transaction can outlive it and still sees this
      // frame. Once the transaction is over it must read as closed.
      frame.depth = 0
    }
  })
  // Outside the frame, so whatever a callback writes is its own commit.
  for (const callback of frame.callbacks.splice(0)) await runCallback(callback)
  return result
}

async function runCallback(callback: () => unknown): Promise<void> {
  try {
    await callback()
  } catch (err) {
    log.error({ err }, 'after-commit callback threw')
  }
}

/** True while the caller is inside a `db.transaction` callback. */
export function isInsideDbTransaction(): boolean {
  const frame = frames.getStore()
  return frame !== undefined && frame.depth > 0
}

/**
 * Run `callback` once the current transaction commits, or now when none is
 * open. Dropped if the transaction (or the savepoint it was registered in)
 * rolls back. For cache drops that must not run before the write they follow
 * is visible to other connections. A throwing callback is logged.
 */
export async function afterCommit(callback: () => unknown): Promise<void> {
  const frame = frames.getStore()
  if (frame && frame.depth > 0) {
    frame.callbacks.push(callback)
    return
  }
  await runCallback(callback)
}

/** Bind a drizzle `transaction` method so its commit flushes pending work. */
export function wrapDbTransaction<TArgs extends unknown[], TResult>(
  transaction: (...args: TArgs) => TResult
): (...args: TArgs) => TResult {
  return ((...args: TArgs) => runInAfterCommitFrame(async () => await transaction(...args))) as (
    ...args: TArgs
  ) => TResult
}
