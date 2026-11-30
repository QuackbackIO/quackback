/**
 * Held status notices.
 *
 * A quick status change (a roadmap drag, a portal team action) is saved at
 * once and reaches webhooks and integrations at once, but its followers are
 * told STATUS_NOTICE_HOLD_MS later, so the teammate can add a comment, choose
 * quiet, or undo first. Followers are always told once:
 *
 * - The hold is one delayed job on the events queue (the scheduler's sentinel
 *   pattern), keyed `post-status-notice--<postId>--<token>`. The token is what
 *   "Don't notify" cancels.
 * - Any later status change on the post inside the window takes the hold over:
 *   it keeps the status followers last heard of, so several quick moves send
 *   one notice for the final one, and moving back sends nothing.
 * - When the hold runs out the job re-reads the post and sends only the
 *   follower email and bell (never the status event again, so no webhook
 *   fires twice).
 */
import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { PostId, PostStatusId, PrincipalId } from '@quackback/ids'
import { db, boards, postStatuses, posts, eq } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { scheduleDispatch } from '@/lib/server/events/scheduler'
import { addDelayedJob, enqueueHookJobsWithIds } from '@/lib/server/events/process'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { HOOK_RETRY_ATTEMPTS } from '@/lib/server/events/retry-schedule'
import type { HookJobData } from '@/lib/server/events/hook-job'
import { getSubscriberTargets, statusEmailRecipientIds } from '@/lib/server/events/targets'
import { buildHookContext } from '@/lib/server/events/hook-context'
import type { EventActor, EventData, EventStatusChangeComment } from '@/lib/server/events/types'
import type { HookTarget } from '@/lib/server/events/hook-types'
import { STATUS_NOTICE_HOLD_MS } from '@/lib/shared/status-change-limit'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-status-hold' })

/** The job handler name the events queue routes a held notice to (hook-job.ts). */
export const HELD_STATUS_NOTICE_HANDLER = '__post_status_notice__'

/** The queue scheduleDispatch puts delayed jobs on (events/process.ts EVENTS_QUEUE). */
const EVENTS_QUEUE = 'events'
const KEY_PREFIX = 'post-status-notice--'
const keyPrefixFor = (postId: PostId) => `${KEY_PREFIX}${postId}--`
const keyFor = (postId: PostId, token: string) => `${keyPrefixFor(postId)}${token}`

/** A held notice, as its job carries it. */
export interface HeldStatusNotice {
  token: string
  postId: PostId
  /** The status followers last heard of: the post's status when the window opened. */
  fromStatusId: PostStatusId | null
  fromStatusName: string
  /** The status the notice announces. */
  toStatusId: PostStatusId
  actor: EventActor
}

/** What the caller learns about a hold it opened. */
export interface HeldStatusNoticeInfo {
  token: string
  /** When followers will be told, ISO 8601. */
  notifyAt: string
  /** How many people the status email will reach. */
  followers: number
}

/**
 * Open a hold: followers are told of the move from `fromStatus` to
 * `toStatusId` once the hold runs out, unless something cancels it first.
 */
export async function holdStatusNotice(
  input: Omit<HeldStatusNotice, 'token'>
): Promise<HeldStatusNoticeInfo> {
  const token = randomUUID()
  const { actor, ...rest } = input
  const notifyAt = new Date(Date.now() + STATUS_NOTICE_HOLD_MS)
  await scheduleDispatch({
    jobId: keyFor(input.postId, token),
    handler: HELD_STATUS_NOTICE_HANDLER,
    delayMs: STATUS_NOTICE_HOLD_MS,
    payload: { ...rest, token },
    actor,
  })
  const followers = actor.principalId
    ? (await statusEmailRecipientIds(input.postId, actor.principalId as PrincipalId)).length
    : 0
  return { token, notifyAt: notifyAt.toISOString(), followers }
}

