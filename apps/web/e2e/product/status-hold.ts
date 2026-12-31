/**
 * Held status notices (roadmap drag, portal team actions): the change is saved
 * at once and its followers are told 30 seconds later. Tests never wait the
 * 30 seconds: `runOutHold` promotes the post's own held notice through the
 * sweep runner (scoped to that post, so a parallel test's hold keeps its clock).
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { supportDb, pollFor } from '../support/db'
import { runSweep } from '../support/sweeps'

const prefix = (postId: string) => `post-status-notice--${postId}--`

/** Held notices still waiting for the post. */
export async function heldNotices(postId: string): Promise<Array<{ dedupe_key: string }>> {
  return supportDb()<{ dedupe_key: string }[]>`
    SELECT dedupe_key FROM job_queue
    WHERE queue = 'events' AND status = 'pending' AND starts_with(dedupe_key, ${prefix(postId)})`
}

/**
 * Let the post's hold run out now, as if 30 seconds had passed, and wait until
 * the notice and every email and bell job it queued are done. Returns how many
 * held notices fired (0 when nothing was waiting).
 */
export async function runOutHold(request: APIRequestContext, postId: string): Promise<number> {
  const tokens = (await heldNotices(postId)).map((r) => r.dedupe_key.slice(prefix(postId).length))
  const run = await runSweep(request, 'post-status-notice', {
    asOf: new Date(Date.now() + 31_000),
    scope: postId,
  })
  const promoted = Number(run.result.promoted ?? 0)
  const sql = supportDb()
  await pollFor(
    `held status notice of ${postId} handled`,
    async () => {
      const open = await sql`SELECT 1 FROM job_queue
        WHERE starts_with(dedupe_key, ${prefix(postId)}) AND status NOT IN ('succeeded', 'failed')`
      if (open.length > 0) return null
      for (const token of tokens) {
        const queued = await sql`SELECT 1 FROM job_queue
          WHERE starts_with(dedupe_key, ${`${token}:`}) AND status NOT IN ('succeeded', 'failed')`
        if (queued.length > 0) return null
      }
      return true
    },
    { timeoutMs: 30_000, intervalMs: 300 }
  )
  return promoted
}

/** When the post's waiting held notice is due (null when none waits). */
export async function heldNoticeDueAt(postId: string): Promise<number | null> {
  const [row] = await supportDb()<{ run_at: Date }[]>`
    SELECT run_at FROM job_queue
    WHERE queue = 'events' AND status = 'pending' AND starts_with(dedupe_key, ${prefix(postId)})`
  return row ? new Date(row.run_at).getTime() : null
}

/** Run the post's held notice sweep as if 30 seconds passed; how many it fired, no waiting. */
export async function sweepHold(request: APIRequestContext, postId: string): Promise<number> {
  const run = await runSweep(request, 'post-status-notice', {
    asOf: new Date(Date.now() + 31_000),
    scope: postId,
  })
  return Number(run.result.promoted ?? 0)
}

/** The roadmap drag's toast. */
export function heldStatusToast(page: Page) {
  return page.getByTestId('held-status-toast')
}

/** The toast shows the move and the follower count, and the hold is waiting. */
export async function expectHeld(page: Page, postId: string, status: string, followers: number) {
  await expect(heldStatusToast(page)).toContainText(
    `Moved to ${status}. ${followers} ${followers === 1 ? 'follower' : 'followers'} will be notified in`
  )
  await expect(heldStatusToast(page)).toContainText(/in (?:[1-9]|[12]\d|30) seconds?\./)
  await expect.poll(async () => (await heldNotices(postId)).length).toBe(1)
}