function heldNoticeOf(config: Record<string, unknown>): HeldStatusNotice | null {
  const { token, postId, fromStatusId, fromStatusName, toStatusId, actor } = config
  if (typeof token !== 'string' || typeof postId !== 'string' || typeof toStatusId !== 'string')
    return null
  return {
    token,
    postId: postId as PostId,
    fromStatusId: typeof fromStatusId === 'string' ? (fromStatusId as PostStatusId) : null,
    fromStatusName: typeof fromStatusName === 'string' ? fromStatusName : 'Open',
    toStatusId: toStatusId as PostStatusId,
    actor: (actor as EventActor | undefined) ?? { type: 'service', displayName: 'scheduler' },
  }
}

/**
 * Take over the post's held notice, if one is waiting: it is removed (so it
 * never fires) and returned, so the caller can carry its "from" forward or
 * send it now with a comment. Null when nothing is held.
 */
export async function takeHeldStatusNotice(
  postId: PostId,
  executor: JobSqlExecutor = db
): Promise<HeldStatusNotice | null> {
  const result = await executor.execute(sql`
    DELETE FROM job_queue
    WHERE queue = ${EVENTS_QUEUE} AND status = 'pending'
      AND starts_with(coalesce(dedupe_key, ''), ${keyPrefixFor(postId)})
    RETURNING payload, created_at
  `)
  const rows = getExecuteRows<{
    payload: { config?: Record<string, unknown> } | null
    created_at: Date | string
  }>(result)
  // There is at most one; the oldest holds what followers last heard of.
  const oldest = rows.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))[0]
  return oldest?.payload?.config ? heldNoticeOf(oldest.payload.config) : null
}

/**
 * A status change by any other path (the dialog, REST, MCP, a linked tracker)
 * on a post whose notice is held: take the hold over, so followers are told
 * once. With `notify`, the notice is re-aimed at the new status and due now
 * (sent when the caller's transaction commits); a move back to where
 * followers last heard sends nothing. Without, it is dropped. Returns whether
 * a hold was waiting: the caller's own status event then tells no follower.
 */
export async function takeOverHeldStatusNotice(
  postId: PostId,
  toStatusId: PostStatusId,
  notify: boolean,
  executor: JobSqlExecutor = db
): Promise<boolean> {
  const held = await takeHeldStatusNotice(postId, executor)
  if (!held) return false
  if (notify && held.fromStatusId !== toStatusId) {
    const token = randomUUID()
    const { actor, ...rest } = held
    // The scheduler's sentinel job shape (scheduleDispatch / addDelayedJob).
    await enqueueJob({
      queue: EVENTS_QUEUE,
      payload: {
        hookType: HELD_STATUS_NOTICE_HANDLER,
        event: null,
        target: null,
        config: { ...rest, token, toStatusId, actor },
        jobName: HELD_STATUS_NOTICE_HANDLER,
      },
      dedupeKey: keyFor(postId, token),
      runAt: new Date(),
      maxAttempts: HOOK_RETRY_ATTEMPTS,
      executor,
    })
  }
  return true
}

/** "Don't notify": cancel the held notice with this token. False when it is no longer waiting. */
export async function cancelHeldStatusNotice(postId: PostId, token: string): Promise<boolean> {
  const result = await db.execute(sql`
    DELETE FROM job_queue
    WHERE queue = ${EVENTS_QUEUE} AND status = 'pending' AND dedupe_key = ${keyFor(postId, token)}
    RETURNING id
  `)
  return getExecuteRows(result).length > 0
}

/**
 * The longest a paused hold waits (the Add comment dialog left open, or its
 * tab closed): after this its followers are told without the comment.
 */
const PAUSE_LIMIT_MS = 10 * 60_000

/**
 * Add comment: stop the hold's clock while the teammate writes (`paused`
 * true), so a slow comment still replaces the plain notice. `paused` false
 * (the dialog closed unconfirmed) lets it go out now. Either way the notice
 * keeps its token. False when it is no longer waiting.
 */
export async function pauseHeldStatusNotice(
  postId: PostId,
  token: string,
  paused: boolean
): Promise<boolean> {
  const key = keyFor(postId, token)
  const result = await db.execute(sql`
    DELETE FROM job_queue
    WHERE queue = ${EVENTS_QUEUE} AND status = 'pending' AND dedupe_key = ${key}
    RETURNING payload
  `)
  const [row] = getExecuteRows<{ payload: HookJobData & { jobName?: string } }>(result)
  if (!row) return false
  // Queued again under the same key, so the scheduler wakes for its new time.
  const { jobName: _jobName, ...data } = row.payload
  await addDelayedJob(HELD_STATUS_NOTICE_HANDLER, data, {
    delay: paused ? PAUSE_LIMIT_MS : 0,
    jobId: key,
  })
  return true
}

/** The job: the hold ran out. Tell followers, unless the post has moved on since. */
export async function runHeldStatusNotice(config: Record<string, unknown>): Promise<void> {
  const notice = heldNoticeOf(config)
  if (!notice) return
  const post = await db.query.posts.findFirst({
    where: eq(posts.id, notice.postId),
    columns: { statusId: true, deletedAt: true },
  })
  // Gone, or moved by a path that did not take the hold over: this notice is stale.
  if (!post || post.deletedAt || post.statusId !== notice.toStatusId) return
  if (post.statusId === notice.fromStatusId) return
  const status = await db.query.postStatuses.findFirst({
    where: eq(postStatuses.id, notice.toStatusId),
    columns: { name: true },
  })
  if (!status) return
  await announceStatusChangeToFollowers({
    eventId: notice.token,
    postId: notice.postId,
    previousStatus: notice.fromStatusName,
    newStatus: status.name,
    actor: notice.actor,
  })
}

/** Same key shape the relay gives a hook job (event-dispatch-queue.ts), so a retry dedupes. */
function hookTargetKey(target: HookTarget): string {
  return createHash('sha256')
    .update(target.deliveryKey ?? JSON.stringify(target.target ?? null))
    .digest('hex')
    .slice(0, 24)
}

/**
 * Tell the post's followers of a status change, by email and bell only: the
 * status event itself has already gone to webhooks and integrations. Used
 * when a hold runs out, and when a comment or a later change takes a hold over.
 */
export async function announceStatusChangeToFollowers(input: {
  /** Stable per notice, so a retried job queues nothing twice. */
  eventId: string
  postId: PostId
  previousStatus: string
  newStatus: string
  actor: EventActor
  comment?: EventStatusChangeComment
}): Promise<void> {
  const [row] = await db
    .select({ id: posts.id, title: posts.title, boardId: posts.boardId, boardSlug: boards.slug })
    .from(posts)
    .innerJoin(boards, eq(boards.id, posts.boardId))
    .where(eq(posts.id, input.postId))
    .limit(1)
  if (!row) return
  const event = {
    id: input.eventId,
    type: 'post.status_changed',
    timestamp: new Date().toISOString(),
    actor: input.actor,
    data: {
      post: { id: row.id, title: row.title, boardId: row.boardId, boardSlug: row.boardSlug },
      previousStatus: input.previousStatus,
      newStatus: input.newStatus,
      ...(input.comment ? { comment: input.comment } : {}),
    },
  } as EventData
  const context = await buildHookContext()
  if (!context) throw new Error('Failed to build notification hook context')
  const targets = await getSubscriberTargets(event, context)
  await enqueueHookJobsWithIds(
    targets.map((t) => ({
      name: `${event.type}:${t.type}`,
      data: { hookType: t.type, event, target: t.target, config: t.config },
      jobId: `${input.eventId}:${t.type}:${hookTargetKey(t)}`,
    }))
  )
  log.info(
    { post_id: input.postId, targets: targets.length, with_comment: !!input.comment },
    'status notice sent to followers'
  )
}
